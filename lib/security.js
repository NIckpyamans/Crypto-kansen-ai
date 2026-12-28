import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const SESSION_COOKIE = "cka_session";
const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const SESSION_MAX_AGE_MS = SESSION_MAX_AGE_SECONDS * 1000;

function equalText(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

function passwordHash(password) {
  return createHash("sha256").update("crypto-kansen-ai:" + password).digest("hex");
}

// Hercontroleert het wachtwoord voor de schermvergrendeling na inactiviteit.
// Geeft nooit de hash terug en gooit niet bij ontbrekende instellingen.
export function verifyOwnerPassword(password) {
  const expectedHash = process.env.APP_PASSWORD_HASH;
  if (!expectedHash || typeof password !== "string") return false;
  return equalText(passwordHash(password), expectedHash);
}

export function verifyOwnerCredentials(username, password) {
  const expectedUser = process.env.APP_USER;
  const expectedHash = process.env.APP_PASSWORD_HASH;
  if (!expectedUser || !expectedHash || typeof username !== "string" || typeof password !== "string") return false;
  const userOk = equalText(username.toLowerCase(), expectedUser.toLowerCase());
  const passwordOk = equalText(passwordHash(password), expectedHash);
  return userOk && passwordOk;
}

function sessionKey() {
  const expectedUser = process.env.APP_USER;
  const expectedHash = process.env.APP_PASSWORD_HASH;
  if (!expectedUser || !expectedHash) return null;
  if (process.env.SESSION_SECRET) {
    return createHash("sha256").update("crypto-kansen-ai:session:" + process.env.SESSION_SECRET).digest();
  }
  return createHash("sha256").update(`crypto-kansen-ai:session:${expectedUser}:${expectedHash}`).digest();
}

function isSecureRequest(request) {
  const forwarded = String(request?.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if (forwarded === "https") return true;
  if (request?.socket?.encrypted || request?.connection?.encrypted) return true;
  return process.env.NODE_ENV === "production" || Boolean(process.env.VERCEL);
}

function tokenForSession(user, now) {
  const key = sessionKey();
  if (!key) return null;
  const payload = Buffer.from(JSON.stringify({ sub: user, iat: now, exp: now + SESSION_MAX_AGE_MS })).toString("base64url");
  const signature = createHmac("sha256", key).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

export function parseCookies(header) {
  const cookies = {};
  if (typeof header !== "string" || !header) return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    const raw = part.slice(index + 1).trim();
    if (!name) continue;
    try { cookies[name] = decodeURIComponent(raw); } catch { cookies[name] = raw; }
  }
  return cookies;
}

export function createSessionCookie(request, now = Date.now()) {
  const user = process.env.APP_USER;
  const token = user ? tokenForSession(user, now) : null;
  if (!token) return null;
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`
  ];
  if (isSecureRequest(request)) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookie(request) {
  const parts = [
    `${SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0"
  ];
  if (isSecureRequest(request)) parts.push("Secure");
  return parts.join("; ");
}

export function verifySessionCookie(request, now = Date.now()) {
  const expectedUser = process.env.APP_USER;
  const key = sessionKey();
  if (!expectedUser || !key) return false;
  const token = parseCookies(request?.headers?.cookie)[SESSION_COOKIE];
  if (typeof token !== "string" || !token.includes(".")) return false;
  const [payload, signature] = token.split(".", 2);
  if (!payload || !signature) return false;
  let expectedSignature;
  try {
    expectedSignature = createHmac("sha256", key).update(payload).digest("base64url");
  } catch {
    return false;
  }
  if (!equalText(signature, expectedSignature)) return false;
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object") return false;
  if (typeof parsed.sub !== "string" || parsed.sub.toLowerCase() !== expectedUser.toLowerCase()) return false;
  if (!Number.isFinite(parsed.exp) || parsed.exp <= now) return false;
  if (!Number.isFinite(parsed.iat) || parsed.iat > now + 60000) return false;
  return true;
}

function basicOwner(request) {
  const header = request.headers?.authorization || "";
  const encoded = header.startsWith("Basic ") ? header.slice(6) : "";
  let user = "";
  let password = "";
  try {
    [user, password] = Buffer.from(encoded, "base64").toString("utf8").split(":", 2);
  } catch {}
  const expectedUser = process.env.APP_USER;
  const expectedHash = process.env.APP_PASSWORD_HASH;
  if (!expectedUser || !expectedHash) return false;
  const userOk = equalText(user.toLowerCase(), expectedUser.toLowerCase());
  const passwordOk = equalText(passwordHash(password), expectedHash);
  return userOk && passwordOk;
}

// True when the request carries a valid session cookie or valid Basic-auth
// credentials. Does not write a response, so callers can redirect browsers to
// the login page instead of returning a bare 401.
export function ownerAuthorized(request) {
  return verifySessionCookie(request) || basicOwner(request);
}

export function requireOwner(request, response) {
  const expectedUser = process.env.APP_USER;
  const expectedHash = process.env.APP_PASSWORD_HASH;
  if (!expectedUser || !expectedHash) {
    response.statusCode = 503;
    response.end("Eigenaar-login moet nog veilig in de hosting worden ingesteld");
    return false;
  }
  if (verifySessionCookie(request) || basicOwner(request)) return true;
  response.setHeader("WWW-Authenticate", 'Basic realm="Crypto Kansen AI", charset="UTF-8"');
  response.statusCode = 401;
  response.end("Inloggen vereist");
  return false;
}

export function requireCron(request, response) {
  const secret = process.env.CRON_SECRET;
  if (secret && equalText(request.headers?.authorization || "", `Bearer ${secret}`)) return true;
  response.statusCode = secret ? 401 : 503;
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify({ error: secret ? "unauthorized" : "cron_secret_missing" }));
  return false;
}

// A minute scheduler must prove two things: the dedicated header and the current
// cron secret. With a stale secret the call still gets HTTP 200 and looks
// healthy, but it records no trusted heartbeat, so the planner freezes without a
// single error. One shared decision lets the response say `trusted: false`
// instead of failing invisibly.
export function isTrustedScheduler(headers = {}, secret = process.env.CRON_SECRET) {
  if (headers["x-paper-scheduler"] !== "1" || !secret) return false;
  return equalText(headers.authorization || "", `Bearer ${secret}`);
}

export function requirePaperCheck(request, response) {
  const secret = process.env.CRON_SECRET;
  if (secret && equalText(request.headers?.authorization || "", `Bearer ${secret}`)) return true;
  if (request.headers?.["x-paper-check"] === "1") return requireOwner(request, response);
  response.statusCode = secret ? 401 : 503;
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify({ error: secret ? "unauthorized" : "cron_secret_missing" }));
  return false;
}

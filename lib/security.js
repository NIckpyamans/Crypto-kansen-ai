import { createHash, timingSafeEqual } from "node:crypto";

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

export function requireOwner(request, response) {
  const header = request.headers?.authorization || "";
  const encoded = header.startsWith("Basic ") ? header.slice(6) : "";
  let user = "";
  let password = "";
  try {
    [user, password] = Buffer.from(encoded, "base64").toString("utf8").split(":", 2);
  } catch {}
  const expectedUser = process.env.APP_USER;
  const expectedHash = process.env.APP_PASSWORD_HASH;
  if (!expectedUser || !expectedHash) {
    response.statusCode = 503;
    response.end("Eigenaar-login moet nog veilig in de hosting worden ingesteld");
    return false;
  }
  if (equalText(user.toLowerCase(), expectedUser.toLowerCase()) && equalText(passwordHash(password), expectedHash)) return true;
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

import { readFileSync } from "node:fs";
import { requireOwner, verifyOwnerCredentials, ownerAuthorized, verifySessionCookie,
  createSessionCookie, clearSessionCookie } from "../lib/security.js";

const files = {
  "index.html": ["index.html", "text/html; charset=utf-8"],
  "login.html": ["login.html", "text/html; charset=utf-8"],
  "app.js": ["app.js", "text/javascript; charset=utf-8"],
  "desk.js": ["desk.js", "text/javascript; charset=utf-8"],
  "shadow-ui.js": ["shadow-ui.js", "text/javascript; charset=utf-8"],
  "bots-ui.js": ["bots-ui.js", "text/javascript; charset=utf-8"],
  "insights-ui.js": ["insights-ui.js", "text/javascript; charset=utf-8"],
  "desk-extra-ui.js": ["desk-extra-ui.js", "text/javascript; charset=utf-8"],
  "extra-ui.js": ["extra-ui.js", "text/javascript; charset=utf-8"],
  "next-ui.js": ["next-ui.js", "text/javascript; charset=utf-8"],
  "styles.css": ["styles.css", "text/css; charset=utf-8"],
  "samenwerking.css": ["samenwerking.css", "text/css; charset=utf-8"]
};

const LOGIN_MAX_ATTEMPTS = 8;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const loginAttempts = new Map();

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}

function safeNextPath(raw) {
  const value = typeof raw === "string" ? raw : "";
  if (!value || value.length > 512 || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/";
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return "/";
  if (value === "/login" || value.startsWith("/login?") || value.startsWith("/login/") || value === "/logout" || value.startsWith("/logout?") || value.startsWith("/api/")) return "/";
  return value;
}

function send(response, statusCode, body, headers = {}) {
  response.statusCode = statusCode;
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
  response.end(body);
}

function redirect(response, location, statusCode = 302, headers = {}) {
  send(response, statusCode, "", { ...headers, Location: location, "Cache-Control": "no-store" });
}

function loginPage(error = "", next = "/") {
  const template = readFileSync(new URL("../public/login.html", import.meta.url), "utf8");
  return template
    .replace("__LOGIN_ERROR__", escapeHtml(error))
    .replace("__NEXT__", escapeHtml(safeNextPath(next)));
}

function getRequestUrl(request) {
  try { return new URL(request.url || "/", "https://local.invalid"); } catch { return new URL("https://local.invalid/"); }
}

function getAction(request, url) {
  return String(request.query?.action || url.searchParams.get("action") || "");
}

function getNext(request, url) {
  return safeNextPath(request.query?.next ?? url.searchParams.get("next") ?? "/");
}

function readForm(request) {
  const body = request.body;
  if (body && typeof body === "object" && !Buffer.isBuffer(body)) return body;
  const text = Buffer.isBuffer(body) ? body.toString("utf8") : typeof body === "string" ? body : "";
  return Object.fromEntries(new URLSearchParams(text));
}

function clientIp(request) {
  const forwarded = request.headers?.["x-forwarded-for"];
  const first = Array.isArray(forwarded) ? forwarded[0] : String(forwarded || "").split(",")[0];
  return (first || request.socket?.remoteAddress || "onbekend").trim().slice(0, 100);
}

function loginBlocked(ip, now = Date.now()) {
  const entry = loginAttempts.get(ip);
  if (!entry) return false;
  if (now - entry.first >= LOGIN_WINDOW_MS) { loginAttempts.delete(ip); return false; }
  return entry.count >= LOGIN_MAX_ATTEMPTS;
}

function noteLoginFailure(ip, now = Date.now()) {
  if (loginAttempts.size > 2000) {
    for (const [key, entry] of loginAttempts) if (now - entry.first >= LOGIN_WINDOW_MS) loginAttempts.delete(key);
  }
  const entry = loginAttempts.get(ip);
  if (!entry || now - entry.first >= LOGIN_WINDOW_MS) loginAttempts.set(ip, { count: 1, first: now });
  else entry.count += 1;
}

function nextAfterAsset(request) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(request.query || {})) {
    if (["asset", "action", "next"].includes(key) || value === undefined || value === null) continue;
    params.append(key, String(value));
  }
  const query = params.toString();
  return safeNextPath(query ? `/?${query}` : "/");
}

function handleLogin(request, response, url) {
  const next = getNext(request, url);
  if (request.method === "GET") {
    if (verifySessionCookie(request)) return redirect(response, next);
    return send(response, 200, loginPage("", next), { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  }
  if (request.method !== "POST") return send(response, 405, "method_not_allowed", { "Content-Type": "text/plain; charset=utf-8" });
  if (!process.env.APP_USER || !process.env.APP_PASSWORD_HASH) {
    return send(response, 503, loginPage("Eigenaar-login moet nog veilig in de hosting worden ingesteld.", next), { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  }
  const ip = clientIp(request);
  if (loginBlocked(ip)) {
    return send(response, 429, loginPage("Te veel inlogpogingen. Probeer het over een paar minuten opnieuw.", next), { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "600" });
  }
  const form = readForm(request);
  const username = typeof form.username === "string" ? form.username : "";
  const password = typeof form.password === "string" ? form.password : "";
  const bodyNext = safeNextPath(typeof form.next === "string" ? form.next : next);
  if (!verifyOwnerCredentials(username, password)) {
    noteLoginFailure(ip);
    return send(response, 401, loginPage("Onjuiste gebruikersnaam of wachtwoord.", bodyNext), { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  }
  loginAttempts.delete(ip);
  const cookie = createSessionCookie(request);
  if (!cookie) return send(response, 503, loginPage("Inloggen is tijdelijk niet beschikbaar.", bodyNext), { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  return redirect(response, bodyNext, 303, { "Set-Cookie": cookie });
}

function handleLogout(request, response) {
  if (!["GET", "POST"].includes(request.method)) return send(response, 405, "method_not_allowed", { "Content-Type": "text/plain; charset=utf-8" });
  return redirect(response, "/login", 302, { "Set-Cookie": clearSessionCookie(request) });
}

export default function handler(request, response) {
  const url = getRequestUrl(request);
  const action = getAction(request, url);
  if (action === "login") return handleLogin(request, response, url);
  if (action === "logout") return handleLogout(request, response);

  const requestedAsset = request.query?.asset || url.searchParams.get("asset");
  const browserNavigation = request.method === "GET" && String(request.headers?.accept || "").includes("text/html");
  const configured = Boolean(process.env.APP_USER && process.env.APP_PASSWORD_HASH);
  if (!configured) {
    if (!requireOwner(request, response)) return;
  } else if (!ownerAuthorized(request)) {
    if (browserNavigation) return redirect(response, `/login?next=${encodeURIComponent(nextAfterAsset(request))}`);
    if (!requireOwner(request, response)) return;
  }
  if (request.method !== "GET") return response.status(405).send("method_not_allowed");
  const asset = files[requestedAsset];
  if (!asset) return response.status(404).send("not_found");
  response.setHeader("Content-Type", asset[1]);
  response.setHeader("Cache-Control", "private, no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  return response.status(200).send(readFileSync(new URL(`../public/${asset[0]}`, import.meta.url)));
}

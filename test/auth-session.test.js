import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import handler from "../api/app.js";
import {
  requireOwner, requirePaperCheck, isTrustedScheduler, verifyOwnerPassword, verifyOwnerCredentials,
  createSessionCookie, clearSessionCookie, verifySessionCookie, parseCookies, ownerAuthorized
} from "../lib/security.js";

const PASSWORD = "test-password";
const HASH = createHash("sha256").update("crypto-kansen-ai:" + PASSWORD).digest("hex");
const DAY = 24 * 60 * 60 * 1000;

function withEnv(fn, extra = {}) {
  const original = { ...process.env };
  process.env.APP_USER = "Nick";
  process.env.APP_PASSWORD_HASH = HASH;
  process.env.CRON_SECRET = "cron-secret";
  delete process.env.SESSION_SECRET;
  delete process.env.NODE_ENV;
  delete process.env.VERCEL;
  Object.assign(process.env, extra);
  try { return fn(); }
  finally {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
  }
}

function response() {
  return {
    statusCode: 200, headers: {}, body: undefined,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    end(value) { this.body = value; },
    status(code) { this.statusCode = code; return this; },
    send(value) { this.body = value; return this; }
  };
}

function request({ method = "GET", url = "/", query = {}, headers = {}, body } = {}) {
  return {
    method, url, query, body, headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
    socket: { remoteAddress: "127.0.0.1" }
  };
}

function cookiePair(setCookie) {
  return String(setCookie || "").split(";")[0];
}

function basicAuth(user = "nick", password = PASSWORD) {
  return "Basic " + Buffer.from(`${user}:${password}`).toString("base64");
}

test("sessiecookie is ondertekend, HttpOnly en verloopt na zeven dagen", () => withEnv(() => {
  const now = Date.parse("2026-12-28T12:00:00Z");
  const httpRequest = request({ headers: { host: "localhost:3000" } });
  const cookie = createSessionCookie(httpRequest, now);
  assert.match(cookie, /^cka_session=[^;]+;/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /Max-Age=604800/);
  assert.doesNotMatch(cookie, /Secure/);
  const pair = cookiePair(cookie);
  assert.equal(verifySessionCookie(request({ headers: { cookie: pair } }), now + 1000), true);
  assert.equal(parseCookies(`other=1; ${pair}`).cka_session, pair.split("=")[1]);
  assert.equal(verifySessionCookie(request({ headers: { cookie: pair } }), now + 8 * DAY), false, "verlopen sessie wordt afgewezen");
  const future = createSessionCookie(httpRequest, now + 5 * 60 * 1000);
  assert.equal(verifySessionCookie(request({ headers: { cookie: cookiePair(future) } }), now), false, "sessie met toekomstige iat");
  const tampered = pair.slice(0, -1) + (pair.endsWith("A") ? "B" : "A");
  assert.equal(verifySessionCookie(request({ headers: { cookie: tampered } }), now + 1000), false);
  assert.equal(verifySessionCookie(request({ headers: { cookie: "cka_session=kapot" } }), now + 1000), false);
  assert.equal(verifySessionCookie(request({ headers: {} }), now), false);
}));

test("cookie krijgt Secure op https en in productie en wissen zet Max-Age op nul", () => withEnv(() => {
  const httpsRequest = request({ headers: { "x-forwarded-proto": "https" } });
  assert.match(createSessionCookie(httpsRequest), /Secure/);
  assert.match(clearSessionCookie(httpsRequest), /Secure/);
  const cleared = clearSessionCookie(httpsRequest);
  assert.match(cleared, /^cka_session=;/);
  assert.match(cleared, /Max-Age=0/);
  assert.match(cleared, /HttpOnly/);
  assert.doesNotMatch(createSessionCookie(request()), /Secure/);
  process.env.VERCEL = "1";
  assert.match(createSessionCookie(request()), /Secure/);
  delete process.env.VERCEL;
  process.env.NODE_ENV = "production";
  assert.match(createSessionCookie(request()), /Secure/);
}));

test("wachtwoord en gebruikersnaam worden timing-safe vergeleken", () => withEnv(() => {
  assert.equal(verifyOwnerPassword(PASSWORD), true);
  assert.equal(verifyOwnerPassword("fout"), false);
  assert.equal(verifyOwnerCredentials("nick", PASSWORD), true);
  assert.equal(verifyOwnerCredentials("NICK", PASSWORD), true);
  assert.equal(verifyOwnerCredentials("nick", "fout"), false);
  assert.equal(verifyOwnerCredentials("ander", PASSWORD), false);
  assert.equal(verifyOwnerCredentials("", ""), false);
}));

test("requireOwner accepteert een sessiecookie of Basic-auth en weigert ongeldige cookies", () => withEnv(() => {
  const now = Date.now();
  const pair = cookiePair(createSessionCookie(request(), now));
  const ok = response();
  assert.equal(requireOwner(request({ headers: { cookie: pair } }), ok), true);
  assert.equal(ok.statusCode, 200);
  assert.equal(ownerAuthorized(request({ headers: { cookie: pair } })), true);

  const denied = response();
  assert.equal(requireOwner(request({ headers: { cookie: "cka_session=verzonnen" } }), denied), false);
  assert.equal(denied.statusCode, 401);
  assert.match(denied.headers["www-authenticate"], /Basic realm="Crypto Kansen AI"/);
  assert.equal(ownerAuthorized(request({ headers: { cookie: "cka_session=verzonnen" } })), false);

  const basic = response();
  assert.equal(requireOwner(request({ headers: { authorization: basicAuth() } }), basic), true);
  assert.equal(ownerAuthorized(request({ headers: { authorization: basicAuth() } })), true);
  const basicDenied = response();
  assert.equal(requireOwner(request({ headers: { authorization: basicAuth("nick", "fout") } }), basicDenied), false);
  assert.equal(basicDenied.statusCode, 401);

  assert.equal(requirePaperCheck(request({ headers: { authorization: basicAuth(), "x-paper-check": "1" } }), response()), true);
  assert.equal(isTrustedScheduler({ authorization: "Bearer cron-secret", "x-paper-scheduler": "1" }), true);
}));

test("GET /login toont het formulier en respecteert een veilige next", () => withEnv(() => {
  const res = response();
  handler(request({ method: "GET", url: "/api/app?action=login&next=%2F%3Fview%3Dadvice", query: { action: "login", next: "/?view=advice" }, headers: { accept: "text/html" } }), res);
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["content-type"], /text\/html/);
  assert.match(String(res.body), /<form action="\/login" method="post">/);
  assert.match(String(res.body), /name="username"/);
  assert.match(String(res.body), /name="password"/);
  assert.match(String(res.body), /name="next" value="\/\?view=advice"/);
  assert.doesNotMatch(String(res.body), /__LOGIN_ERROR__|__NEXT__/);
}));

test("POST /login zet een sessiecookie en stuurt naar een veilig relatief pad", () => withEnv(() => {
  const res = response();
  handler(request({
    method: "POST", url: "/api/app?action=login", query: { action: "login" },
    headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "198.51.100.10", "x-forwarded-proto": "https" },
    body: `username=Nick&password=${encodeURIComponent(PASSWORD)}&next=${encodeURIComponent("/?view=advice&symbol=SOL")}`
  }), res);
  assert.equal(res.statusCode, 303);
  assert.equal(res.headers.location, "/?view=advice&symbol=SOL");
  assert.match(res.headers["set-cookie"], /^cka_session=/);
  assert.match(res.headers["set-cookie"], /HttpOnly/);
  assert.match(res.headers["set-cookie"], /Secure/);
  const pair = cookiePair(res.headers["set-cookie"]);
  const loggedIn = response();
  handler(request({ method: "GET", url: "/api/app?asset=index.html", query: { asset: "index.html" }, headers: { cookie: pair, accept: "text/html" } }), loggedIn);
  assert.equal(loggedIn.statusCode, 200);
  assert.match(String(loggedIn.body), /Crypto Kansen AI/);
  const loginAgain = response();
  handler(request({ method: "GET", url: "/api/app?action=login", query: { action: "login", next: "/?view=teams" }, headers: { cookie: pair, accept: "text/html" } }), loginAgain);
  assert.equal(loginAgain.statusCode, 302);
  assert.equal(loginAgain.headers.location, "/?view=teams");
}));

test("verkeerd wachtwoord geeft 401 zonder cookie en open redirects worden geblokkeerd", () => withEnv(() => {
  const wrong = response();
  handler(request({
    method: "POST", query: { action: "login" }, headers: { "x-forwarded-for": "198.51.100.11" },
    body: "username=Nick&password=fout&next=%2F%3Fview%3Dadvice"
  }), wrong);
  assert.equal(wrong.statusCode, 401);
  assert.equal(wrong.headers["set-cookie"], undefined);
  assert.match(String(wrong.body), /Onjuiste gebruikersnaam of wachtwoord\./);
  assert.match(String(wrong.body), /name="next" value="\/\?view=advice"/);

  for (const next of ["https://evil.example/", "//evil.example/", "/\\evil", "/login?next=/", "/api/desk"]) {
    const res = response();
    handler(request({
      method: "POST", query: { action: "login" }, headers: { "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 100) + 20}` },
      body: `username=Nick&password=${encodeURIComponent(PASSWORD)}&next=${encodeURIComponent(next)}`
    }), res);
    assert.equal(res.statusCode, 303, `next ${next}`);
    assert.equal(res.headers.location, "/", `next ${next} moet naar / vallen`);
  }
}));

test("uitloggen wist de cookie en stuurt naar /login", () => withEnv(() => {
  for (const method of ["POST", "GET"]) {
    const res = response();
    handler(request({ method, url: "/api/app?action=logout", query: { action: "logout" }, headers: { "x-forwarded-proto": "https" } }), res);
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.location, "/login");
    assert.match(res.headers["set-cookie"], /^cka_session=;/);
    assert.match(res.headers["set-cookie"], /Max-Age=0/);
    assert.match(res.headers["set-cookie"], /Secure/);
  }
}));

test("navigatie zonder login gaat naar /login; JS en fetch krijgen 401; Basic-auth blijft werken", () => withEnv(() => {
  const nav = response();
  handler(request({ method: "GET", url: "/api/app?asset=index.html&view=advice", query: { asset: "index.html", view: "advice" }, headers: { accept: "text/html,application/xhtml+xml" } }), nav);
  assert.equal(nav.statusCode, 302);
  assert.equal(nav.headers.location, "/login?next=%2F%3Fview%3Dadvice");

  const script = response();
  handler(request({ method: "GET", url: "/api/app?asset=desk.js", query: { asset: "desk.js" }, headers: { accept: "*/*" } }), script);
  assert.equal(script.statusCode, 401);
  assert.match(script.headers["www-authenticate"], /Basic realm=/);

  const api = response();
  handler(request({ method: "GET", query: { asset: "styles.css" }, headers: { authorization: basicAuth(), accept: "text/css" } }), api);
  assert.equal(api.statusCode, 200);
  assert.match(api.headers["content-type"], /text\/css/);

  const basicNav = response();
  handler(request({ method: "GET", query: { asset: "index.html" }, headers: { authorization: basicAuth(), accept: "text/html" } }), basicNav);
  assert.equal(basicNav.statusCode, 200);

  const loggedOut = response();
  handler(request({ method: "GET", query: { asset: "index.html" }, headers: { cookie: "cka_session=oud", accept: "text/html" } }), loggedOut);
  assert.equal(loggedOut.statusCode, 302);
  assert.match(loggedOut.headers.location, /^\/login\?next=/);
}));

test("de loginpagina ontsnapt invoer en rate-limit blokkeert na acht fouten", () => withEnv(() => {
  const xss = response();
  handler(request({ method: "GET", query: { action: "login", next: "/?x=\"><script>alert(1)</script>" }, headers: { accept: "text/html" } }), xss);
  assert.equal(xss.statusCode, 200);
  assert.doesNotMatch(String(xss.body), /<script>alert\(1\)<\/script>/);
  assert.match(String(xss.body), /&lt;script&gt;/);

  const headers = { "x-forwarded-for": "198.51.100.77" };
  for (let attempt = 0; attempt < 8; attempt++) {
    const res = response();
    handler(request({ method: "POST", query: { action: "login" }, headers, body: "username=Nick&password=fout" }), res);
    assert.equal(res.statusCode, 401, `poging ${attempt + 1}`);
  }
  const blocked = response();
  handler(request({ method: "POST", query: { action: "login" }, headers, body: `username=Nick&password=${encodeURIComponent(PASSWORD)}` }), blocked);
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.headers["retry-after"], "600");
  assert.match(String(blocked.body), /Te veel inlogpogingen/);
  assert.equal(blocked.headers["set-cookie"], undefined);
}));

test("zonder APP_USER of APP_PASSWORD_HASH blijft de oude 503-melding gelden", () => {
  const original = { ...process.env };
  delete process.env.APP_USER;
  delete process.env.APP_PASSWORD_HASH;
  try {
    const res = response();
    assert.equal(requireOwner(request(), res), false);
    assert.equal(res.statusCode, 503);
    assert.match(String(res.body), /Eigenaar-login moet nog veilig/);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
  }
});

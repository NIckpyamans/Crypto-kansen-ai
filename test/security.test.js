import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isTrustedScheduler, requirePaperCheck } from "../lib/security.js";

function response() {
  return {
    headers: {}, statusCode: 200,
    setHeader(name, value) { this.headers[name] = value; },
    end(value) { this.body = value; }
  };
}

test("paper check accepts cron credentials or an owner heartbeat with its dedicated header", () => {
  const original = { ...process.env };
  process.env.CRON_SECRET = "cron-secret";
  process.env.APP_USER = "nick";
  process.env.APP_PASSWORD_HASH = createHash("sha256").update("crypto-kansen-ai:password").digest("hex");
  try {
    assert.equal(requirePaperCheck({ headers: { authorization: "Bearer cron-secret" } }, response()), true);
    const authorization = "Basic " + Buffer.from("nick:password").toString("base64");
    assert.equal(requirePaperCheck({ headers: { authorization, "x-paper-check": "1" } }, response()), true);
    const denied = response();
    assert.equal(requirePaperCheck({ headers: { authorization } }, denied), false);
    assert.equal(denied.statusCode, 401);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
  }
});

// A stale secret produces HTTP 200 and a healthy-looking body, but no trusted
// heartbeat: exactly the silent freeze that stopped the planner after 8 December.
test("a scheduler is trusted only with both the header and the current secret", () => {
  const original = { ...process.env };
  process.env.CRON_SECRET = "cron-secret";
  try {
    assert.equal(isTrustedScheduler({ authorization: "Bearer cron-secret", "x-paper-scheduler": "1" }), true);
    assert.equal(isTrustedScheduler({ authorization: "Bearer old-secret", "x-paper-scheduler": "1" }), false);
    assert.equal(isTrustedScheduler({ authorization: "Bearer cron-secret" }), false);
    assert.equal(isTrustedScheduler({ "x-paper-scheduler": "1" }), false);
    delete process.env.CRON_SECRET;
    assert.equal(isTrustedScheduler({ authorization: "Bearer cron-secret", "x-paper-scheduler": "1" }), false);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
  }
});

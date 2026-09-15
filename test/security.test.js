import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { requirePaperCheck } from "../lib/security.js";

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

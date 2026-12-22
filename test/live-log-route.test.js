import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { initialLedger } from "../lib/paper.js";
import { encodeStoredJson } from "../lib/store.js";
import { budgetMock } from "./budget-mock.js";
import { LIVE_LOG_T0 as T0, LIVE_LOG_MIN as MIN, liveLogFixture } from "./live-log-fixture.js";

const STATE_KEY = "crypto-kansen-ai:paper-state:v2";
const ROOT = fileURLToPath(new URL("..", import.meta.url));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function startFakeRedis(db) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((request, response) => {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        response.setHeader("Content-Type", "application/json");
        try {
          const parts = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          const result = budgetMock(parts, db);
          if (!result) { response.statusCode = 400; response.end(JSON.stringify({ error: "unexpected_command" })); return; }
          response.end(JSON.stringify(result));
        } catch (error) {
          response.statusCode = 500;
          response.end(JSON.stringify({ error: error.message }));
        }
      });
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

async function startServer(env) {
  const child = spawn(process.execPath, ["server.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(`server start timeout: ${output}`)), 8000);
    const check = () => {
      if (output.includes("Crypto dashboard:")) { clearTimeout(timer); resolve(); }
    };
    child.stdout.on("data", check);
    child.on("exit", (code) => { clearTimeout(timer); reject(Error(`server exited ${code}: ${output}`)); });
  });
  return child;
}

async function stopServer(child) {
  if (child.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 3000);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
    child.kill("SIGTERM");
  });
}

async function stopRedis(server) {
  await new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

test("GET /api/status?action=live-log serves JSON and CSV from filled compressed storage for the owner only", async () => {
  const stored = encodeStoredJson({ ...initialLedger(), ...liveLogFixture({ buyOrderId: 'ck;"2"', sellOrderId: "=cmd" }),
    archive: [{ note: "x".repeat(1200) }] });
  assert.ok(stored.startsWith("gzip:v1:"), "the fixture is stored compressed like a large ledger");
  const db = new Map([[STATE_KEY, stored]]);
  const redis = await startFakeRedis(db);
  const port = await freePort();
  const hash = createHash("sha256").update("crypto-kansen-ai:testpass").digest("hex");
  const child = await startServer({ ...process.env, PORT: String(port), HOST: "127.0.0.1", APP_USER: "test",
    APP_PASSWORD_HASH: hash, UPSTASH_REDIS_REST_URL: `http://127.0.0.1:${redis.port}`, UPSTASH_REDIS_REST_TOKEN: "test" });
  const base = `http://127.0.0.1:${port}`;
  const auth = "Basic " + Buffer.from("test:testpass").toString("base64");
  try {
    const denied = await fetch(`${base}/api/status?action=live-log`);
    assert.equal(denied.status, 401);
    await denied.text();

    const jsonResponse = await fetch(`${base}/api/status?action=live-log`, { headers: { authorization: auth } });
    assert.equal(jsonResponse.status, 200);
    assert.match(jsonResponse.headers.get("content-type"), /^application\/json/);
    assert.equal(jsonResponse.headers.get("cache-control"), "no-store");
    const summary = await jsonResponse.json();
    assert.equal(summary.source, "live-log");
    assert.equal(summary.count, 2);
    assert.equal(summary.updatedAt, T0);
    assert.deepEqual(summary.items.map((item) => item.symbol), ["ETH", "BTC"]);
    assert.equal(summary.totals.trades, 2);
    assert.equal(summary.totals.wins, 1);
    assert.equal(summary.totals.losses, 1);
    assert.equal(summary.totals.partialTrades, 1);
    assert.ok(Math.abs(summary.totals.pnlEur - (-0.1)) < 1e-9);
    assert.ok(Math.abs(summary.totals.feesPaid - 0.131) < 1e-9);
    const [eth, btc] = summary.items;
    assert.equal(eth.partial, true);
    assert.equal(eth.buyOrderId, 'ck;"2"');
    assert.equal(eth.sellOrderId, "=cmd");
    assert.ok(Math.abs(eth.differencePnlEur - 0.02) < 1e-9);
    assert.equal(btc.buyFeePaid, 0.025);
    assert.equal(btc.sellFeePaid, 0.026);
    assert.equal(btc.paperReason, "target");
    assert.ok(Math.abs(btc.differencePnlEur - 0.05) < 1e-9);

    const csvResponse = await fetch(`${base}/api/status?action=live-log&format=csv`, { headers: { authorization: auth } });
    assert.equal(csvResponse.status, 200);
    assert.equal(csvResponse.headers.get("content-type"), "text/csv; charset=utf-8");
    assert.equal(csvResponse.headers.get("content-disposition"), 'attachment; filename="live-handelslog.csv"');
    assert.equal(csvResponse.headers.get("cache-control"), "no-store");
    const csv = await csvResponse.text();
    const lines = csv.split("\r\n").filter(Boolean);
    assert.equal(lines.length, 3);
    assert.match(lines[0], /^Tijd;Dag;Munt;Kooporder;Verkooporder;Inleg \(EUR\)/);
    assert.equal(lines[0].split(";").length, 19);
    assert.ok(lines[1].startsWith(`${new Date(T0 - 2 * MIN).toISOString()};2026-12-20;BTC;b1;s1;10;10.4;0.4;4;`));
    assert.equal(lines[2],
      `${new Date(T0).toISOString()};2026-12-22;ETH;"ck;""2""";'=cmd;20;19.5;-0.5;-2.5;0.05;0.03;EUR;2000;1950;0.12;3600;ja;-0.52;0.02`);
  } finally {
    await stopServer(child);
    await stopRedis(redis.server);
  }
});

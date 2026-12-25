import test from "node:test";
import assert from "node:assert/strict";
import { buildWatch, evaluateMinuteWatch, fetchWatchQuotes, runMinuteWatch, watchSymbols } from "../lib/minute-check.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const response = (body) => ({ ok: true, status: 200, json: async () => body });

test("buildWatch keeps only the compact paper and live status needed each minute", () => {
  const watch = buildWatch({
    position: { symbol: "BTC", stop: 99, target: 105, openedAt: NOW - 1000 },
    pending: null,
    live: { position: { symbol: "BTC" } }
  });
  assert.deepEqual(watch.paper, { symbol: "BTC", stop: 99, target: 105, openedAt: NOW - 1000 });
  assert.equal(watch.liveOpen, true);
  assert.deepEqual(watchSymbols(watch), ["BTC"]);
  assert.equal(buildWatch({}).liveOpen, false);
});

test("a minute watch triggers only on stop, target, timeout, pending boundary or live exit", () => {
  const paper = buildWatch({ position: { symbol: "BTC", stop: 99, target: 105, openedAt: NOW } });
  assert.equal(evaluateMinuteWatch({ watch: paper, quotes: { BTC: { bid: 100, ask: 100.1 } }, now: NOW }).trigger, null);
  assert.equal(evaluateMinuteWatch({ watch: paper, quotes: { BTC: { bid: 99, ask: 99.1 } }, now: NOW }).trigger, "stop");
  assert.equal(evaluateMinuteWatch({ watch: paper, quotes: { BTC: { bid: 105, ask: 105.1 } }, now: NOW }).trigger, "target");
  assert.equal(evaluateMinuteWatch({ watch: paper, quotes: { BTC: { bid: 100, ask: 100.1 } }, now: NOW + 73 * 3600000 }).trigger, "timeout");

  const pending = buildWatch({ pending: { symbol: "SOL", entry: 100, entryLow: 99, stop: 97, expiresAt: NOW + 600000 } });
  assert.equal(evaluateMinuteWatch({ watch: pending, quotes: { SOL: { bid: 98, ask: 99.5 } }, now: NOW }).trigger, "entry_zone");
  assert.equal(evaluateMinuteWatch({ watch: pending, quotes: { SOL: { bid: 96, ask: 96.5 } }, now: NOW }).trigger, "pending_invalidated");
  assert.equal(evaluateMinuteWatch({ watch: pending, quotes: {}, now: NOW + 700000 }).trigger, "expired");

  const liveOnly = buildWatch({ live: { position: { symbol: "BTC" } } });
  assert.equal(evaluateMinuteWatch({ watch: liveOnly, quotes: {}, now: NOW }).trigger, "live_exit_pending");
});

test("the minute watch includes open REGIE positions and triggers on their stop, target or 72 hours", () => {
  const regie = [{ symbol: "ADA", stop: 0.45, target: 0.55, openedAt: NOW - 1000 }];
  const watch = buildWatch({ regieWatch: regie });
  assert.equal(watch.regie.length, 1);
  assert.deepEqual(watchSymbols(watch), ["ADA"]);
  const stopped = evaluateMinuteWatch({ watch, quotes: { ADA: { bid: 0.44, ask: 0.445 } }, now: NOW });
  assert.equal(stopped.trigger, "regie_stop");
  assert.equal(stopped.scope, "regie");
  assert.equal(evaluateMinuteWatch({ watch, quotes: { ADA: { bid: 0.56, ask: 0.565 } }, now: NOW }).trigger, "regie_target");
  assert.equal(evaluateMinuteWatch({ watch, quotes: { ADA: { bid: 0.5, ask: 0.505 } }, now: NOW + 73 * 3600000 }).trigger, "regie_timeout");
});

test("the minute watch reads one public ticker list and returns a compact check result", async () => {
  let calls = 0;
  const fetcher = async (url, init) => {
    calls += 1;
    assert.equal(init.method, "GET");
    assert.ok(url.endsWith("/ticker/24h"));
    return response([
      { market: "BTC-EUR", bid: "98.9", ask: "99", timestamp: NOW },
      { market: "ETH-EUR", bid: "2000", ask: "2001", timestamp: NOW }
    ]);
  };
  const result = await runMinuteWatch({ watch: buildWatch({ position: { symbol: "BTC", stop: 99, target: 105, openedAt: NOW - 1000 } }),
    now: NOW, fetcher });
  assert.equal(calls, 1);
  assert.equal(result.trigger, "stop");
  assert.equal(result.check.status, "trigger");
  assert.equal(result.check.symbol, "BTC");
  assert.equal(result.check.bid, 98.9);
  assert.equal(result.check.checked, 1);
  assert.ok(JSON.stringify(result.check).length < 500);
});

test("quote failures leave the heartbeat intact without a false trigger", async () => {
  const result = await runMinuteWatch({ watch: buildWatch({ position: { symbol: "BTC", stop: 99, target: 105, openedAt: NOW } }),
    now: NOW, fetcher: async () => { throw Error("offline"); } });
  assert.equal(result.trigger, null);
  assert.equal(result.check.status, "unavailable");
  assert.match(result.check.reason, /offline/);
  const idle = await runMinuteWatch({ watch: buildWatch({}), now: NOW, fetcher: async () => { throw Error("must not be called"); } });
  assert.equal(idle.check.status, "idle");
  const quotes = await fetchWatchQuotes([], { now: NOW, fetcher: async () => { throw Error("must not be called"); } });
  assert.deepEqual(quotes.quotes, {});
});

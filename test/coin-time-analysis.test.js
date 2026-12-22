import test from "node:test";
import assert from "node:assert/strict";
import {
  COIN_TIME_BUCKET_MS, COIN_TIME_MAX_POINTS, COIN_TIME_MAX_SYMBOLS, COIN_TIME_VERSION,
  normalizeCoinTime, summarizeCoinTime, updateCoinTimeAnalysis
} from "../lib/coin-time-analysis.js";

const BUCKET = COIN_TIME_BUCKET_MS;
const BASE = Math.floor(1_700_000_000_000 / BUCKET) * BUCKET;
const q = (symbol, price, volumeQuote = 10000, change24h = 0) => ({
  symbol, bid: price * 0.999, ask: price * 1.001, volumeQuote, change24h,
  at: BASE
});
const marketOf = (quotes) => ({ quotes });
const step = (state, index, quotes, extra = {}) =>
  updateCoinTimeAnalysis(state, { market: marketOf(quotes), now: BASE + index * BUCKET, ...extra });

test("eerste update maakt één tijdvak en kiest munten op volume en prioriteit", () => {
  const result = step(null, 0, [
    q("BTC", 100, 900000), q("ETH", 50, 500000), q("ALT", 1, 100),
    q("PRIO", 3, 10), q("BAD", -1, 999999), q("XRP", 2, 400000)
  ], { prioritySymbols: ["PRIO"] });
  assert.equal(result.changed, true);
  assert.equal(result.coinTime.version, COIN_TIME_VERSION);
  assert.equal(result.coinTime.buckets.length, 1);
  assert.equal(result.bucketAt, BASE);
  assert.deepEqual(Object.keys(result.coinTime.symbols), ["PRIO", "BTC", "ETH", "XRP", "ALT"]);
  assert.equal(result.coinTime.symbols.BTC.prices[0], 100);
  assert.equal(result.coinTime.symbols.BTC.volumes[0], 900000);
  assert.equal(result.coinTime.symbols.BAD, undefined);
  assert.deepEqual(result.newlyTracked.sort(), ["ALT", "BTC", "ETH", "PRIO", "XRP"]);
  assert.equal(result.analysis.points, 1);
});

test("zelfde tijdvak maakt geen nieuw punt maar werkt de laatste koers bij", () => {
  const first = step(null, 0, [q("BTC", 100)]);
  const second = updateCoinTimeAnalysis(first.coinTime, {
    market: marketOf([q("BTC", 105)]), now: BASE + 5 * 60000
  });
  assert.equal(second.changed, true);
  assert.equal(second.coinTime.buckets.length, 1);
  assert.equal(second.coinTime.symbols.BTC.prices.length, 1);
  assert.equal(second.coinTime.symbols.BTC.prices[0], 105);
  const third = updateCoinTimeAnalysis(second.coinTime, {
    market: marketOf([q("BTC", 105)]), now: BASE + 10 * 60000
  });
  assert.equal(third.changed, false);
  assert.equal(third.coinTime.buckets.length, 1);
  assert.equal(third.coinTime.updatedAt, second.coinTime.updatedAt);
});

test("opeenvolgende tijdvakken berekenen 30m-, 1u- en 4u-verandering", () => {
  const prices = [100, 110, 121, 121, 121, 121, 121, 121, 121];
  let state = null;
  for (let index = 0; index < prices.length; index += 1) {
    state = step(state, index, [q("BTC", prices[index], 1000, 12.5)]).coinTime;
  }
  const analysis = summarizeCoinTime(state, { now: BASE + 8 * BUCKET });
  const btc = analysis.symbols.find((row) => row.symbol === "BTC");
  assert.equal(analysis.points, 9);
  assert.equal(btc.changePct.m30, 0);
  assert.equal(btc.changePct.h1, 0);
  assert.equal(btc.changePct.h4, 21);
  assert.equal(btc.changePct.h2, 0);
  assert.equal(btc.trend, "zijwaarts");

  let short = null;
  short = step(short, 0, [q("ETH", 100, 5000, 4)]).coinTime;
  short = step(short, 1, [q("ETH", 108, 5000, 4)]).coinTime;
  short = step(short, 2, [q("ETH", 121, 5000, 4)]).coinTime;
  const eth = summarizeCoinTime(short, { now: BASE + 2 * BUCKET }).symbols[0];
  assert.equal(eth.changePct.m30, 12.04);
  assert.equal(eth.changePct.h1, 21);
  assert.equal(eth.changePct.h2, null);
  assert.equal(eth.changePct.h4, null);
  assert.equal(eth.changePct.h24, 4);
  assert.equal(eth.trend, "stijgend");
  assert.ok(eth.volatilityPct > 0);
});

test("24u komt uit historie zodra die 24u overspant en anders uit ticker-verandering", () => {
  let state = null;
  for (let index = 0; index <= 48; index += 1) {
    state = step(state, index, [q("SOL", 100 + index, 1000, 999)]).coinTime;
  }
  const analysis = summarizeCoinTime(state, { now: BASE + 48 * BUCKET });
  const sol = analysis.symbols[0];
  assert.equal(analysis.points, 48);
  assert.equal(sol.price, 148);
  assert.equal(sol.changePct.h24, 46.53);
  const fallback = summarizeCoinTime(state, { now: BASE + 48 * BUCKET, quotes: { SOL: { symbol: "SOL", price: 148, change24h: 7.5 } } });
  assert.equal(fallback.symbols[0].price, 148);
  assert.equal(fallback.symbols[0].changePct.h24, 46.53);
  assert.equal(fallback.symbols[0].changePct.m30, 0.68);
});

test("grenzen: maximaal 48 punten en het ingestelde maximum aantal munten, prioriteit blijft", () => {
  const total = COIN_TIME_MAX_SYMBOLS + 10;
  const quotes = [];
  for (let index = 0; index < total; index += 1) quotes.push(q(`C${String(index).padStart(3, "0")}`, 1 + index / 10, index * 100));
  quotes.push(q("PRIO", 2, 1));
  const highest = `C${String(total - 1).padStart(3, "0")}`;
  let result = updateCoinTimeAnalysis(null, { market: marketOf(quotes), now: BASE, prioritySymbols: ["PRIO"] });
  assert.equal(Object.keys(result.coinTime.symbols).length, COIN_TIME_MAX_SYMBOLS);
  assert.ok(result.coinTime.symbols.PRIO);
  assert.equal(Object.keys(result.coinTime.symbols)[0], "PRIO");
  assert.ok(result.coinTime.symbols[highest]);
  for (let index = 1; index <= 55; index += 1) {
    result = updateCoinTimeAnalysis(result.coinTime, { market: marketOf(quotes), now: BASE + index * BUCKET });
  }
  assert.equal(result.coinTime.buckets.length, COIN_TIME_MAX_POINTS);
  assert.equal(result.coinTime.symbols[highest].prices.length, COIN_TIME_MAX_POINTS);
  assert.ok(result.coinTime.symbols.PRIO);
  assert.equal(normalizeCoinTime(result.coinTime).buckets.length, COIN_TIME_MAX_POINTS);
});

test("ontbrekende koers vult null, houdt laatste prijs en verwijdert munt niet direct", () => {
  let result = step(null, 0, [q("BTC", 100, 1000, 5), q("ETH", 10, 500, 1)]);
  result = updateCoinTimeAnalysis(result.coinTime, { market: marketOf([q("BTC", 120, 1200, 8)]), now: BASE + BUCKET });
  const btc = result.coinTime.symbols.BTC;
  const eth = result.coinTime.symbols.ETH;
  assert.deepEqual(btc.prices, [100, 120]);
  assert.deepEqual(eth.prices, [10, null]);
  assert.deepEqual(eth.volumes, [500, null]);
  const analysis = summarizeCoinTime(result.coinTime, { now: BASE + BUCKET });
  const ethRow = analysis.symbols.find((row) => row.symbol === "ETH");
  assert.equal(ethRow.price, 10);
  assert.equal(ethRow.changePct.m30, 0);
  assert.equal(analysis.counts.symbols, 2);
  assert.equal(result.dropped.length, 0);
});

test("quotes uit candidates en tracked werken ook zonder market.quotes", () => {
  const market = {
    quotes: {},
    candidates: [{ symbol: "ABC", quote: { bid: 1.99, ask: 2.01, volumeQuote: 2000, change24h: 3 } }],
    tracked: { DEF: { symbol: "DEF", quote: { price: 4, volume: 500, change24h: -2 } } },
    markets: [{ market: "GHI-EUR", bid: 9, ask: 9.2, volumeQuote: 700 }]
  };
  const result = updateCoinTimeAnalysis(null, { market, now: BASE });
  assert.deepEqual(Object.keys(result.coinTime.symbols).sort(), ["ABC", "DEF", "GHI"]);
  assert.equal(result.coinTime.symbols.ABC.prices[0], 2);
  assert.equal(result.coinTime.symbols.DEF.prices[0], 4);
  assert.ok(result.coinTime.symbols.GHI.prices[0] > 9);
});

test("lege of ongeldige opslag geeft veilige lege samenvatting met alle botbriefs", () => {
  const empty = summarizeCoinTime(null, { now: BASE });
  assert.equal(empty.points, 0);
  assert.deepEqual(empty.symbols, []);
  assert.deepEqual(empty.counts, { symbols: 0, rising: 0, falling: 0, flat: 0, movers: 0 });
  for (const key of ["chief", "scout", "whale", "sniper", "shill", "signal", "journal"]) {
    assert.equal(typeof empty.botBriefs[key], "string");
    assert.ok(empty.botBriefs[key].length > 30);
    assert.ok(empty.botBriefs[key].startsWith(key.toUpperCase()));
  }
  assert.ok(empty.note.includes("Alleen-lezen"));
  const bad = normalizeCoinTime({ buckets: ["x", 0, -1, 30, 30], symbols: { "bad symbol": {}, BTC: { prices: ["x", -5, 100] } } });
  assert.deepEqual(bad.buckets, [0, 30]);
  assert.deepEqual(bad.symbols.BTC.prices, [null, 100]);
});

test("botbriefs noemen kansen, risico's en cross-time-momentum eerlijk", () => {
  let state = null;
  for (let index = 0; index <= 8; index += 1) {
    state = step(state, index, [
      q("AAA", 100 + index * 2, 900000, 1),
      q("BBB", 60 - index, 400000, -1),
      q("CCC", 5 + index * 0.1, 1500, 0)
    ]).coinTime;
  }
  const analysis = summarizeCoinTime(state, { now: BASE + 8 * BUCKET });
  assert.deepEqual(Object.keys(analysis.botBriefs).sort(), ["chief", "journal", "scout", "shill", "signal", "sniper", "whale"]);
  assert.ok(analysis.botBriefs.chief.includes("CHIEF"));
  assert.ok(analysis.botBriefs.scout.includes("AAA"));
  assert.ok(analysis.botBriefs.whale.includes("AAA"));
  assert.ok(analysis.botBriefs.whale.includes("CCC"));
  assert.ok(analysis.botBriefs.sniper.includes("AAA"));
  assert.ok(analysis.botBriefs.shill.includes("AAA"));
  assert.ok(analysis.botBriefs.signal.includes("AAA"));
  assert.ok(analysis.botBriefs.journal.includes("JOURNAL"));
  assert.equal(analysis.counts.rising, 2);
  assert.equal(analysis.counts.falling, 1);
  assert.ok(analysis.topGainers.some((row) => row.symbol === "AAA"));
  assert.ok(analysis.topLosers.some((row) => row.symbol === "BBB"));
  assert.ok(analysis.movers.length >= 2);
  assert.ok(analysis.symbols.find((row) => row.symbol === "CCC").flags.includes("lage-liquidity"));
});

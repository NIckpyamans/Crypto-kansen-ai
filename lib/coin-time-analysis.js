// Pure, read-only munt-tijdanalyse. Houdt per munt prijs, volume en 24u-
// verandering bij in vaste tijdvakken en geeft korte, eerlijke briefings door
// aan de juiste AI-bots. Geen orders, geen netwerk, geen opslag.
export const COIN_TIME_VERSION = 1;
export const COIN_TIME_BUCKET_MS = 30 * 60000;
export const COIN_TIME_MAX_POINTS = 48;
export const COIN_TIME_MAX_SYMBOLS = 120;

const SYMBOL = /^[A-Z0-9]{2,15}$/;
const LOOKBACKS = [
  ["m30", 30 * 60000],
  ["h1", 60 * 60000],
  ["h2", 120 * 60000],
  ["h4", 240 * 60000],
  ["h24", 24 * 60 * 60000]
];

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const pos = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
};
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const cleanSymbol = (value) => {
  const symbol = String(value || "").trim().toUpperCase().replace(/-EUR$/, "");
  return SYMBOL.test(symbol) ? symbol : null;
};
const arrayFor = (value, length, pick) => {
  const source = Array.isArray(value) ? value : [];
  const aligned = source.slice(-length).map((item) => pick(item));
  while (aligned.length < length) aligned.unshift(null);
  return aligned;
};
const pctChange = (from, to) => {
  if (!(from > 0) || !(to > 0)) return null;
  return round(((to / from) - 1) * 100, 2);
};
const priceOf = (quote) => {
  const explicit = pos(quote?.price) ?? pos(quote?.last) ?? pos(quote?.mid);
  if (explicit !== null) return explicit;
  const bid = pos(quote?.bid);
  const ask = pos(quote?.ask);
  if (bid !== null && ask !== null && ask >= bid) return (bid + ask) / 2;
  return bid ?? ask;
};
const volumeOf = (quote) => {
  for (const key of ["volumeQuote", "volume", "volume24h", "quoteVolume"]) {
    const value = Number(quote?.[key]);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  return null;
};
const change24Of = (quote) => {
  for (const key of ["change24h", "change24HPct", "priceChange24hPct", "change24hPct"]) {
    const value = Number(quote?.[key]);
    if (Number.isFinite(value)) return value;
  }
  return null;
};
const quoteMap = (value) => {
  if (value instanceof Map) return value;
  return value && typeof value === "object" ? value : {};
};
const quoteList = (value) => {
  const map = quoteMap(value);
  return map instanceof Map ? [...map.values()] : Object.values(map);
};

export function normalizeCoinTime(value) {
  const bucketMs = Number(value?.bucketMs) > 0 ? Number(value.bucketMs) : COIN_TIME_BUCKET_MS;
  const rawBuckets = Array.isArray(value?.buckets)
    ? value.buckets.map(Number).filter((item) => Number.isFinite(item) && item >= 0)
    : [];
  const buckets = [...new Set(rawBuckets)].sort((a, b) => a - b).slice(-COIN_TIME_MAX_POINTS);
  const length = buckets.length;
  const symbols = {};
  const entries = value?.symbols && typeof value.symbols === "object" ? Object.entries(value.symbols) : [];
  for (const [rawSymbol, raw] of entries) {
    const symbol = cleanSymbol(rawSymbol);
    if (!symbol || symbols[symbol]) continue;
    if (Object.keys(symbols).length >= COIN_TIME_MAX_SYMBOLS) break;
    symbols[symbol] = {
      prices: arrayFor(raw?.prices, length, (item) => pos(item)),
      volumes: arrayFor(raw?.volumes, length, (item) => {
        if (item === null || item === undefined || item === "") return null;
        const number = Number(item);
        return Number.isFinite(number) && number >= 0 ? number : null;
      }),
      change24h: arrayFor(raw?.change24h, length, (item) => {
        const number = Number(item);
        return item !== null && item !== "" && Number.isFinite(number) ? number : null;
      }),
      lastAt: isNum(Number(raw?.lastAt)) ? Number(raw.lastAt) : null
    };
  }
  return {
    version: COIN_TIME_VERSION,
    updatedAt: isNum(Number(value?.updatedAt)) ? Number(value.updatedAt) : null,
    bucketMs,
    lastBucketAt: buckets.length ? buckets[buckets.length - 1] : null,
    buckets,
    symbols
  };
}

function collectQuotes(market, now) {
  const found = new Map();
  const add = (raw, symbolHint = null) => {
    if (!raw || typeof raw !== "object") return;
    const symbol = cleanSymbol(symbolHint || raw.symbol || raw.market || raw.ticker);
    if (!symbol) return;
    const price = priceOf(raw);
    if (!(price > 0)) return;
    const volume = volumeOf(raw);
    const change24h = change24Of(raw);
    const existing = found.get(symbol);
    if (existing && existing.volume >= (volume ?? -1) && (priceOf(existing) > 0)) {
      // Houd de versere of vollere quote, maar vul ontbrekende velden aan.
      found.set(symbol, {
        ...raw, symbol, price, volume: volume ?? existing.volume,
        change24h: change24h ?? existing.change24h,
        at: Math.max(existing.at ?? 0, Number(raw.at) || now)
      });
      return;
    }
    found.set(symbol, {
      ...raw, symbol, price, volume: volume ?? existing?.volume ?? null,
      change24h: change24h ?? existing?.change24h ?? null,
      at: Number(raw.at) || now
    });
  };
  if (!market || typeof market !== "object") return found;
  for (const quote of quoteList(market.quotes)) add(quote);
  for (const candidate of Array.isArray(market.candidates) ? market.candidates : []) {
    add(candidate?.quote, candidate?.symbol);
    if (!candidate?.quote) add(candidate);
  }
  for (const tracked of Object.values(market.tracked && typeof market.tracked === "object" ? market.tracked : {})) {
    add(tracked?.quote, tracked?.symbol);
    if (!tracked?.quote) add(tracked);
  }
  for (const item of Array.isArray(market.markets) ? market.markets : []) add(item);
  const universe = market.universe;
  if (universe && typeof universe === "object") {
    for (const item of Array.isArray(universe.markets) ? universe.markets : []) add(item);
    for (const item of Array.isArray(universe.decisions) ? universe.decisions : []) add(item?.quote, item?.symbol);
    for (const item of Array.isArray(universe.assets) ? universe.assets : []) add(item);
  }
  return found;
}

function newSymbolRow(length, price, volume, change24h, at) {
  const row = {
    prices: Array(length).fill(null), volumes: Array(length).fill(null),
    change24h: Array(length).fill(null), lastAt: null
  };
  if (length > 0 && price !== null) {
    row.prices[length - 1] = price;
    row.volumes[length - 1] = volume;
    row.change24h[length - 1] = change24h;
    row.lastAt = at;
  }
  return row;
}

export function updateCoinTimeAnalysis(previous, { market = null, now = Date.now(), prioritySymbols = [] } = {}) {
  const base = normalizeCoinTime(previous);
  const at = isNum(Number(now)) ? Number(now) : Date.now();
  const quotes = collectQuotes(market, at);
  const priority = [];
  for (const raw of Array.isArray(prioritySymbols) ? prioritySymbols : []) {
    const symbol = cleanSymbol(raw);
    if (symbol && !priority.includes(symbol)) priority.push(symbol);
  }
  const existingSymbols = Object.keys(base.symbols);
  const existingSet = new Set(existingSymbols);
  const usable = (symbol) => quotes.has(symbol) || (existingSet.has(symbol) &&
    base.symbols[symbol].prices.some((price) => price !== null));
  const selected = [];
  const addSelected = (symbol) => {
    if (symbol && usable(symbol) && !selected.includes(symbol) && selected.length < COIN_TIME_MAX_SYMBOLS) selected.push(symbol);
  };
  for (const symbol of priority) addSelected(symbol);
  for (const symbol of existingSymbols) addSelected(symbol);
  const fresh = [...quotes.keys()].filter((symbol) => !selected.includes(symbol))
    .sort((a, b) => (quotes.get(b).volume ?? -1) - (quotes.get(a).volume ?? -1) || a.localeCompare(b));
  for (const symbol of fresh) addSelected(symbol);

  if (!quotes.size && !base.buckets.length) {
    const empty = { ...base, bucketMs: COIN_TIME_BUCKET_MS };
    return { coinTime: empty, changed: false, bucketAt: null, newlyTracked: [], dropped: [],
      analysis: summarizeCoinTime(empty, { now: at }) };
  }

  const bucketMs = COIN_TIME_BUCKET_MS;
  const currentBucket = Math.floor(at / bucketMs) * bucketMs;
  const lastBucket = base.buckets.length ? base.buckets[base.buckets.length - 1] : null;
  const isNewBucket = lastBucket === null || currentBucket > lastBucket;
  const sameBucket = lastBucket !== null && currentBucket === lastBucket;
  const buckets = isNewBucket ? [...base.buckets, currentBucket].slice(-COIN_TIME_MAX_POINTS) : [...base.buckets];
  if (isNewBucket && lastBucket !== null && currentBucket - lastBucket > bucketMs * 1.5) {
    // Geen kunstmatige tussenpunten: een gat blijft zichtbaar in de tijdas.
  }
  const length = buckets.length;
  const symbols = {};
  let changed = isNewBucket;
  let newlyTracked = [];
  const dropped = existingSymbols.filter((symbol) => !selected.includes(symbol));

  for (const symbol of selected) {
    const previousRow = base.symbols[symbol];
    const quote = quotes.get(symbol) || null;
    const price = quote ? priceOf(quote) : null;
    const volume = quote ? quote.volume : null;
    const change24h = quote ? quote.change24h : null;
    if (!previousRow) {
      symbols[symbol] = newSymbolRow(length, price, volume, change24h, at);
      newlyTracked.push(symbol);
      changed = true;
      continue;
    }
    let row = {
      prices: [...previousRow.prices], volumes: [...previousRow.volumes],
      change24h: [...previousRow.change24h], lastAt: previousRow.lastAt
    };
    // Lijn de bestaande arrays uit op de nieuwe buckets (alleen rechts toevoegen).
    if (isNewBucket) {
      while (row.prices.length < length - 1) {
        row.prices.unshift(null); row.volumes.unshift(null); row.change24h.unshift(null);
      }
      row.prices = row.prices.slice(-(length - 1));
      row.volumes = row.volumes.slice(-(length - 1));
      row.change24h = row.change24h.slice(-(length - 1));
      row.prices.push(price);
      row.volumes.push(price !== null ? volume : null);
      row.change24h.push(price !== null ? change24h : null);
      if (price !== null) { row.lastAt = at; changed = true; }
    } else if (sameBucket && price !== null && length > 0) {
      const slot = length - 1;
      const previousPrice = row.prices[slot];
      const previousVolume = row.volumes[slot];
      const previousChange = row.change24h[slot];
      const different = previousPrice !== price || previousVolume !== volume || previousChange !== change24h;
      row.prices[slot] = price;
      row.volumes[slot] = volume;
      row.change24h[slot] = change24h;
      if (different || row.lastAt === null) { row.lastAt = at; changed = true; }
    }
    symbols[symbol] = {
      prices: arrayFor(row.prices, length, (item) => pos(item)),
      volumes: arrayFor(row.volumes, length, (item) => {
        if (item === null || item === undefined || item === "") return null;
        const number = Number(item);
        return Number.isFinite(number) && number >= 0 ? number : null;
      }),
      change24h: arrayFor(row.change24h, length, (item) => {
        const number = Number(item);
        return item !== null && item !== "" && Number.isFinite(number) ? number : null;
      }),
      lastAt: row.lastAt
    };
  }
  if (dropped.length) changed = true;
  const coinTime = normalizeCoinTime({
    version: COIN_TIME_VERSION, updatedAt: changed ? at : base.updatedAt, bucketMs,
    buckets, symbols
  });
  return {
    coinTime, changed, bucketAt: coinTime.lastBucketAt, newlyTracked, dropped,
    analysis: summarizeCoinTime(coinTime, { now: at })
  };
}

function historyChange(buckets, prices, now, lookbackMs, bucketMs) {
  const target = now - lookbackMs;
  const epsilon = Math.max(1, Number(bucketMs) || COIN_TIME_BUCKET_MS);
  // Zoek de koers rond het begin van het venster. Bij een volle 48-punts
  // geschiedenis ligt het oudste punt maximaal één tijdvak na het 24u-target;
  // dat is de best beschikbare 24u-basis en wordt alleen dan gebruikt.
  for (let index = buckets.length - 1; index >= 0; index -= 1) {
    if (buckets[index] <= target && prices[index] !== null) return prices[index];
  }
  const oldest = buckets.length ? buckets[0] : null;
  if (oldest !== null && oldest > target && oldest - target <= epsilon && prices[0] !== null) return prices[0];
  return null;
}

function latestValue(values) {
  for (let index = values.length - 1; index >= 0; index -= 1) {
    if (values[index] !== null) return values[index];
  }
  return null;
}

function volatilityOf(prices) {
  const clean = prices.filter((price) => price !== null);
  if (clean.length < 3) return null;
  const changes = [];
  for (let index = 1; index < clean.length; index += 1) {
    if (clean[index - 1] > 0) changes.push(((clean[index] / clean[index - 1]) - 1) * 100);
  }
  if (changes.length < 2) return null;
  const mean = changes.reduce((sum, value) => sum + value, 0) / changes.length;
  const variance = changes.reduce((sum, value) => sum + (value - mean) ** 2, 0) / changes.length;
  return round(Math.sqrt(variance), 2);
}

function flagsFor({ changePct, trend, volatilityPct, volumeQuote, points }) {
  const flags = [];
  if (points < 2) flags.push("geen-historie");
  if (isNum(changePct.h24) && changePct.h24 >= 5) flags.push("24u-stijger");
  if (isNum(changePct.h24) && changePct.h24 <= -5) flags.push("24u-daler");
  if (isNum(changePct.h1) && Math.abs(changePct.h1) >= 2) flags.push("uitschieter-1u");
  if (isNum(volatilityPct) && volatilityPct >= 1.5) flags.push("hoge-volatiliteit");
  if (isNum(volumeQuote) && volumeQuote < 5000) flags.push("lage-liquidity");
  if (trend === "zijwaarts" && points >= 2) flags.push("zijwaarts");
  return flags;
}

function primaryChange(row) {
  for (const key of ["h24", "h4", "h1", "m30"]) {
    if (isNum(row.changePct[key])) return { key, value: row.changePct[key] };
  }
  return null;
}

function fmt(value, digits = 2, suffix = "%") {
  return isNum(value) ? `${value > 0 ? "+" : ""}${new Intl.NumberFormat("nl-NL", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)}${suffix}` : "—";
}
const eurCompact = (value) => isNum(value)
  ? new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", notation: "compact", maximumFractionDigits: 1 }).format(value)
  : "onbekend";

function buildBotBriefs(report) {
  const rows = report.symbols;
  const counts = report.counts;
  if (!rows.length) {
    const empty = "Nog geen munt-tijddata beschikbaar; er is niets gemeten en dus ook geen conclusie.";
    return {
      chief: `CHIEF: ${empty}`, scout: `SCOUT: ${empty}`, whale: `WHALE: ${empty}`,
      sniper: `SNIPER: ${empty}`, shill: `SHILL: ${empty}`, signal: `SIGNAL: ${empty}`,
      journal: `JOURNAL: ${empty}`
    };
  }
  const topGainer = report.topGainers[0];
  const topLoser = report.topLosers[0];
  const breadth = counts.rising > counts.falling ? "positieve breedte" : counts.falling > counts.rising ? "negatieve breedte" : "gemengde breedte";
  const chief = `CHIEF: ${counts.symbols} munten gevolgd over ${report.points} tijdvakken (${Math.round(report.bucketMs / 60000)} min). ${counts.rising} stijgend, ${counts.falling} dalend, ${counts.flat} zijwaarts: ${breadth}.${topGainer ? ` Sterkste ${topGainer._window}: ${topGainer.symbol} ${fmt(topGainer.changePct[topGainer._window])}.` : ""}${topLoser ? ` Zwakste ${topLoser._window}: ${topLoser.symbol} ${fmt(topLoser.changePct[topLoser._window])}.` : ""}`;

  const recent = rows.map((row) => ({ row, change: row.changePct.m30 ?? row.changePct.h1 }))
    .filter((item) => isNum(item.change)).sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, 3);
  const scout = recent.length
    ? `SCOUT: sterkste recente bewegingen: ${recent.map((item) => `${item.row.symbol} ${fmt(item.change)}`).join(", ")}. Controleer volume en nieuws voordat dit een kans is.`
    : "SCOUT: nog geen recente 30m/1u-beweging gemeten; wacht op meer tijdvakken.";

  const liquid = rows.filter((row) => isNum(row.volumeQuote)).sort((a, b) => b.volumeQuote - a.volumeQuote).slice(0, 3);
  const thin = rows.filter((row) => row.flags.includes("lage-liquidity")).length;
  const whale = liquid.length
    ? `WHALE: hoogste quotevolume: ${liquid.map((row) => `${row.symbol} ${eurCompact(row.volumeQuote)}`).join(", ")}.${thin ? ` ${thin} munt(en) met lage liquidity (< €5k).` : " Geen lage-liquidity-munten."}`
    : "WHALE: geen volumegegevens beschikbaar; liquidity is niet te beoordelen.";

  const momentum = rows.filter((row) => isNum(row.changePct.h1) && isNum(row.changePct.h4) &&
    row.changePct.h1 > 0 && row.changePct.h4 > 0)
    .sort((a, b) => (b.changePct.h1 + b.changePct.h4) - (a.changePct.h1 + a.changePct.h4)).slice(0, 3);
  const sniper = momentum.length
    ? `SNIPER: momentum op 1u én 4u: ${momentum.map((row) => `${row.symbol} (${fmt(row.changePct.h1)} / ${fmt(row.changePct.h4)})`).join(", ")}. Alleen instappen bij bevestigde breakout en geldige stop.`
    : "SNIPER: geen munt stijgt op zowel 1u als 4u; geen momentum-setup.";

  const hot = rows.filter((row) => Math.abs(row.changePct.h1 ?? 0) >= 3 || (isNum(row.volatilityPct) && row.volatilityPct >= 3))
    .sort((a, b) => Math.abs(b.changePct.h1 ?? 0) - Math.abs(a.changePct.h1 ?? 0)).slice(0, 3);
  const shill = hot.length
    ? `SHILL: uitschieters/volatiliteit: ${hot.map((row) => `${row.symbol} ${fmt(row.changePct.h1 ?? primaryChange(row)?.value)} (vol ${fmt(row.volatilityPct)})`).join(", ")}. Behandel als hypeverdacht tot nieuws en volume het bevestigen.`
    : "SHILL: geen extreme uitschieter (1u ≥ 3% of volatiliteit ≥ 3%); geen hype-alarm.";

  const aligned = momentum.length ? momentum[0].symbol : null;
  const conflicting = rows.filter((row) => {
    const values = [row.changePct.m30, row.changePct.h1, row.changePct.h4].filter(isNum);
    return values.length >= 2 && values.some((value) => value > 0) && values.some((value) => value < 0);
  }).slice(0, 3);
  const signal = `SIGNAL: cross-time bevestiging: ${aligned ? `${aligned} positief op 1u én 4u` : "geen munt positief op 1u én 4u"}.${conflicting.length ? ` Tegenstrijdig: ${conflicting.map((row) => row.symbol).join(", ")}.` : " Geen tegenstrijdige reeksen."}`;

  const journal = `JOURNAL: noteer ${topGainer ? `${topGainer.symbol} ${fmt(topGainer.changePct[topGainer._window])} als sterkste ${topGainer._window}-stijger` : "nog geen stijger"} en ${topLoser ? `${topLoser.symbol} ${fmt(topLoser.changePct[topLoser._window])} als zwakste ${topLoser._window}-daler` : "nog geen daler"}. Volg of de beweging doorzet; geen conclusie zonder meer tijdvakken.`;
  return { chief, scout, whale, sniper, shill, signal, journal };
}

export function summarizeCoinTime(value, { quotes = null, now = Date.now() } = {}) {
  const base = normalizeCoinTime(value);
  const at = isNum(Number(now)) ? Number(now) : Date.now();
  const live = new Map();
  for (const raw of quoteList(quotes)) {
    const symbol = cleanSymbol(raw?.symbol || raw?.market);
    const price = priceOf(raw);
    if (!symbol || !(price > 0)) continue;
    live.set(symbol, { symbol, price, volume: volumeOf(raw), change24h: change24Of(raw) });
  }
  const order = [...Object.keys(base.symbols), ...[...live.keys()].filter((symbol) => !base.symbols[symbol])]
    .slice(0, COIN_TIME_MAX_SYMBOLS);
  const rows = order.map((symbol) => {
    const stored = base.symbols[symbol];
    const overlay = live.get(symbol);
    const prices = stored ? stored.prices : [];
    const buckets = base.buckets;
    const latestStored = stored ? latestValue(stored.prices) : null;
    const price = overlay?.price ?? latestStored;
    const volumeQuote = overlay?.volume ?? (stored ? latestValue(stored.volumes) : null);
    const changePct = {};
    for (const [key, lookbackMs] of LOOKBACKS) {
      const basePrice = historyChange(buckets, prices, at, lookbackMs, base.bucketMs);
      changePct[key] = pctChange(basePrice, price);
    }
    if (changePct.h24 === null) {
      const fallback = overlay?.change24h ?? (stored ? latestValue(stored.change24h) : null);
      if (isNum(fallback)) changePct.h24 = round(fallback, 2);
    }
    const volatilityPct = volatilityOf(prices);
    const trendBasis = changePct.m30 ?? changePct.h1 ?? changePct.h4 ?? changePct.h24;
    const trend = !isNum(trendBasis) ? "onbekend"
      : Math.abs(trendBasis) < 0.15 ? "zijwaarts" : trendBasis > 0 ? "stijgend" : "dalend";
    const pricePoints = prices.filter((item) => item !== null).length;
    const flags = flagsFor({ changePct, trend, volatilityPct, volumeQuote, points: pricePoints });
    return { symbol, price: round(price, 8), changePct, trend, volatilityPct, volumeQuote,
      flags, lastAt: stored?.lastAt ?? null };
  });
  const traded = rows.filter((row) => isNum(row.price));
  const ranked = traded.map((row) => {
    const primary = primaryChange(row);
    return primary ? { ...primary, row } : null;
  }).filter(Boolean);
  const topGainers = ranked.filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value).slice(0, 3)
    .map((item) => ({ ...item.row, _window: item.key, changePct: item.row.changePct }));
  const topLosers = ranked.filter((item) => item.value < 0)
    .sort((a, b) => a.value - b.value).slice(0, 3)
    .map((item) => ({ ...item.row, _window: item.key, changePct: item.row.changePct }));
  const movers = ranked.filter((item) => Math.abs(item.value) >= 1)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, 5)
    .map((item) => ({ symbol: item.row.symbol, window: item.key, changePct: item.value, price: item.row.price }));
  const counts = {
    symbols: rows.length,
    rising: rows.filter((row) => row.trend === "stijgend").length,
    falling: rows.filter((row) => row.trend === "dalend").length,
    flat: rows.filter((row) => row.trend === "zijwaarts").length,
    movers: movers.length
  };
  const coverage = rows.filter((row) => isNum(row.changePct.h24)).length;
  const summary = !rows.length
    ? "Nog geen munt-tijdanalyse beschikbaar; de eerste meting vult het eerste tijdvak."
    : `${counts.symbols} munten gevolgd over ${base.buckets.length} tijdvak(ken) van ${Math.round(base.bucketMs / 60000)} min: ${counts.rising} stijgend, ${counts.falling} dalend, ${counts.flat} zijwaarts. ${coverage} met 24u-verandering.`;
  const report = {
    version: COIN_TIME_VERSION, updatedAt: base.updatedAt, at, bucketMs: base.bucketMs,
    points: base.buckets.length, buckets: [...base.buckets], symbols: rows,
    topGainers, topLosers, movers, summary, counts, botBriefs: {},
    note: "Alleen-lezen analyse per tijdvak. Ontbrekende historie geeft null; 24u valt alleen terug op de ticker-verandering als de geschiedenis korter is dan 24u. Munten zonder geldige prijs worden niet opgeslagen."
  };
  report.botBriefs = buildBotBriefs(report);
  return report;
}

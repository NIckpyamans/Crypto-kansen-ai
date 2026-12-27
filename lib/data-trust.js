// Datapoort: beoordeelt of koers- en kaarsdata vers, volledig en bevestigd
// genoeg zijn voordat een nieuwe instap of een sterk advies doorgaat. Alleen
// pure observatie: dit plaatst geen order en wijzigt het papierregister niet.
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const positive = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
};
const atMs = (value) => {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return number < 1e11 ? number * 1000 : number;
};

function check(code, label, status, detail) { return { code, label, status, detail }; }

// Beoordeelt losse data. `quote` is de actuele marktrij, `health` de
// marktgezondheid, `externalCheck` de Kraken-controle en `tracked` de
// technische frames van de gekozen munt.
export function assessDataTrust({ now = Date.now(), symbol = null, quote = null, orderBook = null,
  health = null, externalCheck = null, tracked = null } = {}) {
  const checks = [];
  const label = symbol ? `${String(symbol).toUpperCase()}/EUR` : "de markt";
  const bid = positive(quote?.bid), ask = positive(quote?.ask);
  const quoteAt = atMs(quote?.timestamp ?? quote?.at);
  const ageMs = quoteAt !== null ? Math.max(0, now - quoteAt) : null;
  if (!quote || !bid || !ask || ask < bid || quote.stale === true) {
    checks.push(check("quote", "Koers", "block", `${label} heeft geen geldige verse bied- en laatprijs.`));
  } else if (ageMs !== null && ageMs > 5 * 60000) {
    checks.push(check("quote", "Koers", "block", `${label} is ${Math.round(ageMs / 60000)} min oud; de grens is 5 min.`));
  } else if (ageMs !== null && ageMs > 2 * 60000) {
    checks.push(check("quote", "Koers", "warn", `${label} is ${Math.round(ageMs / 60000)} min oud.`));
  } else {
    checks.push(check("quote", "Koers", "ok", `${label} is vers${ageMs !== null ? ` (${Math.max(1, Math.round(ageMs / 1000))} s)` : ""}.`));
  }

  const computedSpread = bid && ask && ask >= bid ? ((ask - bid) / ((ask + bid) / 2)) * 100 : null;
  const spreadPct = isNum(computedSpread) ? computedSpread : positive(orderBook?.spreadPct);
  if (isNum(spreadPct)) {
    if (spreadPct > 5) checks.push(check("spread", "Spread", "block", `De spread is ${round(spreadPct, 2)}% en ligt boven de uitzondergrens van 5%.`));
    else if (spreadPct > 1) checks.push(check("spread", "Spread", "warn", `De spread is ${round(spreadPct, 2)}% en wijkt af van normale markten.`));
    else checks.push(check("spread", "Spread", "ok", `De spread is ${round(spreadPct, 3)}%.`));
  } else checks.push(check("spread", "Spread", "warn", "De spread kon niet worden berekend."));

  const technical = tracked?.technical && typeof tracked.technical === "object" ? tracked.technical : null;
  const frameKeys = ["fiveMinute", "fifteenMinute", "oneHour", "fourHour", "oneDay"];
  const missingFrames = technical
    ? frameKeys.filter((key) => technical[key] && technical[key].available === false).length
    : 0;
  const failedCandles = Number(health?.failedCandles ?? health?.market?.failedCandles ?? 0) || 0;
  const candlesOk = health?.candlesOk ?? health?.market?.candlesOk;
  if (health?.tickersOk === false || health?.market?.tickersOk === false) {
    checks.push(check("tickers", "Tickers", "block", "Bitvavo-tickers zijn niet gelezen."));
  } else if (missingFrames > 0) {
    checks.push(check("candles", "Kaarsen", "warn", `${missingFrames} van ${frameKeys.length} kaarsreeksen ontbreken voor ${label}.`));
  } else if (failedCandles > 0 || candlesOk === false || (tracked && technical && technical.available === false)) {
    checks.push(check("candles", "Kaarsen", "warn", failedCandles > 0
      ? `${failedCandles} kaarsreeksen konden niet worden gelezen.` : "De kaarsdata is onvolledig."));
  } else if (health?.orderBookOk === false || health?.market?.orderBookOk === false) {
    checks.push(check("orderbook", "Orderboek", "warn", "Het orderboek is niet gelezen."));
  } else {
    checks.push(check("candles", "Kaarsen", "ok", "Kaarsreeksen en orderboek zijn beschikbaar."));
  }

  if (externalCheck && typeof externalCheck === "object") {
    const source = externalCheck.source || "Kraken";
    if (externalCheck.status === "divergent") {
      checks.push(check("cross_source", "Tweede bron", "block",
        `${source} wijkt ${round(externalCheck.differencePercent, 2)}% af van Bitvavo; de grens is 2%.`));
    } else if (externalCheck.status === "unavailable") {
      checks.push(check("cross_source", "Tweede bron", "warn", `${source}-controle is nu niet beschikbaar.`));
    } else if (externalCheck.status === "consistent") {
      checks.push(check("cross_source", "Tweede bron", "ok",
        `${source} bevestigt de koers (${round(externalCheck.differencePercent, 3)}% verschil).`));
    } else {
      checks.push(check("cross_source", "Tweede bron", "ok", `${source} controleert deze munt niet; geen bezwaar.`));
    }
  } else {
    checks.push(check("cross_source", "Tweede bron", "warn", "Geen tweede broncontrole beschikbaar."));
  }

  if (health?.ok === false) checks.push(check("health", "Marktgezondheid", "warn", "De laatste marktcontrole meldde onvolledige data."));

  const blocked = checks.some((row) => row.status === "block");
  const warned = checks.some((row) => row.status === "warn");
  const issues = checks.filter((row) => row.status !== "ok");
  const penalties = checks.reduce((total, row) => total + (row.status === "block" ? 40 : row.status === "warn" ? 15 : 0), 0);
  const status = blocked ? "block" : warned ? "warn" : "ok";
  const summary = blocked
    ? (issues.find((row) => row.status === "block")?.detail || "De data is niet betrouwbaar genoeg.")
    : warned ? (issues[0]?.detail || "De data is bruikbaar met een aandachtspunt.")
      : "De koersdata is vers, volledig en bevestigd.";
  return { status, score: Math.max(0, 100 - penalties), symbol: symbol ? String(symbol).toUpperCase() : null,
    checks, issues, summary,
    note: "Datapoort: een blokkade stopt nieuwe instappen en sterke koopadviezen; verkopen worden nooit geblokkeerd." };
}

export function dataTrustBlockers(trust) {
  const issues = Array.isArray(trust?.issues) ? trust.issues : [];
  if (trust?.status !== "block") return [];
  return issues.filter((issue) => issue.status === "block").map((issue) => ({
    code: `data_trust_${issue.code}`, message: `Datapoort: ${issue.detail}`
  }));
}

export function dataTrustWarnings(trust) {
  const issues = Array.isArray(trust?.issues) ? trust.issues : [];
  return issues.filter((issue) => issue.status === "warn").map((issue) => ({
    code: `data_trust_${issue.code}`, message: `Datapoort: ${issue.detail}`
  }));
}

export function trustForMarket(market, symbol, now = Date.now()) {
  const clean = String(symbol || "").toUpperCase();
  const tracked = market?.tracked?.[clean] || null;
  const base = assessDataTrust({
    now, symbol: clean,
    quote: market?.quotes?.[clean] || MarketQuoteFromRow(market, clean),
    orderBook: market?.orderBook || null,
    health: market?.health || null,
    externalCheck: tracked?.externalCheck || market?.health?.externalChecks?.[clean] || null,
    tracked
  });
  if (market?.health?.entryReady === false && base.status !== "ok") {
    const issue = check("entry_not_ready", "Instapcontrole", "block", "De marktcontrole staat nieuwe instappen niet toe; de data is nog niet bevestigd.");
    const issues = [...base.issues, issue];
    const checks = [...base.checks.filter((row) => row.code !== "entry_not_ready"), issue];
    return { ...base, status: "block", issues, checks, score: Math.min(base.score, 30), summary: issue.detail };
  }
  return base;
}

function MarketQuoteFromRow(market, symbol) {
  const row = (Array.isArray(market?.markets) ? market.markets : []).find((item) => item?.symbol === symbol);
  if (!row) return null;
  return { bid: row.bid, ask: row.ask, mid: row.mid, price: row.price, timestamp: row.timestamp, stale: row.stale, spreadPct: row.spreadPct };
}

// Alleen het koopadvies wordt geblokkeerd; een verkoop- of uitstapadvies blijft
// altijd staan zodat een open positie nooit door een datastoring blijft zitten.
export function applyDataTrustToAdvice(advice, trust, { symbol = null } = {}) {
  if (!advice || typeof advice !== "object") return { advice, blocked: false, note: "Geen advies." };
  const clean = symbol ? String(symbol).toUpperCase() : null;
  const matches = (rowSymbol) => !clean || String(rowSymbol || "").toUpperCase() === clean;
  const next = structuredClone(advice);
  const blockedRows = [];
  if (trust?.status === "block") {
    for (const row of Array.isArray(next.buyAdvices) ? next.buyAdvices : []) {
      if (!matches(row.symbol)) continue;
      if (row.advice === "GEBLOKKEERD") {
        if (row.blocker?.code === "data-trust") blockedRows.push(row.symbol);
        continue;
      }
      row.advice = "GEBLOKKEERD";
      row.urgency = "wachten";
      row.reason = `Datapoort blokkeert: ${trust.summary}`;
      row.summary = "De koersdata is niet betrouwbaar genoeg voor een nieuw koopadvies.";
      row.blocker = { code: "data-trust", label: "Datapoort blokkeert", detail: trust.summary,
        fix: "Wacht tot de koersdata vers en bevestigd is." };
      row.needs = "Eerst nodig: wacht tot de datapoort weer groen is.";
      blockedRows.push(row.symbol);
    }
    const advisor = next.advisor && typeof next.advisor === "object" ? next.advisor : null;
    const buySide = next.side === "buy" || next.side === "wacht" || ["KOOP", "KOOPKANDIDAAT", "WACHT", "GEBLOKKEERD"].includes(next.verdict);
    if (buySide && matches(next.symbol || next.advisor?.symbol) && next.verdict !== "VERKOOP") {
      const target = next.symbol || next.advisor?.symbol || clean;
      next.verdict = "GEBLOKKEERD";
      next.tone = "warning";
      next.headline = `REGIE: geen koopadvies voor ${target ? `${target}/EUR` : "de markt"}. Datapoort blokkeert: ${trust.summary}`;
      next.summary = "De koersdata is niet vers of niet bevestigd door een tweede bron. Nieuwe instappen wachten tot de datapoort groen is.";
      next.nextStep = "Wacht tot de koersdata vers en bevestigd is; de paperbot en livehandel gebruiken dezelfde grens.";
      next.blocker = { code: "data-trust", label: "Datapoort blokkeert", detail: trust.summary,
        fix: "Wacht tot de koersdata vers en bevestigd is." };
      next.needs = "Eerst nodig: een verse koers die door een tweede bron wordt bevestigd.";
      if (next.snapshot) next.snapshot.verdict = "GEBLOKKEERD";
      if (advisor) {
        advisor.verdict = "GEBLOKKEERD";
        advisor.tone = "warning";
        advisor.headline = next.headline;
        advisor.side = next.side || advisor.side;
        if (advisor.snapshot) advisor.snapshot.verdict = "GEBLOKKEERD";
      }
    }
  }
  next.dataTrust = { status: trust?.status || "onbekend", summary: trust?.summary || "", issues: trust?.issues || [] };
  return { advice: next, blocked: blockedRows.length > 0 || (next.verdict === "GEBLOKKEERD" && advice.verdict !== "VERKOOP" && trust?.status === "block"),
    note: trust?.status === "block" ? "Datapoort blokkeert nieuwe koopadviezen." : (trust?.summary || "") };
}

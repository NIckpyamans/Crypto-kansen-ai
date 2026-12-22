// Read-only readiness check for paper and real execution. This module sends
// only GET requests to Bitvavo (balances, open orders, markets, book and time).
// It never imports or calls an order endpoint and never changes the ledger.
import { liveCaps, liveMasterEnabled, livePreflight, preflightBlockers, readinessBlockers, tradingMode } from "./live.js";

const BITVAVO = "https://api.bitvavo.com/v2";
const round = (value, digits = 2) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;

async function getJson(url, fetcher, timeoutMs = 7000) {
  try {
    const response = await fetcher(url, { method: "GET", signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/json" } });
    if (!response?.ok) return null;
    return await response.json();
  } catch { return null; }
}

const check = (code, label, ok, detail, optional = false) => ({ code, label, ok: Boolean(ok), detail, optional });

export async function runExecutionPreflight({ state = null, symbol = null, env = process.env, fetcher = fetch,
  now = Date.now(), storageConfigured = false } = {}) {
  const target = String(symbol || state?.position?.symbol || state?.pending?.symbol || "BTC").toUpperCase();
  const marketId = `${target}-EUR`;
  const paperMode = tradingMode(state) === "paper" && state?.mode === "paper";
  const paperChecks = [
    check("storage", "Blijvende opslag", storageConfigured, storageConfigured ? "Upstash Redis is gekoppeld." : "Upstash Redis ontbreekt; het register kan niet worden bewaard."),
    check("ledger", "Papierregister", Boolean(state), state ? "Het fictieve register is gelezen." : "Het fictieve register is niet leesbaar."),
    check("mode", "Fictieve modus", paperMode, paperMode ? "Fictief; echte orders staan uit." : "De actieve handelsmodus staat aan."),
    check("paused", "Proef actief", Boolean(state) && !state.paused, state?.paused ? "De paperproef staat gepauzeerd." : "De paperproef staat niet gepauzeerd."),
    check("cadence", "Minuutplanner", state?.cadence?.ready === true, state?.cadence?.ready === true
      ? `Klaar met ${Number(state.cadence.streak) || 0} vertrouwde oproepen.` : "Wacht op zes vertrouwde minuutoproepen."),
    check("marketData", "Laatste marktcontrole", Boolean(state?.lastCheck?.entryReady), state?.lastCheck?.entryReady
      ? "De laatste paperronde had volledige koersdata." : "Nog geen geslaagde paperronde met volledige koersdata.")
  ];
  const paperBlockers = paperChecks.filter((item) => !item.ok).map((item) => ({ code: item.code, message: item.detail, group: "paper" }));
  const paper = { ready: paperBlockers.length === 0, checks: paperChecks, blockers: paperBlockers };

  const caps = liveCaps(env);
  const credentials = Boolean(env.BITVAVO_API_KEY?.trim() && env.BITVAVO_API_SECRET?.trim());
  const realChecks = [
    check("masterSwitch", "Hoofdschakelaar echte handel", liveMasterEnabled(env), liveMasterEnabled(env)
      ? "LIVE_TRADING_ENABLED=1 staat aan." : "Staat uit; echte orders zijn uitgeschakeld."),
    check("credentials", "Bitvavo-leesrechten", credentials, credentials
      ? "API-sleutel aanwezig; alleen leesverzoeken worden gedaan." : "Geen Bitvavo API-sleutel; echte controle overgeslagen.")
  ];
  let preflight = null, marketInfo = null, book = null, serverTime = null;
  const [preflightResult, markets, tickerBook, time] = await Promise.all([
    credentials ? livePreflight({ env, fetcher, now }) : Promise.resolve(null),
    getJson(`${BITVAVO}/markets`, fetcher),
    getJson(`${BITVAVO}/ticker/book?market=${encodeURIComponent(marketId)}`, fetcher),
    getJson(`${BITVAVO}/time`, fetcher)
  ]);
  preflight = preflightResult;
  marketInfo = Array.isArray(markets) ? markets.find((row) => row?.market === marketId) || null : null;
  const bid = Number(tickerBook?.bid), ask = Number(tickerBook?.ask);
  book = bid > 0 && ask >= bid ? { bid, ask, spreadPct: ((ask - bid) / ((ask + bid) / 2)) * 100 } : null;
  const serverMs = Number(time?.time ?? time?.serverTime);
  const skewMs = Number.isFinite(serverMs) ? Math.abs(serverMs - now) : null;
  serverTime = Number.isFinite(serverMs) ? { serverMs, skewMs } : null;

  if (credentials) {
    realChecks.push(check("account", "Bitvavo-rekening lezen", preflight?.ok === true, preflight?.ok
      ? "Saldo en open orders zijn alleen-lezen opgehaald." : `Lezen mislukt: ${preflight?.error || "onbekende fout"}.`));
    if (preflight?.ok) {
      const holdings = Array.isArray(preflight.holdings) ? preflight.holdings : [];
      const targetHolding = holdings.find((row) => row.symbol === target);
      realChecks.push(check("eurBalance", "Vrij EUR-saldo", preflight.eurAvailable > 0.01,
        preflight.eurAvailable > 0.01 ? `€ ${round(preflight.eurAvailable, 2)} vrij.` : "Geen vrij EUR-saldo op Bitvavo."));
      realChecks.push(check("openOrders", "Open orders", preflight.openOrders === 0,
        preflight.openOrders === 0 ? "Geen openstaande orders." : `${preflight.openOrders} open order(s) op Bitvavo.`));
      realChecks.push(check("existingBalance", `${target}-saldo`, !targetHolding,
        targetHolding ? `Je hebt al ${target} op Bitvavo; de bot koopt niet bij.` : `Geen ${target} in bezit; geen dubbele aankoop.`));
    }
  }
  const minOrderQuote = Number(marketInfo?.minOrderInQuoteAsset);
  const minOrderBase = Number(marketInfo?.minOrderInBaseAsset);
  if (marketInfo) {
    const orderOk = !(Number.isFinite(minOrderQuote) && caps.maxOrderEur < minOrderQuote);
    realChecks.push(check("minOrder", "Minimum ordergrootte", orderOk,
      orderOk ? `Bitvavo minimum ${Number.isFinite(minOrderQuote) ? `€ ${round(minOrderQuote, 2)}` : "onbekend"}; live maximum € ${round(caps.maxOrderEur, 2)}.`
        : `Bitvavo minimum € ${round(minOrderQuote, 2)} ligt boven het live maximum € ${round(caps.maxOrderEur, 2)}.`));
    if (Number.isFinite(minOrderBase)) realChecks[realChecks.length - 1].detail += ` Minimaal ${minOrderBase} ${target}.`;
  } else {
    realChecks.push(check("minOrder", "Minimum ordergrootte", false, "Bitvavo-marktgegevens voor " + marketId + " zijn niet gelezen."));
  }
  realChecks.push(check("book", "Bied- en laatprijs", Boolean(book), book
    ? `${target}/EUR spread ${round(book.spreadPct, 3)}%.` : `Geen geldige bied- en laatprijs voor ${marketId}.`));
  realChecks.push(check("clock", "Klok versus Bitvavo", skewMs !== null && skewMs <= 10000, skewMs === null
    ? "Bitvavo-servertijd is niet gelezen." : `Tijdverschil ${Math.round(skewMs)} ms (maximaal 10000 ms).`));

  const blockers = [...readinessBlockers({ state, env })];
  if (preflight) blockers.push(...preflightBlockers(preflight, target));
  if (marketInfo && Number.isFinite(minOrderQuote) && caps.maxOrderEur < minOrderQuote) {
    blockers.push({ code: "order_below_minimum", message: `Live maximum € ${round(caps.maxOrderEur, 2)} ligt onder het Bitvavo-minimum van € ${round(minOrderQuote, 2)}.` });
  }
  if (skewMs !== null && skewMs > 10000) blockers.push({ code: "clock_skew", message: "De klok wijkt meer dan 10 seconden af van Bitvavo." });
  if (!book) blockers.push({ code: "book_unavailable", message: `Geen geldige bied- en laatprijs voor ${marketId}.` });
  const uniqueBlockers = [...new Map(blockers.map((item) => [item.code, { code: item.code, message: item.message }])).values()];
  const realExecution = {
    ready: uniqueBlockers.length === 0 && realChecks.every((item) => item.ok),
    enabled: liveMasterEnabled(env), liveMode: tradingMode(state) === "live",
    checks: realChecks, blockers: uniqueBlockers, caps,
    preflight: preflight?.ok ? { eurAvailable: round(preflight.eurAvailable, 2), holdings: preflight.holdings, openOrders: preflight.openOrders } : null,
    market: marketInfo ? { market: marketId, minOrderQuote: Number.isFinite(minOrderQuote) ? minOrderQuote : null,
      minOrderBase: Number.isFinite(minOrderBase) ? minOrderBase : null, spreadPct: book ? round(book.spreadPct, 4) : null } : null,
    clock: serverTime ? { serverMs: serverTime.serverMs, skewMs: serverTime.skewMs } : null
  };
  return { version: 1, readOnly: true, ordersPlaced: 0, checkedAt: now, symbol: target,
    source: "Alleen leesverzoeken; er is geen order verstuurd.", paper, realExecution };
}

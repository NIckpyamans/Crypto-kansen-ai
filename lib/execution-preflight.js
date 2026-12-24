// Read-only readiness check for paper and real execution. This module sends
// only GET requests to Bitvavo (balances, open orders, markets, book and time).
// It never imports or calls an order endpoint and never changes the ledger.
import { EXECUTION_COST_RATE, MAKER_COST_RATE, MAX_SPREAD_PCT } from "./config.js";
import { plannerSummary } from "./cadence.js";
import { liveCaps, liveEvidence, liveMasterEnabled, liveOrderSizing, livePreflight, preflightBlockers, readinessBlockers, tradingMode } from "./live.js";
import { riskPreview } from "./risk-preview.js";
import { deadManStatus } from "./dead-man.js";
import { depthBlocker, depthCheck, maxSlippagePct } from "./depth-check.js";
import { benchmarkBlockers } from "./benchmark-hurdle.js";
import { depthRequired } from "./live-entry-guard.js";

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
  const evidence = liveEvidence(state);
  realChecks.push(check("profitEvidence", "Bewijs van winst", evidence.passed, evidence.passed
    ? `${evidence.closedTrades} afgesloten papertrades over ${evidence.spanDays} dagen; onderkant 95%-band € ${round(evidence.lower, 2)} per trade.`
    : evidence.closedTrades < evidence.minTrades
      ? `Nog ${evidence.minTrades - evidence.closedTrades} van ${evidence.minTrades} afgesloten papertrades nodig (nu ${evidence.closedTrades}).`
      : evidence.spanDays < evidence.minDays
        ? `De meetperiode is ${evidence.spanDays} van minimaal ${evidence.minDays} dagen.`
        : `De 95%-band van het gemiddelde netto resultaat ligt niet boven €0 (${evidence.closedTrades} trades).`));
  const liveIntent = liveMasterEnabled(env) || tradingMode(state) === "live";
  const benchmark = liveIntent ? await benchmarkBlockers({ state, now, fetcher }) : { hurdle: null, blockers: [] };
  realChecks.push(check("benchmarkHurdle", "Vergelijking met BTC, mandje en contant", benchmark.hurdle ? benchmark.hurdle.passed : true,
    benchmark.hurdle
      ? `Paper ${benchmark.hurdle.paperRoiPct ?? "—"}% · contant 0% · BTC ${benchmark.hurdle.btcPct ?? "—"}% · mandje ${benchmark.hurdle.basketPct ?? "—"}% (${benchmark.hurdle.spanDays ?? "—"} dagen).`
      : "Niet gecontroleerd; live staat uit.", !liveIntent));
  let preflight = null, marketInfo = null, book = null, serverTime = null;
  const [preflightResult, markets, tickerBook, time, depthBook] = await Promise.all([
    credentials ? livePreflight({ env, fetcher, now }) : Promise.resolve(null),
    getJson(`${BITVAVO}/markets`, fetcher),
    getJson(`${BITVAVO}/ticker/book?market=${encodeURIComponent(marketId)}`, fetcher),
    getJson(`${BITVAVO}/time`, fetcher),
    getJson(`${BITVAVO}/${marketId}/book?depth=25`, fetcher)
  ]);
  preflight = preflightResult;
  // Mirror the live order sizing: an open paper position on the checked market
  // scales to the same share of the free live balance, otherwise the whole
  // spendable balance is the upper bound. This keeps the fee and minimum-order
  // checks aligned with what syncLive will actually send.
  const paperPosition = state && state.position?.symbol === target ? state.position
    : state && state.pending?.symbol === target ? state.pending : null;
  const plannedAllocation = preflight?.ok
    ? liveOrderSizing({ allocation: paperPosition ? paperPosition.allocation : 1,
      cash: paperPosition ? state.cash : 0, eurAvailable: preflight.eurAvailable, caps }).amountEur : null;
  const referenceOrder = Number.isFinite(caps.maxOrderEur) ? caps.maxOrderEur : plannedAllocation;
  const feeReference = referenceOrder ?? 0;
  realChecks.push(check("fees", "Bitvavo-tarief", true,
    `Marktorder ${round(EXECUTION_COST_RATE * 100, 2)}% per kant, limietorder ${round(MAKER_COST_RATE * 100, 2)}% (instaptarief). ${Number.isFinite(caps.maxOrderEur) ? `Bij je eigen maximum € ${round(caps.maxOrderEur, 2)}` : "Zonder vast maximum volgt de inzet de papierbot en je vrije EUR-saldo"} kost één marktorder ongeveer € ${round(feeReference * EXECUTION_COST_RATE, 2)}. Controleer je eigen tarief in Bitvavo.`));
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
    const orderOk = !(referenceOrder !== null && Number.isFinite(minOrderQuote) && referenceOrder < minOrderQuote);
    const limitText = Number.isFinite(caps.maxOrderEur) ? `eigen maximum € ${round(caps.maxOrderEur, 2)}`
      : referenceOrder !== null ? `vrij saldo € ${round(referenceOrder, 2)}` : "geen vast maximum";
    realChecks.push(check("minOrder", "Minimum ordergrootte", orderOk,
      orderOk ? `Bitvavo minimum ${Number.isFinite(minOrderQuote) ? `€ ${round(minOrderQuote, 2)}` : "onbekend"}; ${limitText}.`
        : `Bitvavo minimum € ${round(minOrderQuote, 2)} ligt boven ${limitText}.`));
    if (Number.isFinite(minOrderBase)) realChecks[realChecks.length - 1].detail += ` Minimaal ${minOrderBase} ${target}.`;
  } else {
    realChecks.push(check("minOrder", "Minimum ordergrootte", false, "Bitvavo-marktgegevens voor " + marketId + " zijn niet gelezen."));
  }
  realChecks.push(check("book", "Bied- en laatprijs", Boolean(book), book
    ? `${target}/EUR bied € ${round(book.bid, 4)}, laat € ${round(book.ask, 4)}.` : `Geen geldige bied- en laatprijs voor ${marketId}.`));
  realChecks.push(check("spread", "Spread", Boolean(book) && book.spreadPct <= MAX_SPREAD_PCT, book
    ? `${target}/EUR spread ${round(book.spreadPct, 3)}% (maximum ${MAX_SPREAD_PCT}%).`
    : `Spread voor ${marketId} kan niet worden gecontroleerd.`));
  // Risk order must exist before the depth check uses it; the previous order
  // referenced riskOrder before its declaration and failed on a real preflight.
  const previewEntry = paperPosition?.entry ?? (book?.ask ?? null);
  const previewStop = paperPosition?.stop ?? null;
  const riskOrder = plannedAllocation ?? (Number.isFinite(caps.maxOrderEur) ? caps.maxOrderEur : null);
  const depthMandatory = depthRequired(env);
  const depth = depthBook ? depthCheck({ book: depthBook, side: "buy",
    amountQuote: riskOrder ?? null, maxSlippagePct: maxSlippagePct(env) }) : null;
  if (depth && depth.available) {
    realChecks.push(check("depth", "Orderboekdiepte en slippage", depth.ok,
      depth.ok ? `Verwachte vulling € ${round(depth.averagePrice, 4)} bij inzet € ${round(depth.filledQuote)} · slippage ${round(depth.slippagePct, 3)}% (maximum ${depth.maxSlippagePct}%).`
        : depth.reason === "insufficient_depth" ? `Onvoldoende diepte in het orderboek voor € ${round(depth.requestedQuote)}; slechts € ${round(depth.filledQuote)} gevuld.`
          : `Verwachte slippage ${round(depth.slippagePct, 3)}% ligt boven het maximum van ${depth.maxSlippagePct}%.`));
  } else {
    realChecks.push(check("depth", "Orderboekdiepte en slippage", !depthMandatory,
      depthMandatory ? "Orderboekdiepte niet gelezen; LIVE_DEPTH_REQUIRED staat standaard aan en blokkeert de koop."
        : "Orderboekdiepte niet gelezen; LIVE_DEPTH_REQUIRED=0 maakt dit optioneel.", !depthMandatory));
  }
  realChecks.push(check("clock", "Klok versus Bitvavo", skewMs !== null && skewMs <= 10000, skewMs === null
    ? "Bitvavo-servertijd is niet gelezen." : `Tijdverschil ${Math.round(skewMs)} ms (maximaal 10000 ms).`));

  // Risk preview and dead-man status use the same pure helpers as syncLive.
  const risk = riskPreview({ state, caps, now, eurAvailable: preflight?.ok ? preflight.eurAvailable : null,
    orderEur: riskOrder, entry: previewEntry, stop: previewStop });
  const deadMan = deadManStatus({ ledger: state, live: state?.live || null, planner: plannerSummary(state?.cadence || {}, now), now });
  const riskHard = risk.blockers.filter((item) => ["risk_per_trade_exceeded", "exposure_exceeded", "stop_invalid"].includes(item.code));
  realChecks.push(check("riskPerTrade", "Risico per trade en inzet", riskHard.length === 0,
    riskHard.length ? riskHard.map((item) => item.message).join(" ") :
      risk.orderEur !== null && risk.stopLossEur !== null
        ? `Order € ${round(risk.orderEur)} · geschat verlies bij stop € ${round(risk.stopLossEur)} (${risk.stopLossPctVanSaldo ?? "—"}% van saldo) · grens € ${round(risk.limits.riskPerTradeEur)} · inzet ${risk.inzetPctVanSaldo ?? "—"}% van saldo.`
        : "Nog geen orderbedrag bekend; de risicogrens volgt zodra saldo en papierinzet bekend zijn."));
  realChecks.push(check("deadMan", "Dodemanscontrole", deadMan.ok,
    deadMan.ok ? `Minuutplanner gezien ${Math.round((deadMan.plannerAgeMs || 0) / 1000)} s geleden; grens ${Math.round(deadMan.thresholdMs / 60000)} min.`
      : deadMan.alerts.map((alert) => alert.message).join(" ")));

  const blockers = [...readinessBlockers({ state, env, now })];
  if (preflight) blockers.push(...preflightBlockers(preflight, target));
  blockers.push(...riskHard.map((item) => ({ code: item.code, message: item.message })));
  if (liveIntent) {
    blockers.push(...benchmark.blockers);
    for (const alert of deadMan.alerts) blockers.push({ code: alert.code, message: alert.message });
    if (!depth || !depth.available) blockers.push({ code: "book_unavailable", message: "Orderboekdiepte voor de koop is niet gelezen; LIVE_DEPTH_REQUIRED staat standaard aan." });
  }
  if (marketInfo && referenceOrder !== null && Number.isFinite(minOrderQuote) && referenceOrder < minOrderQuote) {
    blockers.push({ code: "order_below_minimum", message: `${Number.isFinite(caps.maxOrderEur) ? `Eigen maximum € ${round(caps.maxOrderEur, 2)}` : `Vrij saldo € ${round(referenceOrder, 2)}`} ligt onder het Bitvavo-minimum van € ${round(minOrderQuote, 2)}.` });
  }
  if (skewMs !== null && skewMs > 10000) blockers.push({ code: "clock_skew", message: "De klok wijkt meer dan 10 seconden af van Bitvavo." });
  if (!book) blockers.push({ code: "book_unavailable", message: `Geen geldige bied- en laatprijs voor ${marketId}.` });
  else if (book.spreadPct > MAX_SPREAD_PCT) {
    blockers.push({ code: "spread_too_wide", message: `Spread voor ${marketId} is ${round(book.spreadPct, 3)}% en ligt boven het maximum van ${MAX_SPREAD_PCT}%.` });
  }
  if (depth && depth.available && !depth.ok) {
    const code = depthBlocker(depth) || "depth_check_failed";
    blockers.push({ code, message: code === "insufficient_depth"
      ? "Het orderboek heeft onvoldoende diepte voor de geplande order."
      : `Verwachte slippage ${round(depth.slippagePct, 3)}% ligt boven het maximum van ${depth.maxSlippagePct}%.` });
  }
  const uniqueBlockers = [...new Map(blockers.map((item) => [item.code, { code: item.code, message: item.message }])).values()];
  for (const key of ["daily_loss_cap", "weekly_loss_cap", "total_loss_cap", "recovery_pause"]) {
    const blocker = risk.blockers.find((item) => item.code === key);
    if (blocker && !uniqueBlockers.some((item) => item.code === key)) uniqueBlockers.push({ code: blocker.code, message: blocker.message });
  }
  const realExecution = {
    ready: uniqueBlockers.length === 0 && realChecks.every((item) => item.ok),
    enabled: liveMasterEnabled(env), liveMode: tradingMode(state) === "live",
    checks: realChecks, blockers: uniqueBlockers, caps, evidence, benchmark: benchmark.hurdle, riskPreview: risk, deadMan,
    fees: { takerRate: EXECUTION_COST_RATE, makerRate: MAKER_COST_RATE,
      maxOrderFeeEur: referenceOrder !== null ? round(referenceOrder * EXECUTION_COST_RATE, 4) : null },
    preflight: preflight?.ok ? { eurAvailable: round(preflight.eurAvailable, 2), holdings: preflight.holdings, openOrders: preflight.openOrders } : null,
    market: marketInfo ? { market: marketId, minOrderQuote: Number.isFinite(minOrderQuote) ? minOrderQuote : null,
      minOrderBase: Number.isFinite(minOrderBase) ? minOrderBase : null, spreadPct: book ? round(book.spreadPct, 4) : null } : null,
    depth: depth && depth.available ? depth : null,
    clock: serverTime ? { serverMs: serverTime.serverMs, skewMs: serverTime.skewMs } : null
  };
  return { version: 1, readOnly: true, ordersPlaced: 0, checkedAt: now, symbol: target,
    source: "Alleen leesverzoeken; er is geen order verstuurd.", paper, realExecution };
}

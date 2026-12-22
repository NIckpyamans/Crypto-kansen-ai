// Doorlopende live-spiegelmodus (dry-run). Berekent elke scan wat de live
// orderpijplijn zou doen en controleert precisie, saldo, stop en diepte, maar
// verstuurt nooit een order. Alleen leesverzoeken voor accountcontrole.
import { liveCaps, livePreflight, operatorId, preflightBlockers, readinessBlockers, tradingMode } from "./live.js";
import { orderBody } from "./bitvavo-order.js";
import { liveOrderSizing } from "./risk-preview.js";
import { simulateMarketFill } from "./paper-fill-model.js";

export const LIVE_DRY_RUN_VERSION = 1;
export const LIVE_DRY_RUN_MAX_ITEMS = 20;
const MAX_SPREAD_PCT = 0.5;
const MAX_SLIPPAGE_PCT = 1;
const MIN_ORDER_EUR = 1;
const FEE_RATE = 0.0025;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const positive = (value) => isNum(Number(value)) && Number(value) > 0 ? Number(value) : null;
const round = (value, digits = 6) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const clean = (value, limit = 160) => String(value ?? "").trim().slice(0, limit);
const credentialsPresent = (env) => Boolean(env?.BITVAVO_API_KEY?.trim() && env?.BITVAVO_API_SECRET?.trim());

function quoteOf(market, symbol) {
  const quotes = market?.quotes;
  const direct = quotes instanceof Map ? quotes.get(symbol) : quotes?.[symbol];
  return direct && typeof direct === "object" ? direct : market?.tracked?.[symbol]?.quote || null;
}

function addCheck(checks, key, label, status, detail) {
  checks.push({ key, label, status, detail: clean(detail, 180) });
}

function tryBody(intent) {
  try { return { ok: true, body: orderBody(intent) }; }
  catch (error) { return { ok: false, error: clean(error?.message || "order_onbekend", 120) }; }
}

function emptyResult({ state, now, mode, action, status, symbol = null, orderPreview = null, checks = [], blockers = [], warnings = [],
  account = { checked: false, eurAvailable: null, openOrders: null, holdings: null }, note = null }) {
  return { version: LIVE_DRY_RUN_VERSION, at: now, mode, action, status, symbol, orderPreview,
    checks, blockers, warnings, account, readOnly: true, orderPlaced: false,
    note: note || "Dry-run: controleert wat de live pijplijn zou doen. Er is geen order verstuurd." };
}

async function runLiveDryRunInner({ state = null, market = null, orderBook = null, env = process.env,
  fetcher = fetch, now = Date.now() } = {}) {
  const liveBook = state?.live && typeof state.live === "object" ? state.live : {};
  const paperPosition = state?.position || null;
  const paperPending = state?.pending || null;
  const tracked = liveBook.position || null;
  const pendingOrder = liveBook.pendingOrder || null;
  const pendingLimit = liveBook.pendingLimit || null;
  const mode = tradingMode(state);
  const caps = liveCaps(env, liveBook.limitOverride);
  let preflight = null;
  let account = { checked: false, eurAvailable: null, openOrders: null, holdings: null };
  try {
    const shouldCheck = credentialsPresent(env) && (mode === "live" || paperPosition || paperPending || env?.LIVE_DRY_RUN === "1");
    if (shouldCheck) {
      preflight = await livePreflight({ env, fetcher, now });
      if (preflight?.ok) {
        account = { checked: true, eurAvailable: preflight.eurAvailable ?? null, openOrders: preflight.openOrders ?? null,
          holdings: Array.isArray(preflight.holdings) ? preflight.holdings.slice(0, 8) : [] };
      } else {
        account = { checked: true, eurAvailable: null, openOrders: null, holdings: null };
      }
    }
  } catch (error) {
    preflight = { ok: false, error: clean(error?.message || "preflight_failed", 120) };
    account = { checked: true, eurAvailable: null, openOrders: null, holdings: null };
  }
  try {
    if (pendingOrder || pendingLimit) {
      const checks = [], blockers = [], warnings = [];
      const record = pendingOrder || pendingLimit;
      const uncertain = Boolean(pendingOrder && (pendingOrder.uncertain === true || !pendingOrder.orderId));
      addCheck(checks, "pending_order", "Openstaande order", uncertain ? "fail" : "ok",
        uncertain ? "Orderuitkomst is onzeker; herstel deze eerst." : `Order ${record.orderId || "zonder id"} wacht op afwikkeling.`);
      if (uncertain) blockers.push({ code: "order_outcome_uncertain", message: "Openstaande order heeft geen bevestigd order-id." });
      return emptyResult({ state, now, mode, action: "would_recover", status: uncertain ? "blocked" : "waiting",
        symbol: record.symbol || null, checks, blockers, warnings, account,
        note: "Dry-run wacht op herstel van een openstaande of onzekere order; er wordt niets extra verstuurd." });
    }

    if (paperPosition && tracked && paperPosition.symbol === tracked.symbol) {
      const checks = [], blockers = [], warnings = [];
      const stop = liveBook.stopOrder || null;
      addCheck(checks, "protective_stop", "Beschermende stop", stop ? "ok" : "fail",
        stop ? `Stop ${stop.orderId || "bekend"} op ${stop.triggerPrice ?? "?"}.` : "Geen beschermende stoporder bekend.");
      if (!stop) blockers.push({ code: "protective_stop_missing", message: "Open live-positie heeft geen geregistreerde beschermende stop." });
      if (preflight) {
        addCheck(checks, "account", "Bitvavo-rekening", preflight.ok ? "ok" : "fail",
          preflight.ok ? `EUR-saldo €${Number(preflight.eurAvailable || 0).toFixed(2)} · ${preflight.openOrders || 0} open orders.` : (preflight.error || "Rekening niet leesbaar."));
        if (!preflight.ok) blockers.push({ code: "bitvavo_unreachable", message: "Bitvavo-rekening kon niet worden gelezen." });
      } else {
        addCheck(checks, "account", "Bitvavo-rekening", "skipped", "Geen credentials of geen live modus; accountcontrole overgeslagen.");
      }
      return emptyResult({ state, now, mode, action: "would_hold", status: blockers.length ? "blocked" : "ready",
        symbol: tracked.symbol || null, checks, blockers, warnings, account,
        note: "Dry-run: de positie wordt gevolgd en de beschermende stop wordt gecontroleerd; er wordt niets verstuurd." });
    }

    if (!paperPosition && tracked) {
      const checks = [], blockers = [], warnings = [];
      const units = Math.floor(Number(tracked.units) * 0.999 * 1e8) / 1e8;
      const marketId = tracked.market || `${tracked.symbol || ""}-EUR`;
      const body = tryBody({ type: "sell", market: marketId, amount: units, operatorId: operatorId("exit", now, tracked.symbol) });
      addCheck(checks, "sell_amount", "Verkoopaantal", units > 0 ? "ok" : "fail",
        units > 0 ? `${units} ${tracked.symbol || ""} wordt verkocht.` : "Verkoopaantal is niet positief.");
      addCheck(checks, "sell_precision", "Prijs- en aantalprecisie", body.ok ? "ok" : "fail",
        body.ok ? `Verkooporder: ${body.body.amount} ${tracked.symbol || ""}.` : body.error);
      if (!(units > 0)) blockers.push({ code: "sell_amount_unavailable", message: "Verkoopaantal is niet beschikbaar." });
      if (!body.ok) blockers.push({ code: "sell_precision_invalid", message: body.error });
      addCheck(checks, "exit_never_blocked", "Verkoop niet geblokkeerd", "ok",
        "Een verkoop is nooit afhankelijk van planner, data of nieuwe-instapblokkades.");
      if (preflight) {
        addCheck(checks, "account", "Bitvavo-rekening", preflight.ok ? "ok" : "fail",
          preflight.ok ? `EUR-saldo €${Number(preflight.eurAvailable || 0).toFixed(2)} · ${preflight.openOrders || 0} open orders.` : (preflight.error || "Rekening niet leesbaar."));
        if (preflight.ok && preflight.openOrders > 0) warnings.push("Er staan nog open orders op Bitvavo; de stop van deze positie wordt eerst afgewikkeld.");
      } else {
        addCheck(checks, "account", "Bitvavo-rekening", "skipped", "Geen credentials of geen live modus; accountcontrole overgeslagen.");
      }
      return emptyResult({ state, now, mode, action: "would_sell", status: blockers.length ? "blocked" : "ready",
        symbol: tracked.symbol || null, checks, blockers, warnings, account,
        orderPreview: { side: "sell", type: "market", market: marketId, symbol: tracked.symbol || null,
          amount: units > 0 ? units : null, amountText: body.ok ? body.body.amount : null,
          summary: units > 0 ? `Verkoop ${units} ${tracked.symbol || ""} tegen markt om de gesloten paperpositie te volgen.` : "Verkooporder niet opstelbaar." },
        note: "Dry-run: de paperpositie is gesloten; de live positie zou worden verkocht. Er is geen order verstuurd." });
    }

    if (paperPosition && !tracked) {
      const checks = [], blockers = [], warnings = [];
      const symbol = paperPosition.symbol || null;
      const marketId = paperPosition.market || `${symbol || ""}-EUR`;
      const entry = Number(paperPosition.entry), stop = Number(paperPosition.stop);
      const blockersFromReadiness = readinessBlockers({ state, env, now });
      for (const blocker of blockersFromReadiness) blockers.push({ code: blocker.code, message: blocker.message });
      addCheck(checks, "readiness", "Live-gereedheid", blockersFromReadiness.length ? "fail" : "ok",
        blockersFromReadiness.length ? blockersFromReadiness.map((row) => row.code).slice(0, 4).join(", ") : "Alle live-gereedheidscontroles geslaagd.");
      if (preflight) {
        const accountIssues = preflightBlockers(preflight, symbol);
        for (const issue of accountIssues) blockers.push({ code: issue.code, message: issue.message });
        addCheck(checks, "account", "Bitvavo-rekening", preflight.ok && !accountIssues.length ? "ok" : "fail",
          preflight.ok ? (accountIssues.length ? accountIssues.map((row) => row.message).join(" ") : `EUR-saldo €${Number(preflight.eurAvailable || 0).toFixed(2)} · ${preflight.openOrders || 0} open orders.`) : (preflight.error || "Rekening niet leesbaar."));
      } else {
        addCheck(checks, "account", "Bitvavo-rekening", "skipped", "Geen credentials of geen live modus; saldo en open orders niet gelezen.");
      }
      let orderEur = 0;
      if (preflight?.ok) {
        const sizing = liveOrderSizing({ allocation: paperPosition.allocation, cash: state?.cash, eurAvailable: preflight.eurAvailable, caps });
        orderEur = sizing.amountEur;
      } else {
        orderEur = Math.floor(Math.min(Number(paperPosition.allocation) || 0, Number(state?.cash) || Number(paperPosition.allocation) || 0) * 100) / 100;
      }
      const stopValid = entry > 0 && stop > 0 && stop < entry;
      addCheck(checks, "stop_valid", "Stop onder instap", stopValid ? "ok" : "fail",
        stopValid ? `Stop ${stop} ligt onder instap ${entry}.` : "Stop ontbreekt of ligt niet onder de instap.");
      if (!stopValid) blockers.push({ code: "stop_missing", message: "De paperpositie heeft geen geldige stop onder de instap." });
      addCheck(checks, "minimum_order", "Minimale ordergrootte", orderEur >= MIN_ORDER_EUR ? "ok" : "fail",
        orderEur >= MIN_ORDER_EUR ? `Order €${orderEur.toFixed(2)} voldoet aan de minimale €${MIN_ORDER_EUR.toFixed(2)}.` : `Order €${orderEur.toFixed(2)} is kleiner dan €${MIN_ORDER_EUR.toFixed(2)}.`);
      if (!(orderEur >= MIN_ORDER_EUR)) blockers.push({ code: "allocation_too_small", message: "Orderbedrag is te klein voor een echte order." });
      const buyIntent = { type: "buy", market: marketId, amountQuote: orderEur > 0 ? orderEur : 0.01, operatorId: operatorId("buy", paperPosition.publishedAt, symbol) };
      const buyBody = tryBody(buyIntent);
      addCheck(checks, "buy_precision", "Prijs- en bedragprecisie", orderEur > 0 && buyBody.ok ? "ok" : "fail",
        buyBody.ok ? `Kooporder: €${buyBody.body.amountQuote}.` : buyBody.error);
      if (!buyBody.ok && orderEur > 0) blockers.push({ code: "buy_precision_invalid", message: buyBody.error });
      const units = entry > 0 && paperPosition.allocation > 0 && Number(paperPosition.units) > 0
        ? Math.floor(Number(paperPosition.units) * (orderEur / Number(paperPosition.allocation)) * 1e8) / 1e8
        : entry > 0 ? Math.floor((orderEur / entry) * 1e8) / 1e8 : 0;
      const stopIntent = stopValid ? { type: "stopLoss", market: marketId, amount: units > 0 ? units : 0.00000001, triggerPrice: stop,
        operatorId: operatorId("stop", paperPosition.openedAt || paperPosition.publishedAt, symbol) } : null;
      const stopBody = stopIntent ? tryBody(stopIntent) : { ok: false, error: "stop_onbekend" };
      addCheck(checks, "stop_precision", "Stoporder opstelbaar", stopBody.ok ? "ok" : "fail",
        stopBody.ok ? `Stoporder: ${stopBody.body.amount} ${symbol || ""} bij trigger ${stopBody.body.triggerAmount}.` : stopBody.error);
      if (stopIntent && !stopBody.ok) blockers.push({ code: "stop_precision_invalid", message: stopBody.error });
      const quote = quoteOf(market, symbol);
      const bid = Number(quote?.bid), ask = Number(quote?.ask);
      const spreadPct = bid > 0 && ask >= bid ? ((ask - bid) / ((ask + bid) / 2)) * 100 : null;
      addCheck(checks, "spread", "Spread", spreadPct === null ? "skipped" : spreadPct <= MAX_SPREAD_PCT ? "ok" : "fail",
        spreadPct === null ? "Geen verse quote beschikbaar." : `Spread ${spreadPct.toFixed(3)}% (grens ${MAX_SPREAD_PCT}%).`);
      if (spreadPct !== null && spreadPct > MAX_SPREAD_PCT) blockers.push({ code: "spread_too_wide", message: "Spread is te wijd voor een nieuwe instap." });
      let fill = null;
      if (orderBook) {
        fill = simulateMarketFill({ side: "buy", amountQuote: Math.max(orderEur, 0.01), book: orderBook, feeRate: FEE_RATE,
          referencePrice: ask > 0 ? ask : quote?.mid });
        const depthOk = fill.available && fill.filled && !fill.partial && !(isNum(fill.slippagePct) && fill.slippagePct > MAX_SLIPPAGE_PCT);
        addCheck(checks, "depth", "Orderboekdiepte en slippage", depthOk ? "ok" : "fail",
          !fill.available ? (fill.reason || "Orderboek niet beschikbaar.") : !fill.filled ? "Geen liquiditeit in het boek." : fill.partial ? "Orderboek heeft onvoldoende diepte voor de volledige order." : `Slippage ${(fill.slippagePct ?? 0).toFixed(3)}% (grens ${MAX_SLIPPAGE_PCT}%).`);
        if (!depthOk) blockers.push({ code: fill.partial ? "depth_insufficient" : "depth_slippage_too_high", message: fill.partial ? "Orderboekdiepte onvoldoende." : "Slippage boven de grens." });
      } else {
        addCheck(checks, "depth", "Orderboekdiepte en slippage", "skipped", "Geen orderboek meegegeven aan de dry-run.");
      }
      const reserveOk = preflight?.ok ? orderEur + orderEur * FEE_RATE <= Number(preflight.eurAvailable) + 1e-9 : null;
      addCheck(checks, "fee_reserve", "Kostenmarge en saldo", reserveOk === null ? "skipped" : reserveOk ? "ok" : "fail",
        reserveOk === null ? "Saldo niet gelezen; kostenmarge niet gecontroleerd." : reserveOk ? "Order plus kosten past binnen het vrije EUR-saldo." : "Order plus kosten past niet binnen het vrije EUR-saldo.");
      if (reserveOk === false) blockers.push({ code: "fee_reserve_insufficient", message: "Vrij EUR-saldo is te laag voor order plus kosten." });
      const feeEur = round(orderEur * FEE_RATE, 4);
      const orderPreview = { side: "buy", type: "market", market: marketId, symbol,
        amountQuote: orderEur > 0 ? orderEur : null, amountText: buyBody.ok && orderEur > 0 ? buyBody.body.amountQuote : null,
        entry: entry > 0 ? entry : null, stop: stopValid ? stop : null, target: Number(paperPosition.target) || null,
        stopAmount: units > 0 ? units : null, stopBodyText: stopBody.ok ? stopBody.body : null,
        feeEur, expectedFill: fill && fill.available ? { filledQuote: fill.filledQuote, averagePrice: fill.averagePrice,
          slippagePct: fill.slippagePct, partial: fill.partial, levelsConsumed: fill.levelsConsumed } : null,
        summary: `Zou ${symbol || "de markt"}/EUR kopen voor €${orderEur.toFixed(2)} tegen markt` +
          (stopValid ? ` en daarna een stop plaatsen op ${stop}.` : " zonder geldige stop.") };
      return emptyResult({ state, now, mode, action: "would_buy", status: blockers.length ? "blocked" : "ready",
        symbol, orderPreview, checks, blockers, warnings, account,
        note: "Dry-run: de volledige nieuw-instap is doorgerekend zonder order. Blokkades komen uit dezelfde regels als de livehandel." });
    }

    if (paperPending && !paperPosition && !tracked) {
      const checks = [], blockers = [], warnings = [];
      const symbol = paperPending.symbol || null;
      const expiresAt = Number(paperPending.expiresAt);
      const validStop = Number(paperPending.stop) > 0 && Number(paperPending.stop) < Number(paperPending.entry);
      const expired = Number.isFinite(expiresAt) && expiresAt <= now;
      addCheck(checks, "pending_zone", "Koopzone", validStop && !expired ? "ok" : "fail",
        validStop && !expired ? `Koopzone ${paperPending.entryLow ?? "?"}–${paperPending.entry ?? "?"} wacht op raken.` : expired ? "Koopzone is verlopen." : "Koopzone heeft ongeldige niveaus.");
      if (!validStop) blockers.push({ code: "pending_zone_invalid", message: "Koopzone heeft ongeldige niveaus." });
      if (expired) blockers.push({ code: "pending_zone_expired", message: "Koopzone is verlopen." });
      addCheck(checks, "account", "Bitvavo-rekening", "skipped", "Nog geen koopmoment; accountcontrole niet nodig.");
      return emptyResult({ state, now, mode, action: "would_wait", status: blockers.length ? "blocked" : "waiting", symbol, checks, blockers, warnings, account,
        note: "Dry-run: de paperbot wacht op een koers in de koopzone; er is nog geen order." });
    }

    return emptyResult({ state, now, mode, action: "no_action", status: "idle", checks: [
      { key: "plan", label: "Orderplan", status: "ok", detail: "Geen open positie of koopzone; er valt niets te spiegelen." }
    ], account, note: "Dry-run: geen open positie of koopzone; er is niets te doen." });
  } catch (error) {
    const message = clean(error?.message || "dry_run_failed", 120);
    return emptyResult({ state, now, mode, action: "error", status: "error",
      checks: [{ key: "dry_run", label: "Dry-run", status: "fail", detail: message }],
      blockers: [{ code: "dry_run_error", message }], account,
      note: "Dry-run kon niet worden afgerond; er is niets verstuurd." });
  }
}

export async function runLiveDryRun(args = {}) {
  try { return await runLiveDryRunInner(args); }
  catch (error) {
    const now = isNum(args?.now) ? args.now : Date.now();
    const message = clean(error?.message || "dry_run_failed", 120);
    return emptyResult({ state: args?.state || null, now, mode: tradingMode(args?.state), action: "error", status: "error",
      checks: [{ key: "dry_run", label: "Dry-run", status: "fail", detail: message }],
      blockers: [{ code: "dry_run_error", message }], note: "Dry-run kon niet worden afgerond; er is niets verstuurd." });
  }
}

export async function updateLiveDryRun(previous, { state = null, market = null, orderBook = null, env = process.env,
  fetcher = fetch, now = Date.now() } = {}) {
  const base = previous && typeof previous === "object" ? previous : {};
  const items = Array.isArray(base.items) ? base.items.slice(-(LIVE_DRY_RUN_MAX_ITEMS - 1)) : [];
  const stats = { runs: Number(base.stats?.runs) || 0, buyPlans: Number(base.stats?.buyPlans) || 0,
    sellPlans: Number(base.stats?.sellPlans) || 0, blocked: Number(base.stats?.blocked) || 0,
    ready: Number(base.stats?.ready) || 0, idle: Number(base.stats?.idle) || 0, errors: Number(base.stats?.errors) || 0 };
  let result;
  try {
    result = await runLiveDryRun({ state, market, orderBook, env, fetcher, now });
  } catch (error) {
    const message = clean(error?.message || "dry_run_failed", 120);
    result = emptyResult({ state, now, mode: tradingMode(state), action: "error", status: "error",
      checks: [{ key: "dry_run", label: "Dry-run", status: "fail", detail: message }],
      blockers: [{ code: "dry_run_error", message }], note: "Dry-run kon niet worden afgerond; er is niets verstuurd." });
  }
  stats.runs += 1;
  if (result.action === "would_buy") stats.buyPlans += 1;
  if (result.action === "would_sell") stats.sellPlans += 1;
  if (result.status === "blocked") stats.blocked += 1;
  else if (result.status === "ready") stats.ready += 1;
  else if (result.status === "idle" || result.status === "waiting") stats.idle += 1;
  if (result.status === "error") stats.errors += 1;
  items.push({ at: result.at, action: result.action, status: result.status, symbol: result.symbol,
    blockers: (result.blockers || []).map((row) => row.code).filter(Boolean),
    summary: result.orderPreview?.summary || result.note });
  const next = { version: LIVE_DRY_RUN_VERSION, updatedAt: now, last: result,
    items: items.slice(-LIVE_DRY_RUN_MAX_ITEMS), stats };
  return { state: next, result };
}

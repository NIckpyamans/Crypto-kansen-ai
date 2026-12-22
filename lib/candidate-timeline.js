// Kandidaattijdlijn: volgt per munt de echte stappen van advies tot resultaat.
// Alleen-lezen en puur: verzamelt bestaande sporen, verzint geen gebeurtenissen
// en plaatst nooit een order of wijzigt geen enkele botregel.
export const CANDIDATE_TIMELINE_VERSION = 1;
const MAX_EVENTS_PER_SYMBOL = 12;
const MAX_SCAN = 500;
const COIN_MOVE_PCT = 1.5;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const positive = (value) => isNum(Number(value)) && Number(value) > 0 ? Number(value) : null;
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const upper = (value) => String(value ?? "").trim().toUpperCase().slice(0, 15);
const clean = (value, limit = 180) => {
  const text = String(value ?? "").trim().replace(/\s+/g, " ");
  return text ? text.slice(0, limit) : "";
};
const parseTime = (value) => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) { const parsed = Date.parse(value); return Number.isFinite(parsed) ? parsed : null; }
  return null;
};
const priceText = (value) => {
  const number = positive(value);
  if (number === null) return "—";
  return `€${new Intl.NumberFormat("nl-NL", { maximumFractionDigits: number >= 1000 ? 2 : number >= 1 ? 4 : 8 }).format(number)}`;
};
const eurText = (value) => isNum(value)
  ? new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)
  : "—";
const pctText = (value) => isNum(value) ? `${value > 0 ? "+" : ""}${round(value, 2).toFixed(2).replace(".", ",")}%` : "—";
const toneForAdvice = (advice) => advice === "GEBLOKKEERD" ? "negative"
  : ["KOOP", "KOOPKANDIDAAT", "VERKOOP"].includes(advice) ? "warning" : "";

const ADVICE_RANK = { VERKOOP: 6, KOOP: 5, GEBLOKKEERD: 4, KOOPKANDIDAAT: 3, AANHOUDEN: 2, VOLGEN: 1, WACHT: 0 };
const BULLISH = new Set(["KOOP", "KOOPKANDIDAAT"]);
const OBSERVATION = new Set(["VOLGEN", "WACHT"]);
const ORDER_LABELS = {
  intent: "intentie vastgelegd", sent: "naar beurs verstuurd", filled: "gevuld", partial: "deels gevuld",
  open: "open op beurs", rejected: "afgewezen", canceled: "geannuleerd", expired: "verlopen",
  uncertain: "onzekere uitkomst", quarantined: "in quarantaine", unknown: "onbekend"
};
const ORDER_TONES = { rejected: "negative", uncertain: "negative", quarantined: "negative", canceled: "warning", expired: "warning", filled: "positive", partial: "warning" };
const CLOSE_REASONS = { stop: "stop geraakt", target: "doel geraakt", timeout: "tijdslimiet 72 uur", "trend-break": "trendbreuk" };
const PAPER_EVENT_TYPES = new Set(["published", "opened", "closed", "expired", "invalidated", "cancelled"]);

function pickAdviceRow(rows, symbol, hasPosition) {
  const list = rows.filter((row) => upper(row?.symbol) === symbol);
  if (!list.length) return null;
  if (hasPosition) {
    const sell = list.find((row) => row.side === "sell");
    if (sell) return sell;
  }
  return [...list].sort((a, b) => (ADVICE_RANK[upper(b.advice)] ?? 0) - (ADVICE_RANK[upper(a.advice)] ?? 0))[0];
}

function orderEventList(order) {
  const list = Array.isArray(order?.events) ? order.events : Array.isArray(order?.timeline) ? order.timeline : [];
  if (list.length) return list;
  const at = parseTime(order?.at) ?? parseTime(order?.createdAt);
  if (at === null) return [];
  return [{ at, status: order?.status, detail: order?.quarantineReason || order?.reason || null }];
}

function coinRows(coinTime) {
  const source = coinTime && typeof coinTime === "object" ? coinTime : {};
  if (Array.isArray(source.items)) return source.items;
  if (Array.isArray(source.symbols)) return source.symbols;
  if (source.symbols && typeof source.symbols === "object") {
    return Object.entries(source.symbols).map(([symbol, row]) => ({ symbol, ...(row && typeof row === "object" ? row : {}) }));
  }
  if (Array.isArray(source.coins)) return source.coins;
  return [];
}

function coinChanges(row) {
  const change = row?.changePct && typeof row.changePct === "object" ? row.changePct
    : row?.changes && typeof row.changes === "object" ? row.changes : {};
  const pick = (...values) => values.find((value) => isNum(Number(value)) && value !== null && value !== "") !== undefined
    ? Number(values.find((value) => isNum(Number(value)) && value !== null && value !== "")) : null;
  const values = {
    "15m": pick(change.m15, change["15m"], change.min15, row?.change15mPct),
    "30m": pick(change.m30, change["30m"], change.min30, row?.change30mPct),
    "1u": pick(change.h1, change["1h"], change.hour1, row?.change1hPct, row?.change1HourPct),
    "2u": pick(change.h2, change["2h"], change.hour2, row?.change2hPct),
    "4u": pick(change.h4, change["4h"], change.hour4, row?.change4hPct),
    "24u": pick(change.h24, change["24h"], change.day24, row?.change24hPct, row?.change24h)
  };
  return values;
}

function timelineForSymbol(symbol, data) {
  const events = [];
  const add = (event) => {
    if (!event || !isNum(event.at)) return;
    const at = event.at;
    events.push({ at, type: event.type || "gebeurtenis", label: clean(event.label, 90),
      detail: clean(event.detail, 180), tone: event.tone || "" });
  };
  const adviceRow = data.adviceRow;
  if (adviceRow) {
    const advice = upper(adviceRow.advice) || "WACHT";
    const at = parseTime(adviceRow.at) ?? parseTime(data.adviceAt);
    if (at !== null) add({ at, type: "advies", label: `Advies: ${advice}`, tone: toneForAdvice(advice),
      detail: adviceRow.reason || adviceRow.summary || adviceRow.needs || "" });
  }
  for (const passport of data.passports) {
    const at = parseTime(passport.at);
    if (at === null) continue;
    const changed = Array.isArray(passport.changes) && passport.changes.length > 0;
    add({ at, type: "paspoort", label: changed ? "Adviespaspoort gewijzigd" : "Adviespaspoort vastgelegd",
      detail: passport.summary || `${passport.advice || "advies"}${isNum(passport.score) ? ` · score ${passport.score}` : ""}` });
  }
  for (const row of data.paperEvents) {
    const at = parseTime(row.at);
    if (at === null) continue;
    const ev = row.event;
    if (row.type === "published") {
      const s = ev.signal || ev;
      add({ at, type: "paper", label: "Paper: signaal gepubliceerd",
        detail: `Koopzone ${priceText(s.entryLow ?? s.entry)}–${priceText(s.entry)}, stop ${priceText(s.stop)}, doel ${priceText(s.target)}, inleg ${eurText(positive(s.allocation))}.` });
    } else if (row.type === "opened") {
      add({ at, type: "paper", label: "Paper: positie geopend", tone: "positive",
        detail: `Gevuld op ${priceText(ev.price)}${positive(ev.units) ? ` voor ${round(ev.units, 6)} ${symbol}` : ""}.` });
    } else if (row.type === "closed") {
      const net = isNum(ev.net) ? ev.net : null;
      add({ at, type: "paper", label: "Paper: positie gesloten", tone: net > 0 ? "positive" : net < 0 ? "negative" : "",
        detail: `${CLOSE_REASONS[ev.reason] || ev.reason || "uitstapregel"} op ${priceText(ev.price)} · netto ${eurText(net)}.` });
    } else if (row.type === "expired") {
      add({ at, type: "paper", label: "Paper: koopzone verlopen", tone: "warning", detail: "Niet gevuld binnen de geldigheidsduur." });
    } else if (row.type === "invalidated") {
      add({ at, type: "paper", label: "Paper: signaal ongeldig", tone: "negative", detail: "Koers of trend maakte de setup ongeldig voordat de koopzone werd geraakt." });
    } else if (row.type === "cancelled") {
      add({ at, type: "paper", label: "Paper: signaal geannuleerd", tone: "warning", detail: ev.reason === "trial-ended" ? "Proefperiode beëindigd." : clean(ev.reason, 120) });
    }
  }
  for (const item of data.orderEvents) {
    const status = String(item.event.status || item.order.status || "unknown");
    add({ at: parseTime(item.event.at), type: "order", tone: ORDER_TONES[status] || "",
      label: `Order: ${ORDER_LABELS[status] || status}`,
      detail: item.event.detail || item.event.reason || item.order.quarantineReason || `${item.order.side || "order"} ${item.order.type || ""}`.trim() });
  }
  for (const item of data.validationEvents) add(item);
  for (const item of data.coinEvents) add(item);
  events.sort((a, b) => a.at - b.at);
  const seen = new Set();
  const unique = events.filter((event) => {
    const key = `${event.at}|${event.type}|${event.label}|${event.tone}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const trimmed = unique.slice(-MAX_EVENTS_PER_SYMBOL);
  return trimmed;
}

function lastOf(events, types) {
  return [...events].filter((event) => types.includes(event.type)).sort((a, b) => a.at - b.at).at(-1) || null;
}

export function buildCandidateTimeline(input = {}) {
  const { ledger = null, advice: adviceInput = null, advicePassports = null, orderJournal = null, priceTriggers = null, paperValidation = null, coinTime = null, now = Date.now(), limit = 8 } = input && typeof input === "object" ? input : {};
  const at = isNum(now) ? now : Date.now();
  const max = Math.min(24, Math.max(1, Math.floor(Number(limit) || 8)));
  const rows = [...(Array.isArray(adviceInput?.sellAdvices) ? adviceInput.sellAdvices : []), ...(Array.isArray(adviceInput?.buyAdvices) ? adviceInput.buyAdvices : [])]
    .filter((row) => row && upper(row.symbol));
  const symbols = new Set();
  for (const row of rows) symbols.add(upper(row.symbol));
  const passportItems = Array.isArray(advicePassports?.items) ? advicePassports.items.slice(-200) : [];
  const ledgerEvents = Array.isArray(ledger?.events) ? ledger.events.slice(-MAX_SCAN) : [];
  const orders = Array.isArray(orderJournal?.orders) ? orderJournal.orders.slice(-100)
    : Array.isArray(orderJournal?.items) ? orderJournal.items.slice(-100) : [];
  const triggerItems = Array.isArray(priceTriggers?.items) ? priceTriggers.items : [];
  const validationItems = Array.isArray(paperValidation?.items) ? paperValidation.items
    : Array.isArray(paperValidation?.checks) ? paperValidation.checks
      : Array.isArray(paperValidation?.trades) ? paperValidation.trades : [];

  const paperBySymbol = new Map();
  const pushPaper = (symbol, type, event) => {
    if (!symbol || !event || parseTime(event.at) === null) return;
    if (!paperBySymbol.has(symbol)) paperBySymbol.set(symbol, []);
    paperBySymbol.get(symbol).push({ type, event, at: parseTime(event.at) });
    symbols.add(symbol);
  };
  const seenLedger = new Set();
  for (const ev of ledgerEvents) {
    if (!ev || !PAPER_EVENT_TYPES.has(ev.type)) continue;
    const symbol = upper(ev.symbol || ev.signal?.symbol);
    if (!symbol) continue;
    const eventAt = parseTime(ev.at);
    pushPaper(symbol, ev.type, { ...ev, at: eventAt });
    if (eventAt !== null) seenLedger.add(`${symbol}|${ev.type}|${eventAt}`);
  }
  if (ledger?.pending) {
    const symbol = upper(ledger.pending.symbol);
    if (symbol) {
      pushPaper(symbol, "published", { ...ledger.pending, type: "published", signal: ledger.pending, at: parseTime(ledger.pending.publishedAt) });
      symbols.add(symbol);
    }
  }
  if (ledger?.position) {
    const symbol = upper(ledger.position.symbol);
    if (symbol) {
      pushPaper(symbol, "opened", { symbol, price: ledger.position.entry, units: ledger.position.units, at: parseTime(ledger.position.openedAt) });
      symbols.add(symbol);
    }
  }
  for (const [symbol, list] of paperBySymbol) {
    paperBySymbol.set(symbol, list.filter((row) => row.event && isNum(row.event.at)));
  }
  const closedSymbols = new Set(ledgerEvents.filter((ev) => ev?.type === "closed").map((ev) => upper(ev.symbol)).filter(Boolean));

  const passportsBySymbol = new Map();
  for (const item of passportItems) {
    const symbol = upper(item?.symbol);
    if (!symbol) continue;
    if (!passportsBySymbol.has(symbol)) passportsBySymbol.set(symbol, []);
    passportsBySymbol.get(symbol).push(item);
    symbols.add(symbol);
  }

  const ordersBySymbol = new Map();
  const orderEventsBySymbol = new Map();
  for (const order of orders) {
    const symbol = upper(order?.symbol);
    if (!symbol) continue;
    symbols.add(symbol);
    if (!ordersBySymbol.has(symbol)) ordersBySymbol.set(symbol, []);
    ordersBySymbol.get(symbol).push(order);
    const list = orderEventList(order);
    if (!orderEventsBySymbol.has(symbol)) orderEventsBySymbol.set(symbol, []);
    for (const event of list) {
      if (parseTime(event?.at) !== null) orderEventsBySymbol.get(symbol).push({ order, event });
    }
  }

  const triggersBySymbol = new Map();
  for (const item of triggerItems) {
    const symbol = upper(item?.symbol);
    if (!symbol) continue;
    if (!triggersBySymbol.has(symbol)) triggersBySymbol.set(symbol, []);
    triggersBySymbol.get(symbol).push(item);
    symbols.add(symbol);
  }

  const validationBySymbol = new Map();
  const validationEventsBySymbol = new Map();
  for (const row of validationItems) {
    const symbol = upper(row?.symbol);
    if (!symbol) continue;
    symbols.add(symbol);
    const status = clean(row.status || row.outcome || row.result || "", 30).toLowerCase();
    const eventAt = parseTime(row.closedAt) ?? parseTime(row.at) ?? parseTime(row.publishedAt) ?? parseTime(row.openedAt);
    const previous = validationBySymbol.get(symbol);
    if (!previous || (eventAt ?? 0) >= (parseTime(previous.at) ?? 0)) validationBySymbol.set(symbol, { ...row, at: eventAt });
    if (!validationEventsBySymbol.has(symbol)) validationEventsBySymbol.set(symbol, []);
    const skipped = /skip|overgeslagen|block|geblokkeerd|invalid|afgewezen|rejected/.test(status);
    const closed = /closed|afgesloten|gecontroleerd|done|complete/.test(status);
    if (skipped && eventAt !== null) {
      validationEventsBySymbol.get(symbol).push({ at: eventAt, type: "controle", label: "Proefhandel: overgeslagen", tone: "warning",
        detail: clean(row.reason || row.detail || row.lesson, 180) || "Niet uitgevoerd volgens de vaste regels." });
    } else if (closed && !closedSymbols.has(symbol) && eventAt !== null) {
      const net = Number(row.netEur ?? row.net ?? row.pnlEur ?? row.resultEur);
      const correct = row.correct === false || row.right === false ? false : row.correct === true || row.right === true ? true : null;
      validationEventsBySymbol.get(symbol).push({ at: eventAt, type: "controle",
        label: correct === false ? "Proefhandel: afwijking gevonden" : "Proefhandel gecontroleerd",
        tone: correct === false ? "negative" : isNum(net) ? net > 0 ? "positive" : net < 0 ? "negative" : "" : "",
        detail: clean(row.lesson || row.detail, 180) || (isNum(net) ? `Resultaat ${eurText(net)}.` : "Controle afgerond.") });
    }
  }

  const coinBySymbol = new Map();
  const coinEventsBySymbol = new Map();
  for (const row of coinRows(coinTime)) {
    const symbol = upper(row?.symbol);
    if (!symbol) continue;
    const values = coinChanges(row);
    const eventAt = parseTime(row.lastAt) ?? parseTime(row.at) ?? parseTime(coinTime?.updatedAt) ?? parseTime(coinTime?.at);
    const coin = { ...row, symbol, at: eventAt, changes: values };
    const previous = coinBySymbol.get(symbol);
    if (!previous || (eventAt ?? 0) >= (previous.at ?? 0)) coinBySymbol.set(symbol, coin);
    const numeric = Object.entries(values).filter(([, value]) => isNum(value));
    const strongest = numeric.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0];
    if (!strongest || Math.abs(strongest[1]) < COIN_MOVE_PCT || eventAt === null) continue;
    symbols.add(symbol);
    const detail = numeric.map(([label, value]) => `${label} ${pctText(value)}`).join(" · ");
    if (!coinEventsBySymbol.has(symbol)) coinEventsBySymbol.set(symbol, []);
    coinEventsBySymbol.get(symbol).push({ at: eventAt, type: "beweging", label: `Marktbeweging ${pctText(strongest[1])}`,
      tone: strongest[1] > 0 ? "positive" : "negative", detail });
  }

  const hasPosition = (symbol) => upper(ledger?.position?.symbol) === symbol;
  const items = [];
  for (const symbol of symbols) {
    const adviceRow = pickAdviceRow(rows, symbol, hasPosition(symbol));
    const paperEvents = paperBySymbol.get(symbol) || [];
    const ledgerPaper = paperEvents.map((row) => ({ at: row.event.at, type: row.event.type }));
    const lastPaper = lastOf(ledgerPaper, ["published", "opened", "closed", "expired", "invalidated", "cancelled"]);
    const lastClosed = lastOf(ledgerPaper, ["closed"]);
    const trigger = [...(triggersBySymbol.get(symbol) || [])].sort((a, b) => (a.origin === "paperbot" ? -1 : 0) - (b.origin === "paperbot" ? -1 : 0))[0] || null;
    const validationRow = validationBySymbol.get(symbol) || null;
    const coinRow = coinBySymbol.get(symbol) || null;
    const orderList = ordersBySymbol.get(symbol) || [];
    const newestOrder = [...orderList].sort((a, b) => (parseTime(b.at) ?? parseTime(b.createdAt) ?? 0) - (parseTime(a.at) ?? parseTime(a.createdAt) ?? 0))[0] || null;
    const blockedCandidates = orderList.map((order) => {
      const status = String(order.status || "unknown");
      const blocked = ["quarantined", "uncertain"].includes(status) || (order.quarantined === true && !["filled", "canceled", "expired", "rejected"].includes(status))
        || (status === "rejected" && newestOrder === order);
      if (!blocked) return null;
      const time = parseTime(order.quarantinedAt) ?? parseTime(order.at) ?? parseTime(order.createdAt) ?? 0;
      return { order, status, at: time, reason: order.quarantineReason || order.reason || ORDER_LABELS[status] || status };
    }).filter(Boolean).sort((a, b) => b.at - a.at);
    const hardBlock = blockedCandidates.find((row) => ["quarantined", "uncertain"].includes(row.status)) || null;
    const rejectedBlock = blockedCandidates.find((row) => row.status === "rejected") || null;
    const hardBlockActive = hardBlock && (!lastPaper || hardBlock.at >= lastPaper.at);
    const rejectedBlockActive = rejectedBlock && !hasPosition(symbol) && upper(ledger?.pending?.symbol) !== symbol && (!lastPaper || rejectedBlock.at >= lastPaper.at);
    const activeBlock = hardBlockActive ? hardBlock : rejectedBlockActive ? rejectedBlock : null;

    const symbolsEvents = timelineForSymbol(symbol, {
      adviceRow, adviceAt: parseTime(adviceInput?.at) ?? parseTime(adviceInput?.updatedAt),
      passports: [...(passportsBySymbol.get(symbol) || [])].sort((a, b) => (parseTime(a.at) ?? 0) - (parseTime(b.at) ?? 0)).slice(-4),
      paperEvents, orderEvents: orderEventsBySymbol.get(symbol) || [],
      validationEvents: validationEventsBySymbol.get(symbol) || [], coinEvents: coinEventsBySymbol.get(symbol) || [],
      orders: orderList
    });

    const advice = upper(adviceRow?.advice);
    const paperState = hasPosition(symbol) ? "position" : upper(ledger?.pending?.symbol) === symbol ? "pending" : null;
    const lastPaperType = lastPaper?.type || null;
    let stage, stageLabel, tone, gap;

    if (activeBlock) {
      stage = "geblokkeerd"; stageLabel = activeBlock.status === "rejected" ? "Order afgewezen" : "Order in quarantaine"; tone = "negative";
      gap = activeBlock.status === "rejected"
        ? `Laatste order afgewezen: ${clean(activeBlock.reason, 140) || "de beurs weigerde de order."}`
        : `Order in quarantaine: ${clean(activeBlock.reason, 140) || "onbekende uitkomst"}. Controleer de beurs; verstuur nooit blind opnieuw.`;
    } else if (paperState === "position") {
      stage = "paperpositie"; stageLabel = "Paperpositie open"; tone = "positive";
      const position = ledger.position;
      const stop = positive(position?.stop);
      gap = stop === null ? "Paperpositie open zonder geldige stop; de herstelwizard is nodig."
        : `Paperpositie open; EXIT bewaakt stop ${priceText(stop)}${positive(position?.target) ? ` en doel ${priceText(position.target)}` : ""}.`;
    } else if (lastPaperType === "opened") {
      stage = "verlopen"; stageLabel = "Paperpositie niet meer actief"; tone = "warning";
      gap = "De positie is geopend maar staat niet meer in het papierregister; controleer of de uitstap is vastgelegd.";
    } else if (paperState === "pending" || lastPaperType === "published") {
      stage = "wacht_op_koopzone"; stageLabel = "Wacht op koopzone"; tone = "warning";
      const pending = upper(ledger?.pending?.symbol) === symbol ? ledger.pending : null;
      if (trigger?.status === "in-zone") gap = "Koopzone geraakt volgens de prijstrigger; wacht op uitvoering door de paperbot.";
      else if (trigger?.status === "geen-niveaus") gap = "Paper wacht op een geldige koopzone; er zijn nog geen niveaus vrijgegeven.";
      else if (trigger?.distancePct !== null && trigger?.distancePct !== undefined) gap = `Paper wacht op de koers in de koopzone${pending ? ` ${priceText(pending.entryLow)}–${priceText(pending.entry)}` : ""} (${pctText(Math.abs(Number(trigger.distancePct)))} afstand).`;
      else gap = `Paper wacht op de koers in de koopzone${pending ? ` ${priceText(pending.entryLow)}–${priceText(pending.entry)}` : ""}.`;
    } else if (lastPaperType === "closed" || lastPaperType === "expired" || lastPaperType === "invalidated" || lastPaperType === "cancelled") {
      const closedEvent = lastClosed ? paperEvents.filter((row) => row.event.at === lastClosed.at && row.type === "closed").at(-1)?.event : null;
      if (lastPaperType === "closed") {
        const net = isNum(closedEvent?.net) ? closedEvent.net : null;
        stage = "afgesloten"; stageLabel = "Afgesloten"; tone = net > 0 ? "positive" : net < 0 ? "negative" : "";
        gap = `Afgesloten via ${CLOSE_REASONS[closedEvent?.reason] || closedEvent?.reason || "uitstapregel"}: netto ${eurText(net)}. Niet meer actief.`;
      } else {
        stage = "verlopen"; stageLabel = lastPaperType === "invalidated" ? "Signaal ongeldig" : "Koopzone verlopen";
        tone = lastPaperType === "invalidated" ? "negative" : "warning";
        gap = lastPaperType === "invalidated" ? "Signaal ongeldig geworden voordat de koopzone werd geraakt."
          : lastPaperType === "cancelled" ? "Paperpublicatie geannuleerd; geen paperpositie." : "Koopzone verlopen zonder uitvoering; geen paperpositie.";
      }
      if (adviceRow && BULLISH.has(advice)) gap += ` Nieuw advies: ${advice}.`;
    } else if (validationRow && /skip|overgeslagen|block|geblokkeerd|invalid|afgewezen|rejected/.test(clean(validationRow.status || validationRow.outcome || validationRow.result, 30).toLowerCase())) {
      stage = "geblokkeerd"; stageLabel = "Proefhandel overgeslagen"; tone = "warning";
      gap = `Proefhandel overgeslagen: ${clean(validationRow.reason || validationRow.detail || validationRow.lesson, 150) || "niet uitgevoerd volgens de vaste regels."} Er is geen paperpositie geopend.`;
    } else if (advice === "GEBLOKKEERD") {
      stage = "geblokkeerd"; stageLabel = "Advies geblokkeerd"; tone = "negative";
      gap = `Advies geblokkeerd: ${clean(adviceRow?.blocker?.label || adviceRow?.reason || adviceRow?.needs, 150) || "een bot of voorwaarde houdt de instap tegen."} Er volgt geen paperpublicatie.`;
    } else if (BULLISH.has(advice)) {
      stage = "advies"; stageLabel = advice === "KOOP" ? "Koopadvies, wacht op koopzone" : "Koopkandidaat, nog geen instap"; tone = "warning";
      if (trigger?.status === "in-zone") gap = `Advies ${advice} en koers in de koopzone, maar de paperbot heeft nog geen signaal gepubliceerd.`;
      else if (trigger?.status === "geen-niveaus") gap = `Advies ${advice}, maar de paperbot heeft nog geen koopzone vrijgegeven.${adviceRow?.needs ? ` ${clean(adviceRow.needs, 120)}` : ""}`;
      else if (trigger && isNum(Number(trigger.distancePct))) gap = `Advies ${advice}, maar geen paperorder: ${clean(trigger.triggerText, 120) || "wacht op de koopzone"} (${pctText(Math.abs(Number(trigger.distancePct)))} afstand).`;
      else gap = `Advies ${advice} zonder paperpublicatie: ${clean(adviceRow?.needs || adviceRow?.reason, 150) || "de paperbot heeft nog geen koopzone of signaal vrijgegeven."}`;
    } else if (adviceRow && ["VERKOOP", "AANHOUDEN"].includes(advice)) {
      stage = "advies"; stageLabel = advice === "VERKOOP" ? "Verkoopadvies zonder positie" : "Advies aanhouden"; tone = "warning";
      gap = advice === "VERKOOP" ? "Verkoopadvies zonder open paperpositie; er is geen uitvoering nodig." : "Advies AANHOUDEN zonder open paperpositie; er is niets om aan te houden.";
    } else if (adviceRow && OBSERVATION.has(advice)) {
      stage = "advies"; stageLabel = "Alleen observatie"; tone = "";
      gap = `Alleen observatie (${advice}); geen paperinstap verwacht.`;
    } else {
      stage = "geen_activiteit"; stageLabel = coinRow ? "Alleen marktbeweging" : "Geen paperactiviteit"; tone = "";
      gap = coinRow ? "Alleen marktdata; er is geen advies of paperstap voor deze munt." : "Geen advies of paperactiviteit voor deze munt.";
    }

    if (validationRow && !activeBlock && stage !== "paperpositie" && stage !== "wacht_op_koopzone") {
      const status = clean(validationRow.status || validationRow.outcome || validationRow.result, 30).toLowerCase();
      if (status && /skip|overgeslagen|block|geblokkeerd|invalid|afgewezen|rejected/.test(status) && !gap.includes("Proefhandel")) {
        gap += ` Proefhandel: ${clean(validationRow.reason || validationRow.detail || "overgeslagen volgens de vaste regels.", 140)}`;
      }
    }

    const lastAt = symbolsEvents.length ? symbolsEvents.at(-1).at : null;
    const current = Boolean(hasPosition(symbol) || upper(ledger?.pending?.symbol) === symbol || activeBlock
      || (adviceRow && (BULLISH.has(advice) || ["VERKOOP", "AANHOUDEN", "GEBLOKKEERD"].includes(advice)))
      || (validationRow && /open|pending|lopen|wacht|active/.test(clean(validationRow.status || validationRow.outcome || "", 30).toLowerCase()))
      || (trigger && (trigger.near === true || ["in-zone", "verkoop-bij-stop", "verkoop-bij-doel"].includes(trigger.status))));
    items.push({ symbol, stage, stageLabel, tone, current, lastAt, events: symbolsEvents, gap });
  }

  items.sort((a, b) => Number(b.current) - Number(a.current) || (b.lastAt ?? 0) - (a.lastAt ?? 0) || a.symbol.localeCompare(b.symbol));
  const limited = items.slice(0, max);
  const counts = {
    symbols: items.length, shown: limited.length, current: items.filter((item) => item.current).length,
    withAdvice: items.filter((item) => item.events.some((event) => event.type === "advies" || event.type === "paspoort")).length,
    withPaper: items.filter((item) => ["paperpositie", "wacht_op_koopzone", "afgesloten", "verlopen"].includes(item.stage)).length,
    open: items.filter((item) => item.stage === "paperpositie").length,
    closed: items.filter((item) => item.stage === "afgesloten").length,
    waiting: items.filter((item) => item.stage === "wacht_op_koopzone").length,
    blocked: items.filter((item) => item.stage === "geblokkeerd").length,
    attention: items.filter((item) => item.tone === "warning" || item.tone === "negative").length
  };
  const summary = items.length
    ? `${counts.symbols} kandidaten gevolgd: ${counts.open} open paperpositie(s), ${counts.closed} afgesloten, ${counts.waiting} wachtend op koopzone, ${counts.blocked} geblokkeerd; ${counts.attention} met aandachtspunt.`
    : "Nog geen kandidaten met advies of paperactiviteit.";
  return {
    version: CANDIDATE_TIMELINE_VERSION, generatedAt: at, items: limited, counts, summary,
    note: "Kandidaattijdlijn: alleen vastgelegde adviezen, paspoorten, prijstriggers, papergebeurtenissen, ordertijdlijnen en proefhandelcontroles. Een ontbrekende stap wordt als aandachtspunt getoond en nooit automatisch opgelost."
  };
}

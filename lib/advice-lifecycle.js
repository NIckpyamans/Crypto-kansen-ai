// Levenscyclus van een advies: advies -> blokkade -> prijstrigger -> papertrade
// -> resultaat. Alleen-lezen observatie; REGIE plaatst nooit een order.
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const ms = (value) => {
  if (isNum(value)) return value;
  if (typeof value === "string" && value.trim()) { const parsed = Date.parse(value); return Number.isFinite(parsed) ? parsed : null; }
  return null;
};
const short = (value) => String(value ?? "").trim().slice(0, 180);

function eventsOf(ledger) {
  return (Array.isArray(ledger?.events) ? ledger.events : []).filter((event) => event && typeof event === "object");
}

function triggerFor(triggers, symbol, side) {
  const list = Array.isArray(triggers) ? triggers : Array.isArray(triggers?.items) ? triggers.items : [];
  return list.find((item) => item && item.origin === "regie" && item.symbol === symbol && item.side === side) || null;
}

// Zoekt de papertrade die binnen het venster na een advies opende of sloot.
function linkedTrade(events, symbol, adviceAt, windowMs = 4 * 3600000) {
  if (!symbol || !isNum(adviceAt)) return null;
  const limit = adviceAt + windowMs;
  const inWindow = (at) => isNum(at) && at >= adviceAt - 60000 && at <= limit;
  const closed = events.filter((event) => event.type === "closed" && event.symbol === symbol &&
    (inWindow(ms(event.openedAt)) || inWindow(ms(event.publishedAt)) || inWindow(ms(event.at))))
    .sort((a, b) => ms(a.at) - ms(b.at))[0] || null;
  const opened = events.filter((event) => event.type === "opened" && event.symbol === symbol && inWindow(ms(event.at)))
    .sort((a, b) => ms(a.at) - ms(b.at))[0] || null;
  if (closed) return { status: "gesloten", symbol, openedAt: ms(closed.openedAt), closedAt: ms(closed.at),
    net: isNum(Number(closed.net)) ? Number(closed.net) : null, reason: closed.reason || "closed" };
  if (opened) return { status: "open", symbol, openedAt: ms(opened.at), closedAt: null, net: null, reason: null };
  return null;
}

function currentSteps(row, { portfolio, events, trigger, linked, adviceAt }) {
  const symbol = row.symbol || null;
  const openHere = portfolio?.position?.symbol === symbol ? portfolio.position : null;
  const pendingHere = portfolio?.pending?.symbol === symbol ? portfolio.pending : null;
  const blocker = row.blocker || null;
  const steps = [
    { key: "advies", label: "Advies", status: row.advice || "—",
      detail: `Advieskracht ${row.score ?? "—"}/100${row.side === "sell" ? " · verkoopkant" : " · koopkant"}`, at: adviceAt },
    { key: "blokkade", label: "Blokkade", status: blocker ? "actief" : "geen",
      detail: blocker ? `${blocker.label}: ${short(blocker.detail)}` : "Geen actieve blokkade.", at: adviceAt },
    { key: "trigger", label: "Prijstrigger", status: trigger?.status || "geen",
      detail: trigger ? short(trigger.triggerText || trigger.status) : "Geen papieren trigger voor dit advies.", at: adviceAt },
    { key: "paperbot", label: "Paperbot", status: openHere ? "open positie" : pendingHere ? "koopzone" : linked ? linked.status : "geen actie",
      detail: openHere ? `Open fictieve positie in ${symbol}/EUR.`
        : pendingHere ? `Wacht op koers in de koopzone van ${symbol}/EUR.`
          : linked ? (linked.status === "gesloten" ? `Fictieve trade afgesloten (${linked.reason}).` : `Fictieve positie geopend in ${symbol}/EUR.`)
            : short(row.paperbot?.text || "Paperbot deed (nog) niets met dit advies."), at: adviceAt },
    { key: "resultaat", label: "Resultaat", status: linked?.status === "gesloten" ? "afgesloten" : openHere ? "open" : "geen",
      detail: linked?.status === "gesloten" ? `Netto ${linked.net === null ? "—" : `€${round(linked.net)}`} (${linked.reason}).`
        : openHere ? `Lopend resultaat ${isNum(openHere.openPnlPct) ? `${round(openHere.openPnlPct, 1)}%` : "—"}.`
          : "Nog geen papertrade-resultaat.", at: linked?.closedAt || adviceAt }
  ];
  const outcome = linked?.status === "gesloten" ? "paperbot_gesloten" : openHere ? "paper_open" : pendingHere ? "koopzone"
    : trigger ? "trigger" : blocker ? "geblokkeerd" : "geen_actie";
  return { steps, outcome, trigger, linked, blocker };
}

export function buildAdviceLifecycle({ advice = null, adviceLog = null, ledger = null, portfolio = null,
  triggers = null, scoreboard = null, now = Date.now() } = {}) {
  const events = eventsOf(ledger);
  const rows = [...(Array.isArray(advice?.sellAdvices) ? advice.sellAdvices : []),
    ...(Array.isArray(advice?.buyAdvices) ? advice.buyAdvices : [])];
  const primaryAt = ms(advice?.advisor?.at) ?? now;
  const items = rows.filter((row) => row && row.symbol).map((row) => {
    const adviceAt = ms(row.at) ?? primaryAt;
    const trigger = triggerFor(triggers, row.symbol, row.side);
    const linked = linkedTrade(events, row.symbol, adviceAt);
    const { steps, outcome, blocker } = currentSteps(row, { portfolio, events, trigger, linked, adviceAt });
    return { symbol: row.symbol, side: row.side, advice: row.advice, at: adviceAt, score: row.score ?? null,
      blocker: blocker?.label || null, blockerCode: blocker?.code || null, triggerStatus: trigger?.status || null,
      outcome, linkedNet: linked?.status === "gesloten" ? linked.net : null, steps };
  });

  const points = Array.isArray(adviceLog?.points) ? adviceLog.points : [];
  const byVerdict = {};
  let linkedCount = 0;
  const recent = [...points].slice(-10).reverse().map((point) => {
    const at = ms(point.at) ?? now;
    const link = linkedTrade(events, point.symbol, at);
    const verdict = point.verdict || "—";
    byVerdict[verdict] ||= { total: 0, linked: 0 };
    byVerdict[verdict].total += 1;
    if (link) { byVerdict[verdict].linked += 1; linkedCount += 1; }
    return { at, verdict, symbol: point.symbol || null, side: point.side || null,
      score: point.score ?? null, confidence: point.confidence ?? null,
      linked: link ? link.status : "geen papertrade", net: link?.status === "gesloten" ? link.net : null,
      reason: link?.reason || null };
  });
  const advicePoints = points.length;
  const stalledByBlocker = {};
  for (const item of items) {
    if (!item.blocker) continue;
    stalledByBlocker[item.blocker] = (stalledByBlocker[item.blocker] || 0) + 1;
  }
  const conversion = {
    advicePoints, recentPoints: recent.length, linkedTrades: linkedCount,
    conversionPct: recent.length ? round((recent.filter((row) => row.linked !== "geen papertrade").length / recent.length) * 100, 1) : null,
    byVerdict, stalledByBlocker
  };
  const summary = recent.length
    ? `${recent.filter((row) => row.linked !== "geen papertrade").length} van de laatste ${recent.length} adviespunten leidden binnen 4 uur tot een papertrade.`
    : "Nog geen adviespunten om te koppelen.";
  return {
    items, recent, summary, conversion,
    note: "Koppeling op munt en tijd: een papertrade telt mee als hij binnen 4 uur na het advies opende. Alleen observatie; REGIE plaatst geen order."
  };
}

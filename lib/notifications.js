// Important desk changes only. The first run stores a baseline without sending
// older state; later runs compare transitions and store a small bounded archive
// in Redis (`sources/agent-notifications`). No external push service is used.
export const NOTIFICATION_MAX_ITEMS = 30;
export const NOTIFICATION_COOLDOWNS = Object.freeze({
  scout_chance: 4 * 3600000, risk_blocked: 30 * 60000, risk_cleared: 30 * 60000,
  exit_alert: 30 * 60000, chain_broken: 4 * 3600000, paper_opened: 5 * 60000, paper_closed: 5 * 60000
});
const KINDS = new Set(Object.keys(NOTIFICATION_COOLDOWNS));
const TONES = new Set(["positive", "negative", "warning", "neutral"]);
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const euro = (value) => new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", signDisplay: "always", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value || 0);
const CLOSE_LABELS = { stop: "stop geraakt", target: "doel bereikt", timeout: "maximale looptijd", "trend-break": "trend gebroken" };

function empty() {
  return { version: 1, updatedAt: null, initialized: false, items: [], last: {}, recent: {}, seenOpenedAt: null, seenClosedAt: null };
}

export function normalizeNotifications(value) {
  const base = empty();
  if (!value || typeof value !== "object") return base;
  base.updatedAt = isNum(value.updatedAt) ? value.updatedAt : null;
  base.initialized = value.initialized === true;
  base.items = (Array.isArray(value.items) ? value.items : []).map((item) => {
    if (!item || !KINDS.has(item.kind) || !isNum(item.at)) return null;
    return {
      id: String(item.id || `${item.kind}|${item.at}`), kind: item.kind,
      tone: TONES.has(item.tone) ? item.tone : "neutral",
      title: String(item.title || "").slice(0, 160), text: String(item.text || "").slice(0, 360),
      symbol: /^[A-Z0-9]{2,15}$/.test(String(item.symbol || "")) ? String(item.symbol) : null, at: item.at
    };
  }).filter(Boolean).sort((a, b) => b.at - a.at).slice(0, NOTIFICATION_MAX_ITEMS);
  for (const [key, signature] of Object.entries(value.last && typeof value.last === "object" ? value.last : {})) {
    if (typeof signature === "string") base.last[key] = signature;
  }
  for (const [key, at] of Object.entries(value.recent && typeof value.recent === "object" ? value.recent : {})) {
    if (isNum(at)) base.recent[key] = at;
  }
  base.seenOpenedAt = isNum(value.seenOpenedAt) ? value.seenOpenedAt : null;
  base.seenClosedAt = isNum(value.seenClosedAt) ? value.seenClosedAt : null;
  return base;
}

const signatures = (agents) => {
  const byId = new Map((Array.isArray(agents) ? agents : []).map((agent) => [agent.id, agent]));
  const scout = byId.get("scout"), risk = byId.get("risk"), exit = byId.get("exit"), signal = byId.get("signal"), sniper = byId.get("sniper");
  return {
    scout: scout?.verdict === "KANS" && scout.symbol ? `KANS|${scout.symbol}` : "GEEN",
    risk: risk?.status === "VETO" ? `VETO|${risk.reason || "blokkade"}` : risk?.status === "OK" ? "OK" : "ONBEKEND",
    exit: exit?.status === "ALERT" ? `ALERT|${exit.symbol || ""}` : exit?.status || "",
    signal: signal?.verdict === "KETEN_GEBROKEN" ? "KETEN_GEBROKEN" : "",
    sniper: sniper?.status === "READY" ? `READY|${sniper.symbol || ""}` : ""
  };
};

const lastTime = (events) => events.reduce((top, event) => Math.max(top, event.at), -Infinity);

export function updateNotifications(previous, { agents = [], portfolio = null, ledger = null, now = Date.now() } = {}) {
  const base = normalizeNotifications(previous);
  const byId = new Map((Array.isArray(agents) ? agents : []).map((agent) => [agent.id, agent]));
  const events = Array.isArray(ledger?.events) ? ledger.events : [];
  const closedEvents = events.filter((event) => event?.type === "closed" && isNum(event.at) && isNum(event.net));
  const openedEvents = events.filter((event) => event?.type === "opened" && isNum(event.at));
  const latestClosed = closedEvents.length ? lastTime(closedEvents) : null;
  const latestOpened = openedEvents.length ? lastTime(openedEvents) : null;
  const sig = signatures(agents);

  if (!base.initialized) {
    const notifications = {
      ...base, initialized: true, updatedAt: now,
      last: { ...sig }, seenOpenedAt: latestOpened, seenClosedAt: latestClosed
    };
    return { notifications, changed: true, added: [] };
  }

  const recent = {};
  for (const [key, at] of Object.entries(base.recent)) if (now - at <= 24 * 3600000) recent[key] = at;
  const items = [...base.items];
  const added = [];
  const changed = Object.keys(sig).some((key) => (base.last[key] || "") !== sig[key]);

  const push = (kind, { tone = "neutral", title, text, symbol = null, at = now }) => {
    if (!KINDS.has(kind)) return;
    const cleanSymbol = /^[A-Z0-9]{2,15}$/.test(String(symbol || "")) ? String(symbol) : null;
    const cooldownKey = `${kind}|${cleanSymbol || "markt"}`;
    if (isNum(recent[cooldownKey]) && now - recent[cooldownKey] < NOTIFICATION_COOLDOWNS[kind]) return;
    recent[cooldownKey] = now;
    const item = { id: `${cooldownKey}|${at}`, kind, tone, title: String(title).slice(0, 160), text: String(text).slice(0, 360), symbol: cleanSymbol, at };
    items.unshift(item);
    added.push(item);
  };

  const scout = byId.get("scout"), risk = byId.get("risk"), exit = byId.get("exit"), signal = byId.get("signal");
  if (scout?.verdict === "KANS" && scout.symbol && sig.scout.startsWith("KANS|") && base.last.scout !== sig.scout) {
    push("scout_chance", { tone: "positive", title: `Nieuwe SCOUT-kans: ${scout.symbol}/EUR`, text: scout.headline, symbol: scout.symbol, at: now });
  }
  if (risk?.status === "OK" && String(base.last.risk || "").startsWith("VETO")) {
    push("risk_cleared", { tone: "positive", title: "RISK-blokkade weg", symbol: risk.symbol || null, at: now,
      text: "RISK geeft weer ruimte voor een nieuwe fictieve instap. De paperbot beslist volgens zijn vaste regels." });
  } else if (risk?.status === "VETO" && base.last.risk === "OK") {
    push("risk_blocked", { tone: "warning", title: "RISK blokkeert nieuwe fictieve instap", symbol: risk.symbol || null, at: now,
      text: `${risk.headline || ""}${risk.nextSteps?.[0] ? ` Eerst nodig: ${risk.nextSteps[0]}` : ""}`.trim() });
  }
  if (exit?.status === "ALERT" && sig.exit.startsWith("ALERT|") && base.last.exit !== sig.exit) {
    push("exit_alert", { tone: "negative", title: `EXIT-alarm: ${exit.symbol || portfolio?.position?.symbol || "positie"}/EUR`,
      text: exit.headline, symbol: exit.symbol || portfolio?.position?.symbol || null, at: now });
  }
  if (signal?.verdict === "KETEN_GEBROKEN" && base.last.signal !== sig.signal) {
    push("chain_broken", { tone: "negative", title: "Signaalketen gebroken", text: signal.headline, at: now });
  }

  const fromOpened = base.seenOpenedAt === null ? openedEvents : openedEvents.filter((event) => event.at > base.seenOpenedAt);
  for (const event of fromOpened.slice(-3)) {
    const price = isNum(event.price) ? new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 6 }).format(event.price) : "—";
    push("paper_opened", { tone: "warning", title: `Paperbot opende ${event.symbol}/EUR`, symbol: event.symbol, at: event.at,
      text: `Fictieve positie geopend tegen €${price}. De paperbot blijft de enige beslisser; dit is geen echte order.` });
  }
  const fromClosed = base.seenClosedAt === null ? closedEvents : closedEvents.filter((event) => event.at > base.seenClosedAt);
  for (const event of fromClosed.slice(-3)) {
    const reason = CLOSE_LABELS[event.reason] || event.reason || "gesloten";
    push("paper_closed", { tone: event.net > 0 ? "positive" : event.net < 0 ? "negative" : "neutral",
      title: `Paperbot sloot ${event.symbol}/EUR`, symbol: event.symbol, at: event.at,
      text: `Reden: ${reason}. Netto resultaat ${euro(event.net)}.` });
  }
  if (fromOpened.length && isNum(latestOpened)) base.seenOpenedAt = latestOpened;
  if (fromClosed.length && isNum(latestClosed)) base.seenClosedAt = latestClosed;

  const keptRecent = Object.entries(recent).sort((a, b) => b[1] - a[1]).slice(0, 60);
  const dirty = changed || added.length > 0 || fromOpened.length > 0 || fromClosed.length > 0;
  return {
    notifications: {
      version: 1, updatedAt: dirty ? now : base.updatedAt, initialized: true,
      items: items.sort((a, b) => b.at - a.at).slice(0, NOTIFICATION_MAX_ITEMS),
      last: { ...sig }, recent: Object.fromEntries(keptRecent),
      seenOpenedAt: base.seenOpenedAt, seenClosedAt: base.seenClosedAt
    },
    changed: dirty, added
  };
}

// Important desk changes only. The first run stores a baseline without sending
// older state; later runs compare transitions and store a small bounded archive
// in Redis (`sources/agent-notifications`). External delivery is optional and
// lives in lib/alert-delivery.js; this module only builds the archive.
import { unprotectedStopSymbol } from "./dead-man.js";

export const NOTIFICATION_MAX_ITEMS = 30;
export const NOTIFICATION_COOLDOWNS = Object.freeze({
  scout_chance: 4 * 3600000, risk_blocked: 30 * 60000, risk_cleared: 30 * 60000,
  exit_alert: 30 * 60000, chain_broken: 4 * 3600000, paper_opened: 5 * 60000, paper_closed: 5 * 60000,
  planner_stale: 60 * 60000, open_without_stop: 60 * 60000, daily_loss_near: 4 * 3600000,
  live_stopped: 30 * 60000, strong_advice: 30 * 60000, advice_action: 15 * 60000,
  trigger_near: 30 * 60000, trigger_hit: 15 * 60000,
  regie_buy: 5 * 60000, regie_sell: 5 * 60000,
  recovery_pause: 2 * 3600000, daily_digest: 20 * 3600000,
  dossier_status: 30 * 60000, dossier_condition: 2 * 3600000,
  dossier_stale: 60 * 60000, dossier_size: 6 * 3600000
});
const PLANNER_STALE_MS = 5 * 60000;
const PLANNER_LABELS = { healthy: "op schema", rebuilding: "herbouwt", late: "te laat", stopped: "gestopt", no_delivery: "geen oproep" };
const KINDS = new Set(Object.keys(NOTIFICATION_COOLDOWNS));
const TONES = new Set(["positive", "negative", "warning", "neutral"]);
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const euro = (value) => new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", signDisplay: "always", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value || 0);
const CLOSE_LABELS = { stop: "stop geraakt", target: "doel bereikt", timeout: "maximale looptijd", "trend-break": "trend gebroken" };
const REGIE_CLOSE_LABELS = { advies: "verkoopadvies", stop: "stop geraakt", doel: "doel bereikt", "72u": "maximale looptijd van 72 uur" };
const DOSSIER_VERDICT_LABELS = { klaar: "klaar", "wacht-op-papiercontrole": "wacht op papierbot",
  "technisch-klaar": "technisch klaar", wacht: "wacht", geblokkeerd: "geblokkeerd", "geen-data": "geen data" };
const DOSSIER_PAPERBOT_LABELS = { published: "papierbot publiceerde signaal", opened: "papierbot opende positie",
  closed: "papierbot sloot positie", expired: "papiersignaal verliep", invalidated: "papiersignaal ongeldig",
  cancelled: "papiersignaal geannuleerd", bevestigd: "papierbot-bevestiging" };

function dossierItemsFrom(coinDossiers) {
  if (!coinDossiers) return [];
  if (Array.isArray(coinDossiers)) return coinDossiers;
  if (Array.isArray(coinDossiers.items)) return coinDossiers.items;
  if (coinDossiers.items && typeof coinDossiers.items === "object") return Object.values(coinDossiers.items);
  return [];
}

const dossierPaperbotSignature = (item) => {
  const link = item?.paperbotLink;
  return link && link.decision ? `${link.decision}@${Number(link.at) || 0}` : (item?.paperbot?.confirmed ? "bevestigd" : "");
};

const dossierConditionSignature = (item) => (Array.isArray(item?.conditions) ? item.conditions : [])
  .filter((row) => row.important === true).map((row) => `${row.key}:${row.met ? 1 : 0}`).sort().join(",");

function empty() {
  return { version: 1, updatedAt: null, initialized: false, items: [], last: {}, recent: {}, seenOpenedAt: null, seenClosedAt: null, seenRegieAt: null, lastDigestDay: null };
}

export function regieNotificationItem(event) {
  if (!event || typeof event !== "object" || !isNum(event.at)) return null;
  const symbol = /^[A-Z0-9]{2,15}$/.test(String(event.symbol || "")) ? String(event.symbol) : null;
  if (!symbol || !["opened", "closed"].includes(event.type)) return null;
  if (event.type === "opened") {
    const price = isNum(event.entry) ? `€${new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 6 }).format(event.entry)}` : "—";
    const stop = isNum(event.stop) ? `€${new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 6 }).format(event.stop)}` : "—";
    const target = isNum(event.target) ? `€${new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 6 }).format(event.target)}` : "—";
    return { id: `regie_buy|${symbol}|${event.at}`, kind: "regie_buy", tone: "positive",
      title: `REGIE kocht fictief ${symbol}/EUR`, symbol, at: event.at,
      text: `Instap ${price}, stop ${stop}, doel ${target}, inzet ${euro(event.allocation || 0)}. Dit is een papieren order in de REGIE-proef; echte handel staat uit.` };
  }
  const reason = REGIE_CLOSE_LABELS[event.reason] || CLOSE_LABELS[event.reason] || event.reason || "verkocht";
  return { id: `regie_sell|${symbol}|${event.at}`, kind: "regie_sell",
    tone: event.net > 0 ? "positive" : event.net < 0 ? "negative" : "neutral",
    title: `REGIE verkocht fictief ${symbol}/EUR`, symbol, at: event.at,
    text: `Reden: ${reason}. Netto resultaat ${euro(event.net)}.` };
}

export function regieNotificationItems(events = []) {
  return (Array.isArray(events) ? events : []).map(regieNotificationItem).filter(Boolean);
}

// Voegt al gemaakte REGIE-meldingen idempotent toe aan het archief. De
// achtergrond bewaart de wachtrij apart, zodat een mislukte push opnieuw kan
// worden geprobeerd zonder dubbele meldingen in het archief.
export function mergeRegieNotificationArchive(previous, items = [], { now = Date.now() } = {}) {
  const base = normalizeNotifications(previous);
  if (!base.initialized) return { notifications: base, changed: false, added: [] };
  const known = new Set(base.items.map((item) => item.id));
  const added = [];
  const nextItems = [...base.items];
  let seenRegieAt = base.seenRegieAt ?? 0;
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !KINDS.has(item.kind) || !isNum(item.at) || !item.id) continue;
    if (item.at > seenRegieAt) seenRegieAt = item.at;
    if (known.has(item.id)) continue;
    known.add(item.id);
    const clean = { id: String(item.id), kind: item.kind, tone: TONES.has(item.tone) ? item.tone : "neutral",
      title: String(item.title || "").slice(0, 160), text: String(item.text || "").slice(0, 360),
      symbol: /^[A-Z0-9]{2,15}$/.test(String(item.symbol || "")) ? String(item.symbol) : null, at: item.at };
    nextItems.unshift(clean);
    added.push(clean);
  }
  if (!added.length && seenRegieAt === (base.seenRegieAt ?? 0)) {
    return { notifications: base, changed: false, added: [] };
  }
  return {
    notifications: { ...base, updatedAt: now, seenRegieAt: seenRegieAt || base.seenRegieAt,
      items: nextItems.sort((a, b) => b.at - a.at).slice(0, NOTIFICATION_MAX_ITEMS) },
    changed: true, added
  };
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
  base.seenRegieAt = isNum(value.seenRegieAt) ? value.seenRegieAt : null;
  base.lastDigestDay = typeof value.lastDigestDay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.lastDigestDay) ? value.lastDigestDay : null;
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
const dayKeyUtc = (at) => new Date(at).toISOString().slice(0, 10);

function plannerSignature(planner) {
  if (!planner || typeof planner !== "object") return "";
  const stale = ["late", "stopped", "no_delivery"].includes(planner.verdict) || (isNum(planner.ageMs) && planner.ageMs > PLANNER_STALE_MS);
  return stale ? `STIL|${planner.verdict || "late"}` : "OK";
}

function openStopSignature(ledger, live) {
  const symbols = new Set();
  const paper = unprotectedStopSymbol(ledger?.position);
  const real = unprotectedStopSymbol(live?.position);
  if (paper) symbols.add(paper);
  if (real) symbols.add(real);
  for (const alert of Array.isArray(live?.deadMan?.alerts) ? live.deadMan.alerts : []) {
    if (alert?.code === "live_position_unprotected") symbols.add(unprotectedStopSymbol(live?.position) || live?.position?.symbol || "live");
  }
  return [...symbols].sort().join("|");
}

function liveStopInfo(live) {
  const source = live?.blocked || live?.lastStop || null;
  if (!source || typeof source !== "object" || !source.reason || source.reason === "manual_stop" || source.auto === false) return null;
  return { at: Number.isFinite(Number(source.at)) ? Number(source.at) : null, reason: String(source.reason) };
}

function liveStopSignature(live) {
  const stop = liveStopInfo(live);
  return stop ? `${stop.at || 0}|${stop.reason}` : "";
}

function pauseSignature(live, now) {
  const until = Number(live?.pauseUntil);
  return isNum(until) && until > now ? `PAUSE|${until}` : "";
}

function adviceSignature(advice) {
  if (!advice || typeof advice !== "object" || typeof advice.verdict !== "string") return "";
  const strong = (advice.verdict === "KOOP" || advice.verdict === "VERKOOP") && Number(advice.score) >= 65;
  return `${advice.verdict}|${advice.symbol || ""}|${strong ? "sterk" : "normaal"}`;
}

function nearTriggerItems(triggers) {
  return (Array.isArray(triggers?.items) ? triggers.items : [])
    .filter((item) => item?.near === true && item?.symbol).slice(0, 3);
}

function triggerSignature(triggers) {
  return nearTriggerItems(triggers).map((item) => `${item.symbol}|${item.side || ""}|${item.status || ""}`).sort().join("|");
}

export function updateNotifications(previous, { agents = [], portfolio = null, ledger = null, now = Date.now(),
  planner = null, live = null, advice = null, triggers = null, regieEvents = [], coinDossiers = null,
  digest = false, regieOnly = false } = {}) {
  const base = normalizeNotifications(previous);
  const byId = new Map((Array.isArray(agents) ? agents : []).map((agent) => [agent.id, agent]));
  const events = Array.isArray(ledger?.events) ? ledger.events : [];
  const regieList = (Array.isArray(regieEvents) ? regieEvents : []).filter((event) =>
    event && isNum(event.at) && typeof event.symbol === "string" && ["opened", "closed"].includes(event.type));
  const latestRegie = regieList.reduce((top, event) => Math.max(top, event.at), -Infinity);
  const closedEvents = events.filter((event) => event?.type === "closed" && isNum(event.at) && isNum(event.net));
  const openedEvents = events.filter((event) => event?.type === "opened" && isNum(event.at));
  const latestClosed = closedEvents.length ? lastTime(closedEvents) : null;
  const latestOpened = openedEvents.length ? lastTime(openedEvents) : null;
  const plannerState = planner && typeof planner === "object" ? planner : null;
  const liveInfo = live && typeof live === "object" ? live : null;
  const adviceInfo = advice && typeof advice === "object" ? advice : null;
  const stopInfo = liveStopInfo(liveInfo);
  const pauseAt = Number(liveInfo?.pauseUntil);
  const sig = {
    ...signatures(agents),
    planner: plannerSignature(plannerState),
    openStop: openStopSignature(ledger, liveInfo),
    liveStop: liveStopSignature(liveInfo),
    pause: pauseSignature(liveInfo, now),
    advice: adviceSignature(adviceInfo),
    triggers: triggerSignature(triggers)
  };
  for (const item of dossierItemsFrom(coinDossiers)) {
    const symbol = /^[A-Z0-9]{2,15}$/.test(String(item?.symbol || "")) ? String(item.symbol) : null;
    if (!symbol) continue;
    sig[`dossier:${symbol}`] = `${item.verdict || "geen-data"}|${dossierPaperbotSignature(item)}`;
    sig[`dossierc:${symbol}`] = dossierConditionSignature(item);
  }

  if (!base.initialized) {
    if (regieOnly) return { notifications: base, changed: false, added: [] };
    const notifications = {
      ...base, initialized: true, updatedAt: now,
      last: { ...sig }, seenOpenedAt: latestOpened, seenClosedAt: latestClosed,
      seenRegieAt: Number.isFinite(latestRegie) ? latestRegie : now
    };
    return { notifications, changed: true, added: [] };
  }

  const recent = {};
  for (const [key, at] of Object.entries(base.recent)) if (now - at <= 24 * 3600000) recent[key] = at;
  const items = [...base.items];
  const added = [];
  const changed = Object.keys(sig).some((key) => (base.last[key] || "") !== sig[key]);

  const push = (kind, { tone = "neutral", title, text, symbol = null, at = now } = {}, force = false) => {
    if (!KINDS.has(kind)) return null;
    const cleanSymbol = /^[A-Z0-9]{2,15}$/.test(String(symbol || "")) ? String(symbol) : null;
    const cooldownKey = `${kind}|${cleanSymbol || "markt"}`;
    if (!force && isNum(recent[cooldownKey]) && now - recent[cooldownKey] < NOTIFICATION_COOLDOWNS[kind]) return null;
    recent[cooldownKey] = now;
    const item = { id: `${cooldownKey}|${at}`, kind, tone, title: String(title).slice(0, 160), text: String(text).slice(0, 360), symbol: cleanSymbol, at };
    items.unshift(item);
    added.push(item);
    return item;
  };

  const addRegieEvents = () => {
    const regieSince = base.seenRegieAt ?? 0;
    const freshRegie = regieList.filter((event) => event.at > regieSince).sort((a, b) => a.at - b.at).slice(-6);
    for (const event of freshRegie) {
      const symbol = /^[A-Z0-9]{2,15}$/.test(String(event.symbol || "")) ? String(event.symbol) : null;
      if (!symbol) continue;
      if (event.type === "opened") {
        const price = isNum(event.entry) ? `€${new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 6 }).format(event.entry)}` : "—";
        const stop = isNum(event.stop) ? `€${new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 6 }).format(event.stop)}` : "—";
        const target = isNum(event.target) ? `€${new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 6 }).format(event.target)}` : "—";
        push("regie_buy", { tone: "positive", title: `REGIE kocht fictief ${symbol}/EUR`, symbol, at: event.at,
          text: `Instap ${price}, stop ${stop}, doel ${target}, inzet ${euro(event.allocation || 0)}. Dit is een papieren order in de REGIE-proef; echte handel staat uit.` });
      } else {
        const reason = REGIE_CLOSE_LABELS[event.reason] || CLOSE_LABELS[event.reason] || event.reason || "verkocht";
        push("regie_sell", { tone: event.net > 0 ? "positive" : event.net < 0 ? "negative" : "neutral",
          title: `REGIE verkocht fictief ${symbol}/EUR`, symbol, at: event.at,
          text: `Reden: ${reason}. Netto resultaat ${euro(event.net)}.` });
      }
    }
    if (Number.isFinite(latestRegie) && latestRegie > regieSince) base.seenRegieAt = latestRegie;
    return freshRegie.length;
  };

  if (regieOnly) {
    const freshCount = addRegieEvents();
    const keepRecent = Object.entries(recent).sort((a, b) => b[1] - a[1]).slice(0, 60);
    const dirty = freshCount > 0;
    return {
      notifications: {
        version: 1, updatedAt: dirty ? now : base.updatedAt, initialized: true,
        items: items.sort((a, b) => b.at - a.at).slice(0, NOTIFICATION_MAX_ITEMS),
        last: base.last, recent: Object.fromEntries(keepRecent),
        seenOpenedAt: base.seenOpenedAt, seenClosedAt: base.seenClosedAt,
        seenRegieAt: base.seenRegieAt, lastDigestDay: base.lastDigestDay || null
      },
      changed: dirty, added
    };
  }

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
  if (plannerState && sig.planner.startsWith("STIL|") && base.last.planner !== sig.planner) {
    const age = isNum(plannerState.ageMs)
      ? `Laatste vertrouwde oproep is ${Math.max(1, Math.round(plannerState.ageMs / 60000))} min geleden.`
      : "Nog geen vertrouwde minuutoproep ontvangen.";
    const hasPosition = Boolean(ledger?.position || liveInfo?.position);
    push("planner_stale", { tone: "negative", title: "Minuutplanner staat stil", at: now,
      text: `${age} Nieuwe instappen zijn geblokkeerd.${hasPosition ? " Let op: bij een open positie staat de stop niet op de beurs." : ""}` });
  }
  if (sig.openStop && base.last.openStop !== sig.openStop) {
    const first = sig.openStop.split("|")[0];
    const label = /^[A-Z0-9]{2,15}$/.test(first) ? first : "positie";
    push("open_without_stop", { tone: "negative", title: "Open positie zonder stop", symbol: label === "positie" ? null : first, at: now,
      text: `${label}/EUR heeft geen geldige stop onder de instap. Controleer de positie; de paperbot sluit alleen volgens zijn vaste regels.` });
  }
  if (stopInfo && base.last.liveStop !== sig.liveStop) {
    push("live_stopped", { tone: "negative", title: "Echte handel automatisch gestopt", at: stopInfo.at ?? now,
      text: `Reden: ${stopInfo.reason}. Nieuwe echte orders staan uit. Zet eerst Fictief en daarna opnieuw Actief.` });
  }
  if (isNum(pauseAt) && pauseAt > now && base.last.pause !== sig.pause) {
    push("recovery_pause", { tone: "warning", title: "Herstelpauze actief", at: now,
      text: `Nieuwe echte instappen wachten tot ${new Date(pauseAt).toISOString()} na een automatische stop of verliesreeks.` });
  }
  if (adviceInfo && base.last.advice !== sig.advice) {
    const verdict = String(adviceInfo.verdict);
    const symbol = /^[A-Z0-9]{2,15}$/.test(String(adviceInfo.symbol || "")) ? String(adviceInfo.symbol) : null;
    const previousVerdict = String(base.last.advice || "").split("|")[0];
    const actionableFlip = ["KOOP", "VERKOOP"].includes(verdict) && previousVerdict !== verdict;
    if (actionableFlip) {
      push("advice_action", { tone: verdict === "KOOP" ? "positive" : "warning",
        title: `Nieuw uitvoerbaar REGIE-advies: ${verdict}${symbol ? ` ${symbol}/EUR` : ""}`, symbol, at: now,
        text: `Het advies veranderde van ${previousVerdict || "wachten"} naar ${verdict}. Advieskracht ${adviceInfo.score}/100. REGIE oefent dit fictief in de proefportefeuille; echte orders staan uit.` });
    } else if (sig.advice.endsWith("|sterk")) {
      push("strong_advice", { tone: verdict === "KOOP" ? "positive" : "warning",
        title: `Sterk REGIE-advies: ${verdict}${symbol ? ` ${symbol}/EUR` : ""}`, symbol, at: now,
        text: `Advieskracht ${adviceInfo.score}/100. ${adviceInfo.summary || adviceInfo.headline || ""}`.trim() });
    }
  }
  const near = nearTriggerItems(triggers);
  if (near.length && sig.triggers !== base.last.triggers) {
    for (const trigger of near) {
      const distance = isNum(trigger.distancePct) ? ` Afstand ${Math.abs(trigger.distancePct).toFixed(2)}%.` : "";
      const hit = ["in-zone", "verkoop-bij-stop", "verkoop-bij-doel"].includes(trigger.status);
      push(hit ? "trigger_hit" : "trigger_near", { tone: hit ? "negative" : "warning",
        title: `${hit ? "Prijstrigger geraakt" : "Prijstrigger nadert"}: ${trigger.symbol}/EUR`, symbol: trigger.symbol, at: now,
        text: `${trigger.triggerText || (hit ? "Prijstrigger geraakt." : "Prijstrigger nadert.")}${distance}` });
    }
  }

  for (const item of dossierItemsFrom(coinDossiers)) {
    const symbol = /^[A-Z0-9]{2,15}$/.test(String(item?.symbol || "")) ? String(item.symbol) : null;
    if (!symbol) continue;
    const verdictKey = `dossier:${symbol}`, condKey = `dossierc:${symbol}`;
    const prevVerdict = base.last[verdictKey], curVerdict = sig[verdictKey];
    if (typeof prevVerdict === "string" && prevVerdict !== curVerdict) {
      const [from, fromPb] = prevVerdict.split("|");
      const [to, toPb] = curVerdict.split("|");
      const fromLabel = DOSSIER_VERDICT_LABELS[from] || from || "onbekend";
      const toLabel = DOSSIER_VERDICT_LABELS[to] || to || "onbekend";
      const pbText = fromPb !== toPb
        ? ` Paperbot: ${(DOSSIER_PAPERBOT_LABELS[(toPb || "").split("@")[0]] || toPb || "geen beslissing")}.` : "";
      const tone = to === "klaar" || to === "technisch-klaar" ? "positive" : to === "geblokkeerd" ? "negative" : "warning";
      push("dossier_status", { tone, symbol, at: now,
        title: `Muntdossier ${symbol}/EUR: ${fromLabel} → ${toLabel}`,
        text: `Status veranderde van ${fromLabel} naar ${toLabel}.${pbText} Alleen observatie; de paperbot beslist.` });
    }
    const prevConds = base.last[condKey], curConds = sig[condKey];
    if (typeof prevConds === "string" && prevConds !== curConds) {
      const before = new Map(prevConds.split(",").filter(Boolean).map((row) => row.split(":")));
      const changed = [];
      for (const row of Array.isArray(item?.conditions) ? item.conditions : []) {
        if (!row.important || !before.has(row.key)) continue;
        if (before.get(row.key) !== (row.met ? "1" : "0")) changed.push(row);
      }
      for (const row of changed.slice(0, 2)) {
        push("dossier_condition", { tone: row.met ? "positive" : "warning", symbol, at: now,
          title: `${symbol}/EUR voorwaarde ${row.met ? "weg" : "terug"}: ${row.label}`,
          text: row.met
            ? `${row.label} is nu gehaald (${row.current} t.o.v. doel ${row.target}). Alleen observatie; de paperbot beslist.`
            : `${row.label} is niet meer gehaald: ${row.current} t.o.v. doel ${row.target} (afstand ${row.distance}). Alleen observatie; de paperbot beslist.` });
      }
    }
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
  const freshRegieCount = addRegieEvents();

  const today = dayKeyUtc(now);
  if (digest === true && base.lastDigestDay !== today) {
    const dayStart = Date.parse(`${today}T00:00:00.000Z`);
    const todayCount = items.filter((item) => item.at >= dayStart && item.at <= now + 60000).length;
    const plannerText = plannerState ? PLANNER_LABELS[plannerState.verdict] || plannerState.verdict : "onbekend";
    const modeText = liveInfo?.mode === "live" ? "actief" : "fictief";
    const position = ledger?.position || liveInfo?.position || null;
    const wins = Number.isFinite(Number(ledger?.wins)) ? Number(ledger.wins) : null;
    const losses = Number.isFinite(Number(ledger?.losses)) ? Number(ledger.losses) : null;
    const realized = Number.isFinite(Number(ledger?.realized)) ? Number(ledger.realized) : null;
    const paperText = wins !== null && losses !== null
      ? `Paperbot: ${wins} winst / ${losses} verlies${realized !== null ? `, resultaat ${euro(realized)}` : ""}.`
      : "Paperbot: geen cijfers.";
    const text = `Vandaag ${todayCount} ${todayCount === 1 ? "melding" : "meldingen"}. ${paperText} Planner: ${plannerText}. Modus: ${modeText}. ${position ? `Open positie ${position.symbol}/EUR.` : "Geen open positie."}`;
    const created = push("daily_digest", { tone: "neutral", title: "Dagbericht · rustige update", at: now, text }, true);
    if (created) base.lastDigestDay = today;
  }

  const keptRecent = Object.entries(recent).sort((a, b) => b[1] - a[1]).slice(0, 60);
  const dirty = changed || added.length > 0 || fromOpened.length > 0 || fromClosed.length > 0 || freshRegieCount > 0;
  return {
    notifications: {
      version: 1, updatedAt: dirty ? now : base.updatedAt, initialized: true,
      items: items.sort((a, b) => b.at - a.at).slice(0, NOTIFICATION_MAX_ITEMS),
      last: { ...sig }, recent: Object.fromEntries(keptRecent),
      seenOpenedAt: base.seenOpenedAt, seenClosedAt: base.seenClosedAt,
      seenRegieAt: base.seenRegieAt,
      lastDigestDay: base.lastDigestDay || null
    },
    changed: dirty, added
  };
}

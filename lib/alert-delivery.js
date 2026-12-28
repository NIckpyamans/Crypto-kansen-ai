// Optional external delivery for urgent desk alerts. Zero dependencies: only
// fetch. Delivery is off unless the owner configures a webhook
// (ALERT_WEBHOOK_URL, optional ALERT_WEBHOOK_TOKEN), e-mail through Resend
// (RESEND_API_KEY, ALERT_EMAIL_TO, ALERT_EMAIL_FROM) or free phone push via
// ntfy (NTFY_TOPIC, optional NTFY_SERVER). Failures never throw and never block
// the paperbot; quiet updates stay in the dashboard archive and the daily digest.
import { schedulerDay } from "./cadence.js";
import { normalizeAlertPreferences, routeAlert } from "./alert-preferences.js";
import { qualityAdjustedPreferences, summarizeAlertQuality } from "./alert-quality.js";
import { cronWeeklyReportItem } from "./weekly-report.js";
import { liveCaps } from "./live.js";
import { dailyLossLimitEur, tradeLosses } from "./risk-preview.js";
import { unprotectedStopSymbol } from "./dead-man.js";
import { COIN_DOSSIER_AGE_WARN_MS, COIN_DOSSIER_WARN_BYTES } from "./coin-dossiers.js";

export const URGENT_KINDS = Object.freeze([
  "planner_stale", "open_without_stop", "daily_loss_near", "live_stopped", "recovery_pause",
  "strong_advice", "advice_action", "regie_buy", "regie_sell", "paper_opened", "paper_closed",
  "setup_ready", "paper_published", "setup_retracted", "pattern_review_ready", "pattern_drift",
  "trigger_near", "trigger_hit", "exit_alert", "risk_blocked", "dossier_stale", "dossier_size", "test_alert"
]);
export const ALERT_RETRY_DELAYS_MS = Object.freeze([0, 300, 900]);
const URGENT = new Set(URGENT_KINDS);
const ALERT_STATE_MAX = 160;
const TIMEOUT_MS = 4000;
const PLANNER_STALE_MS = 5 * 60000;
const PAPER_EVENT_WINDOW_MS = 30 * 60000;
const PAPER_CLOSE_LABELS = Object.freeze({ stop: "stop geraakt", target: "doel bereikt",
  timeout: "maximale looptijd", "trend-break": "trend gebroken" });
const ACTIVE_DOSSIER_VERDICTS = new Set(["klaar", "wacht-op-papiercontrole", "technisch-klaar"]);
const ENDED_PAPER_DECISIONS = new Set(["expired", "invalidated", "cancelled"]);
const RETRACT_EVENT_LABELS = Object.freeze({ expired: "verlopen", invalidated: "ongeldig geworden", cancelled: "geannuleerd" });
const DOSSIER_LABELS = Object.freeze({ klaar: "klaar", "wacht-op-papiercontrole": "wacht op papierbot",
  "technisch-klaar": "technisch klaar", wacht: "wacht", geblokkeerd: "geblokkeerd", "geen-data": "geen data" });
const euro = (value) => new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value) || 0);
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const text = (value) => String(value ?? "");

function cleanUrl(value) {
  const url = text(value).trim();
  return /^https:\/\//i.test(url) ? url : "";
}

function cleanNtfyTopic(value) {
  const topic = text(value).trim();
  return /^[A-Za-z0-9_-]{3,64}$/.test(topic) ? topic : "";
}

function cleanNtfyServer(value) {
  return cleanUrl(value).replace(/\/+$/, "") || "https://ntfy.sh";
}

export function alertChannels(env = process.env) {
  return {
    webhook: Boolean(cleanUrl(env?.ALERT_WEBHOOK_URL)),
    email: Boolean(text(env?.RESEND_API_KEY).trim() && text(env?.ALERT_EMAIL_TO).trim() && text(env?.ALERT_EMAIL_FROM).trim()),
    ntfy: Boolean(cleanNtfyTopic(env?.NTFY_TOPIC))
  };
}

function alertRow(item) {
  return { kind: item.kind, tone: item.tone || "neutral", title: text(item.title).slice(0, 160),
    text: text(item.text).slice(0, 360), symbol: item.symbol || null, at: item.at };
}

async function postWebhook(url, alerts, env, fetcher, now) {
  const token = text(env?.ALERT_WEBHOOK_TOKEN).trim();
  const headers = { Accept: "application/json", "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetcher(url, {
    method: "POST", headers, signal: AbortSignal.timeout(TIMEOUT_MS),
    body: JSON.stringify({ source: "crypto-kansen-ai", at: now, alerts })
  });
  if (!response?.ok) throw Error(`webhook_http_${response?.status || 0}`);
}

async function postNtfy(alerts, env, fetcher, now) {
  const topic = cleanNtfyTopic(env?.NTFY_TOPIC);
  const server = cleanNtfyServer(env?.NTFY_SERVER);
  const body = `${alerts.map((item) => `${item.title}\n${item.text}`).join("\n\n")}\n\n${new Date(now).toISOString()}`;
  const urgent = alerts.some((item) => item.kind === "regie_buy" || item.kind === "advice_action" || item.kind === "trigger_hit" || item.kind === "exit_alert" || item.kind === "test_alert");
  const response = await fetcher(`${server}/${encodeURIComponent(topic)}`, {
    method: "POST", signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { "Content-Type": "text/plain; charset=utf-8", "Title": "Crypto Kansen AI", "Priority": urgent ? "high" : "default", "Tags": "bell" },
    body
  });
  if (!response?.ok) throw Error(`ntfy_http_${response?.status || 0}`);
}

async function postEmail(alerts, env, fetcher, now) {
  const key = text(env?.RESEND_API_KEY).trim();
  const to = text(env?.ALERT_EMAIL_TO).split(",").map((row) => row.trim()).filter(Boolean);
  const from = text(env?.ALERT_EMAIL_FROM).trim();
  const subject = alerts.length === 1 && alerts[0].kind === "daily_digest"
    ? "Crypto Kansen AI · dagbericht"
    : alerts.length === 1 && alerts[0].kind === "weekly_report"
      ? "Crypto Kansen AI · weekoverzicht"
      : `Crypto Kansen AI · ${alerts.length} ${alerts.length === 1 ? "melding" : "meldingen"}`;
  const body = alerts.map((item) => `[${item.kind}] ${item.title}\n${item.text}`).join("\n\n");
  const response = await fetcher("https://api.resend.com/emails", {
    method: "POST", signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ from, to, subject, text: `${body}\n\nVerzonden ${new Date(now).toISOString()}.` })
  });
  if (!response?.ok) throw Error(`email_http_${response?.status || 0}`);
}

// Sends urgent alerts immediately and the daily digest as one bundled message.
// Quiet notifications stay in the archive only.
async function withRetry(send, delays, sleep) {
  let attempts = 0, lastError = null;
  for (let index = 0; index < delays.length; index++) {
    if (index > 0 && delays[index] > 0) await sleep(delays[index]);
    attempts += 1;
    try { await send(); return { ok: true, attempts, error: null }; }
    catch (error) { lastError = error; }
  }
  return { ok: false, attempts, error: lastError };
}

export async function deliverAlerts({ items = [], env = process.env, fetcher = fetch, now = Date.now(),
  retryDelaysMs = ALERT_RETRY_DELAYS_MS, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  const channels = alertChannels(env);
  const list = (Array.isArray(items) ? items : []).filter((item) => item && typeof item === "object");
  const relevant = list.filter((item) => URGENT.has(item.kind) || item.kind === "daily_digest" || item.kind === "weekly_report");
  const skipped = list.filter((item) => !relevant.includes(item)).map((item) => item.id || `${item.kind}|${item.at}`);
  if (!channels.webhook && !channels.email && !channels.ntfy) {
    return { channels, sent: [], failed: [], skipped: [...skipped, ...relevant.map((item) => item.id || `${item.kind}|${item.at}`)] };
  }
  if (!relevant.length) return { channels, sent: [], failed: [], skipped };
  const alerts = relevant.map(alertRow);
  const ids = relevant.map((item) => item.id || `${item.kind}|${item.at}`);
  const sent = [], failed = [];
  const delays = Array.isArray(retryDelaysMs) && retryDelaysMs.length
    ? retryDelaysMs.map((ms) => Math.max(0, Number(ms) || 0)) : [0];
  if (channels.webhook) {
    const result = await withRetry(() => postWebhook(cleanUrl(env.ALERT_WEBHOOK_URL), alerts, env, fetcher, now), delays, sleep);
    if (result.ok) sent.push({ channel: "webhook", count: alerts.length, ids, attempts: result.attempts });
    else failed.push({ channel: "webhook", count: alerts.length, ids, attempts: result.attempts,
      error: text(result.error?.message || "webhook_failed").slice(0, 120) });
  }
  if (channels.email) {
    const result = await withRetry(() => postEmail(alerts, env, fetcher, now), delays, sleep);
    if (result.ok) sent.push({ channel: "email", count: alerts.length, ids, attempts: result.attempts });
    else failed.push({ channel: "email", count: alerts.length, ids, attempts: result.attempts,
      error: text(result.error?.message || "email_failed").slice(0, 120) });
  }
  if (channels.ntfy) {
    const result = await withRetry(() => postNtfy(alerts, env, fetcher, now), delays, sleep);
    if (result.ok) sent.push({ channel: "ntfy", count: alerts.length, ids, attempts: result.attempts });
    else failed.push({ channel: "ntfy", count: alerts.length, ids, attempts: result.attempts,
      error: text(result.error?.message || "ntfy_failed").slice(0, 120) });
  }
  return { channels, sent, failed, skipped, retryDelaysMs: delays };
}

function normalizeAlertState(value) {
  const source = value && typeof value === "object" ? value : {};
  const last = {};
  for (const [key, at] of Object.entries(source.last && typeof source.last === "object" ? source.last : {})) {
    if (typeof key === "string" && isNum(Number(at))) last[key] = Number(at);
  }
  return { version: 1, updatedAt: isNum(Number(source.updatedAt)) ? Number(source.updatedAt) : null, last };
}

function plannerStale(state, now) {
  const cadence = state?.cadence;
  if (!cadence || typeof cadence !== "object") return null;
  const lastAt = Number(cadence.lastAt);
  if (!isNum(lastAt) || lastAt <= 0) return null;
  const ageMs = Math.max(0, now - lastAt);
  const stale = ageMs > PLANNER_STALE_MS || (Number.isFinite(cadence.streak) && cadence.streak < 6 && ageMs > 90000);
  if (!stale) return null;
  return { ageMs, reason: cadence.alert?.reason || "scheduler_gaps" };
}

// Pure check of the ledger for urgent events that a minute run can see.
// Dedupe lives in state.alertState, which the caller stores in the ledger.
export function cronAlertItems(state, { env = process.env, now = Date.now(), preferences = null } = {}) {
  const base = normalizeAlertState(state?.alertState);
  const last = { ...base.last };
  const items = [];
  const book = state?.live && typeof state.live === "object" ? state.live : {};
  const cooldownFor = (key) => ({ planner_stale: 60 * 60000, open_without_stop: 60 * 60000, daily_loss_near: 4 * 3600000,
    live_stopped: 30 * 60000, recovery_pause: 2 * 3600000, dossier_stale: 60 * 60000,
    dossier_size: 6 * 3600000, pattern_review_ready: 30 * 24 * 3600000, pattern_drift: 7 * 24 * 3600000 }[key] ?? 30 * 60000);
  const due = (key) => !(isNum(last[key]) && now - last[key] < cooldownFor(key.split("|")[0]));
  const mark = (key) => { last[key] = now; };
  const prefs = preferences ? normalizeAlertPreferences(preferences) : null;
  const allowed = (fields) => !prefs || routeAlert(fields, prefs, { at: fields.at ?? now }).deliver;
  const add = (key, fields) => {
    if (!due(key)) return;
    if (!allowed(fields)) return;
    mark(key);
    items.push({ id: `${key}|${fields.at ?? now}`, ...fields });
  };

  const planner = plannerStale(state, now);
  if (planner) {
    const position = state?.position || book.position;
    add("planner_stale|stil", { kind: "planner_stale", tone: "negative", title: "Minuutplanner staat stil", symbol: null, at: now,
      text: `Laatste vertrouwde oproep is ${Math.max(1, Math.round(planner.ageMs / 60000))} min geleden. Nieuwe instappen zijn geblokkeerd.${position ? " Let op: bij een open positie staat de stop niet op de beurs." : ""}` });
  }

  const stop = book.blocked || book.lastStop || null;
  if (stop && stop.reason && stop.reason !== "manual_stop" && stop.auto !== false) {
    const key = `live_stopped|${Number(stop.at) || 0}|${stop.reason}`;
    const stopFields = { kind: "live_stopped", at: isNum(Number(stop.at)) ? Number(stop.at) : now };
    if (!isNum(base.last[key]) && allowed(stopFields)) {
      last[key] = now;
      items.push({ id: `${key}|${stop.at || now}`, kind: "live_stopped", tone: "negative", title: "Echte handel automatisch gestopt",
        symbol: null, at: stopFields.at,
        text: `Reden: ${stop.reason}. Nieuwe echte orders staan uit. Zet eerst Fictief en daarna opnieuw Actief.` });
    }
  }

  const pauseUntil = Number(book.pauseUntil);
  if (isNum(pauseUntil) && pauseUntil > now) {
    add(`recovery_pause|${pauseUntil}`, { kind: "recovery_pause", tone: "warning", title: "Herstelpauze actief", symbol: null, at: now,
      text: `Nieuwe echte instappen wachten tot ${new Date(pauseUntil).toISOString()} na een automatische stop of verliesreeks.` });
  }

  const caps = liveCaps(env);
  const day = schedulerDay(now);
  const dayPnl = tradeLosses(book, now).dayPnlEur;
  const limit = dailyLossLimitEur(book, caps);
  if (limit !== null && limit > 0 && dayPnl <= -0.8 * limit && dayPnl > -limit) {
    add(`daily_loss_near|${day}`, { kind: "daily_loss_near", tone: "negative", title: "Dagverlies nadert de grens", symbol: null, at: now,
      text: `Vandaag ${euro(dayPnl)} van maximaal ${euro(-limit)} (${Math.round((Math.abs(dayPnl) / limit) * 100)}% van het dagbudget).` });
  }

  const paperBad = unprotectedStopSymbol(state?.position);
  const liveBad = unprotectedStopSymbol(book.position);
  const badSymbol = paperBad || liveBad;
  if (badSymbol) {
    add(`open_without_stop|${badSymbol}`, { kind: "open_without_stop", tone: "negative", title: "Open positie zonder stop", symbol: badSymbol, at: now,
      text: `${badSymbol}/EUR heeft geen geldige stop onder de instap. Controleer de positie; de bot verkoopt niet zonder geldige stop.` });
  }

  const dossierAt = Number(state?.coinDossiers?.updatedAt);
  if (isNum(dossierAt) && dossierAt > 0 && now - dossierAt > COIN_DOSSIER_AGE_WARN_MS) {
    const minutes = Math.max(1, Math.round((now - dossierAt) / 60000));
    add("dossier_stale", { kind: "dossier_stale", tone: "warning", title: "Muntdossiers zijn verouderd", symbol: null, at: now,
      text: `De laatste volledige dossierscan is ${minutes} min geleden. Controleer de planner en de kaarsaanvoer; de paperbot beslist volgens zijn vaste regels.` });
  }
  if (state?.coinDossiers && typeof state.coinDossiers === "object") {
    let bytes = 0;
    try { bytes = JSON.stringify(state.coinDossiers).length; } catch { bytes = 0; }
    if (bytes > COIN_DOSSIER_WARN_BYTES) {
      add("dossier_size", { kind: "dossier_size", tone: "warning", title: "Muntdossiers nemen veel opslag", symbol: null, at: now,
        text: `De dossiers van SNIPER zijn ${Math.round(bytes / 1024)} kB (waarschuwingsgrens ${Math.round(COIN_DOSSIER_WARN_BYTES / 1024)} kB). De opslag blijft begrensd door de automatische opschoning.` });
    }
  }

  const paperEvents = (Array.isArray(state?.events) ? state.events : [])
    .filter((event) => event && typeof event === "object" && isNum(Number(event.at))
      && Number(event.at) <= now && now - Number(event.at) <= PAPER_EVENT_WINDOW_MS)
    .sort((a, b) => Number(a.at) - Number(b.at)).slice(-6);
  for (const event of paperEvents) {
    const symbol = /^[A-Z0-9]{2,15}$/.test(String(event.symbol || "")) ? String(event.symbol) : null;
    if (!symbol) continue;
    const at = Number(event.at);
    if (event.type === "opened") {
      const price = isNum(Number(event.price)) && Number(event.price) > 0
        ? `€${new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 6 }).format(Number(event.price))}` : "onbekende prijs";
      add(`paper_opened|${at}|${symbol}`, { kind: "paper_opened", tone: "warning", title: `Paperbot opende ${symbol}/EUR`,
        symbol, at, text: `Fictieve positie geopend tegen ${price}. De paperbot blijft de enige beslisser; dit is geen echte order.` });
    } else if (event.type === "closed" && isNum(Number(event.net))) {
      const reason = PAPER_CLOSE_LABELS[event.reason] || String(event.reason || "gesloten").slice(0, 30);
      const net = Number(event.net);
      add(`paper_closed|${at}|${symbol}`, { kind: "paper_closed", tone: net > 0 ? "positive" : net < 0 ? "negative" : "neutral",
        title: `Paperbot sloot ${symbol}/EUR`, symbol, at,
        text: `Reden: ${reason}. Netto resultaat ${euro(net)}.` });
    }
  }

  // Dossierstatus: push bij bijna-klare setups, publicatie, intrekken of
  // verlopen. Alleen overgangen na de eerste run; dedupe via alertState.last.
  const dossierItems = state?.coinDossiers?.items && typeof state.coinDossiers.items === "object"
    ? Object.values(state.coinDossiers.items) : [];
  const seenState = Object.keys(base.last).length > 0;
  const pushed = new Set();
  for (const item of dossierItems) {
    const symbol = /^[A-Z0-9]{2,15}$/.test(String(item?.symbol || "")) ? String(item.symbol) : null;
    if (!symbol) continue;
    const verdict = String(item.verdict || "geen-data");
    // normalizeAlertState bewaart alleen numerieke tijden; de vorige status
    // staat daarom in de sleutel zelf, niet in de waarde.
    const prevFor = (prefix) => {
      const suffix = `|${symbol}`;
      const key = Object.keys(base.last).find((row) => row.startsWith(`${prefix}|`) && row.endsWith(suffix));
      return key ? key.slice(prefix.length + 1, -suffix.length) : undefined;
    };
    const prevStatus = prevFor("setup_status"), prevPb = prevFor("setup_pb");
    const pb = item.paperbotLink?.decision || (item.paperbot?.confirmed === true ? "bevestigd" : null);
    if (seenState && prevStatus !== undefined && prevStatus !== verdict) {
      if (ACTIVE_DOSSIER_VERDICTS.has(verdict) && !ACTIVE_DOSSIER_VERDICTS.has(prevStatus)) {
        const label = DOSSIER_LABELS[verdict] || verdict;
        const detail = item.fallback?.used ? ` 5m ontbreekt; lezing uit ${item.fallback.frame}.` : "";
        add(`setup_ready|${symbol}`, { kind: "setup_ready", tone: "positive", symbol, at: now,
          title: `Setup bijna klaar: ${symbol}/EUR (${label})`,
          text: `Het muntdossier ging van ${DOSSIER_LABELS[prevStatus] || prevStatus} naar ${label}.${detail} ${item.readout ? String(item.readout).slice(0, 180) : ""} Alleen observatie; de paperbot beslist.` });
        pushed.add(`setup_ready|${symbol}`);
      } else if (ACTIVE_DOSSIER_VERDICTS.has(prevStatus) && !ACTIVE_DOSSIER_VERDICTS.has(verdict)) {
        add(`setup_retracted|${symbol}`, { kind: "setup_retracted", tone: "warning", symbol, at: now,
          title: `Setup ingetrokken: ${symbol}/EUR (${DOSSIER_LABELS[verdict] || verdict})`,
          text: `Het muntdossier ging van ${DOSSIER_LABELS[prevStatus] || prevStatus} naar ${DOSSIER_LABELS[verdict] || verdict}. ${item.needed?.[0] ? `Nodig: ${item.needed[0]}.` : ""} Alleen observatie; de paperbot beslist.` });
        pushed.add(`setup_retracted|${symbol}`);
      }
    }
    if (seenState && prevPb !== undefined && prevPb !== pb) {
      if (pb === "published" || (item.paperbot?.confirmed === true && prevPb !== "published" && prevPb !== "bevestigd")) {
        add(`paper_published|${symbol}`, { kind: "paper_published", tone: "positive", symbol, at: now,
          title: `Setup gepubliceerd: ${symbol}/EUR`,
          text: `De paperbot publiceerde een koopzone voor ${symbol}/EUR. ${item.plan && isNum(Number(item.plan.entry)) ? `Indicatief instapniveau ${item.plan.entry}. ` : ""}De paperbot blijft de enige beslisser; dit is geen echte order.` });
        pushed.add(`paper_published|${symbol}`);
      } else if (ENDED_PAPER_DECISIONS.has(pb)) {
        add(`setup_retracted|${symbol}`, { kind: "setup_retracted", tone: "warning", symbol, at: now,
          title: `Setup verlopen of ingetrokken: ${symbol}/EUR`,
          text: `De paperbotstatus is ${ENDED_PAPER_DECISIONS.has(pb) ? pb : "beëindigd"}. De paperbot beslist volgens zijn vaste regels; dit is geen echte order.` });
        pushed.add(`setup_retracted|${symbol}`);
      }
    }
    last[`setup_status|${verdict}|${symbol}`] = now;
    last[`setup_pb|${pb || "geen"}|${symbol}`] = now;
  }
  for (const event of paperEvents) {
    const symbol = /^[A-Z0-9]{2,15}$/.test(String(event.symbol || "")) ? String(event.symbol) : null;
    if (!symbol || !["published", "expired", "invalidated", "cancelled"].includes(event.type)) continue;
    const at = Number(event.at), eventKey = `paper_event|${event.type}|${symbol}|${at}`;
    if (base.last[eventKey] !== undefined) continue;
    last[eventKey] = at;
    if (event.type === "published") {
      if (pushed.has(`paper_published|${symbol}`)) continue;
      add(`paper_published|${symbol}`, { kind: "paper_published", tone: "positive", symbol, at,
        title: `Setup gepubliceerd: ${symbol}/EUR`,
        text: `De paperbot publiceerde een koopzone voor ${symbol}/EUR. De paperbot blijft de enige beslisser; dit is geen echte order.` });
      pushed.add(`paper_published|${symbol}`);
    } else {
      if (pushed.has(`setup_retracted|${symbol}`)) continue;
      add(`setup_retracted|${symbol}`, { kind: "setup_retracted", tone: "warning", symbol, at,
        title: `Setup ${RETRACT_EVENT_LABELS[event.type] || "ingetrokken"}: ${symbol}/EUR`,
        text: `De paperbot trok de setup in (${RETRACT_EVENT_LABELS[event.type] || event.type}). De paperbot beslist volgens zijn vaste regels; dit is geen echte order.` });
      pushed.add(`setup_retracted|${symbol}`);
    }
  }

  // Patroonreview: meld eenmalig per patroongroep en patroonversie zodra
  // die de minimumsteekproef en dekkingsdrempel haalt. Alleen observatie.
  const patternReview = state?.research?.setupStudy?.review;
  const topReview = Array.isArray(patternReview?.readyGroups) ? patternReview.readyGroups[0] : null;
  if (patternReview && Number(patternReview.readyCount) > 0 && topReview) {
    const version = String(patternReview.version || "v").slice(0, 24);
    const groupId = String(topReview.id || "groep").slice(0, 80);
    const net = Number.isFinite(topReview.net4hPct) ? `${topReview.net4hPct >= 0 ? "+" : ""}${topReview.net4hPct.toFixed(2)}%` : "onbekend";
    add(`pattern_review_ready|${version}|${groupId}`, { kind: "pattern_review_ready", tone: "neutral",
      title: "Patroonmeting klaar voor review", symbol: null, at: now,
      text: `${patternReview.readyCount} patroongroep(en) hebben minstens 30 metingen en voldoende dekking. Eerste: ${String(topReview.label || groupId).slice(0, 80)} (${Number(topReview.samples) || 0}×, 4u ${net} netto). Alleen observatie; officiële regels blijven ongewijzigd.` });
  }

  // Drift: meld een dalende 7-daagse reeks of zakkende dekking eenmaal per
  // versie en groep. Alleen observatie; officiële regels blijven vast.
  const patternDrift = state?.research?.setupStudy?.review?.drift;
  const topDrift = Array.isArray(patternDrift?.items) ? patternDrift.items[0] : null;
  if (patternDrift && Number(patternDrift.count) > 0 && topDrift) {
    const version = String(state?.research?.setupStudy?.patternVersion || patternReview?.version || "v").slice(0, 24);
    const key = `pattern_drift|${version}|${topDrift.kind || "drift"}|${String(topDrift.id || "groep").slice(0, 80)}`;
    add(key, { kind: "pattern_drift", tone: "warning", title: "Patroonmeting daalt of dekking zakt", symbol: null, at: now,
      text: `Let op: ${String(topDrift.label || topDrift.id || "patroongroep").slice(0, 80)} (${String(topDrift.detail || "").slice(0, 120)}). ${Number(patternDrift.count) || 1} aandachtspunt(en); alleen observeren, officiële regels blijven ongewijzigd.` });
  }

  const weekly = cronWeeklyReportItem(state, { env, now });
  if (weekly && allowed(weekly)) items.push(weekly);

  const kept = Object.entries(last).sort((a, b) => b[1] - a[1]).slice(0, ALERT_STATE_MAX);
  return { items, alertState: { version: 1, updatedAt: items.length ? now : base.updatedAt, last: Object.fromEntries(kept) } };
}

// Used by the minute run. Delivers urgent alerts, updates state.alertState only
// when there was no hard failure, and never throws.
export async function deliverCronAlerts(state, { env = process.env, fetcher = fetch, now = Date.now() } = {}) {
  const original = state && typeof state === "object" ? state : {};
  try {
    const quality = summarizeAlertQuality(original.alertQuality, { notifications: original.notifications, alertDelivery: original.alertDelivery, now });
    const stored = original.alertPreferences || null;
    const preferences = stored || quality.autoMuted.length || quality.deprioritized.length
      ? qualityAdjustedPreferences(stored, quality) : null;
    const { items, alertState } = cronAlertItems(original, { env, now, preferences });
    const delivery = await deliverAlerts({ items, env, fetcher, now });
    const next = { ...original };
    if (items.length && (delivery.sent.length > 0 || delivery.failed.length === 0)) next.alertState = alertState;
    if (items.some((item) => item.kind === "weekly_report") && (delivery.sent.length > 0 || delivery.failed.length === 0)) {
      next.weeklyReportAt = now;
    }
    return { state: next, items, delivery };
  } catch (error) {
    return { state: original, items: [], delivery: { channels: alertChannels(env), sent: [], failed: [{ channel: "internal", error: text(error?.message || "alert_delivery_failed").slice(0, 120) }], skipped: [] } };
  }
}

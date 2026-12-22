// Proefhandel-controle: toetst elke vastgelegde paperbeslissing aan de vaste
// instapregels en aan de latere uitkomst. Alleen-lezen op het papierregister:
// deze module plaatst geen order, muteert geen ledger en verzint geen koersen.
// Resultaat is bedoeld voor de eigenaar, het journaal en de risico-overleggen.
import { EXECUTION_COST_RATE } from "./config.js";

export const PAPER_VALIDATION_VERSION = 1;
export const PAPER_VALIDATION_MAX_ITEMS = 80;

const MAX_EVENTS = 400;
const VALID_EXIT_REASONS = new Set(["stop", "target", "timeout", "trend-break"]);
const STATUSES = new Set(["pending", "open", "closed", "skipped"]);
const OUTCOMES = new Set(["right", "wrong", "open", "unknown"]);
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const num = (value) => {
  if (isNum(value)) return value;
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const positive = (value) => { const n = num(value); return n !== null && n > 0 ? n : null; };
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const clean = (value, max = 240) => {
  const text = typeof value === "string" ? value.trim() : "";
  return text ? text.slice(0, max) : null;
};
const symbolOf = (value) => clean(String(value ?? "").toUpperCase(), 20) || null;

const priceFmt = new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 8 });
const eurFmt = new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pctFmt = new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 1, maximumFractionDigits: 2 });
const price = (value) => isNum(value) ? priceFmt.format(value) : "—";
const eur = (value) => isNum(value) ? eurFmt.format(value) : "—";
const pct = (value, sign = false) => isNum(value) ? `${sign && value > 0 ? "+" : ""}${pctFmt.format(value)}%` : "—";

function outcomeOf(status, net) {
  if (status === "open") return "open";
  if (status === "closed") return isNum(net) ? (net > 0 ? "right" : net < 0 ? "wrong" : "unknown") : "unknown";
  return "unknown";
}

function checksFor({ entry, entryLow, stop, target, allocation, riskReward, coinContext }) {
  const checks = [];
  const dataOk = [entry, stop, target, allocation].every((v) => isNum(v) && v > 0);
  checks.push({
    key: "data", label: "Instapgegevens compleet", ok: dataOk,
    detail: dataOk
      ? `Instap ${price(entry)}, stop ${price(stop)}, doel ${price(target)}, inleg ${eur(allocation)}.`
      : "Instap, stop, doel of inleg ontbreekt of is ongeldig."
  });
  const stopOk = isNum(stop) && isNum(entry) && entry > 0 && stop > 0 && stop < entry;
  checks.push({
    key: "stop", label: "Stop onder instap", ok: stopOk,
    detail: isNum(stop) && isNum(entry) && entry > 0
      ? (stopOk ? `Stop ${price(stop)} ligt onder instap ${price(entry)}.` : `Stop ${price(stop)} ligt niet onder instap ${price(entry)}.`)
      : "Stop of instap ontbreekt."
  });
  const targetOk = isNum(target) && isNum(entry) && entry > 0 && target > entry;
  checks.push({
    key: "target", label: "Doel boven instap", ok: targetOk,
    detail: isNum(target) && isNum(entry) && entry > 0
      ? (targetOk ? `Doel ${price(target)} ligt boven instap ${price(entry)}.` : `Doel ${price(target)} ligt niet boven instap ${price(entry)}.`)
      : "Doel of instap ontbreekt."
  });
  if (isNum(entryLow) && entryLow > 0) {
    const zoneOk = isNum(entry) && entry > 0 && isNum(stop) && stop > 0 && stop < entryLow && entryLow <= entry;
    checks.push({
      key: "entryZone", label: "Koopzone onder instap", ok: zoneOk,
      detail: zoneOk
        ? `Koopzone ${price(entryLow)} ligt tussen stop ${price(stop)} en instap ${price(entry)}.`
        : `Koopzone ${price(entryLow)} past niet tussen stop en instap.`
    });
  }
  const rawRatio = isNum(entry) && isNum(stop) && entry > stop && stop > 0 && isNum(target) && target > entry
    ? (target - entry) / (entry - stop) : null;
  const ratio = isNum(riskReward) ? riskReward : rawRatio;
  const rrOk = isNum(ratio) && ratio >= 2 - 1e-9;
  checks.push({
    key: "riskReward", label: "Risico-rendement minstens 2", ok: rrOk,
    detail: isNum(ratio)
      ? `${isNum(riskReward) ? "Netto risico-rendement" : "Risico-rendement"} ${pctFmt.format(ratio)}${rrOk ? " voldoet aan de eis van 2." : " ligt onder de eis van 2."}`
      : "Risico-rendement kan niet worden berekend."
  });
  if (coinContext?.available) {
    checks.push({
      key: "coinContext", label: "Munt-tijdcontext", ok: coinContext.ok !== false,
      detail: `${coinContext.summary}${coinContext.ok === false ? "; waarschuwing voor een long." : "."}`
    });
  }
  return checks;
}

function firstNum(...values) {
  for (const value of values) { if (isNum(value)) return value; }
  return null;
}

function coinContextFor(coinTime, symbol) {
  if (!coinTime || typeof coinTime !== "object" || !symbol) return null;
  let row = null;
  if (Array.isArray(coinTime.symbols)) {
    row = coinTime.symbols.find((item) => symbolOf(item?.symbol) === symbol) || null;
  } else if (coinTime.symbols && typeof coinTime.symbols === "object") {
    row = coinTime.symbols[symbol] || coinTime.symbols[`${symbol}/EUR`] || null;
  } else if (coinTime[symbol] && typeof coinTime[symbol] === "object") {
    row = coinTime[symbol];
  }
  if (!row || typeof row !== "object") return null;
  const changes = row.changes && typeof row.changes === "object" ? row.changes : row;
  const h1 = firstNum(changes.h1Pct, changes["1h"], changes.h1, changes.oneHourPct, changes.hour1Pct, row.change1hPct);
  const h4 = firstNum(changes.h4Pct, changes["4h"], changes.h4, changes.fourHourPct, changes.hour4Pct, row.change4hPct);
  const h24 = firstNum(changes.h24Pct, changes["24h"], changes.h24, changes.dayPct, row.change24hPct);
  const rawTrend = clean(String(row.trend ?? row.direction ?? row.bias ?? "").toLowerCase(), 24);
  const trend = rawTrend || (isNum(h1) && isNum(h4) && h1 > 0.2 && h4 > 0.2 ? "up"
    : isNum(h1) && isNum(h4) && h1 < -0.2 && h4 < -0.2 ? "down" : "mixed");
  const negative = ["down", "bearish", "dal", "negatief", "risk-off"].some((word) => trend.includes(word))
    || (isNum(h1) && isNum(h4) && h1 <= -0.5 && h4 <= -1);
  const parts = [trend !== "mixed" ? `Trend ${trend}` : "Trend gemengd"];
  if (isNum(h1)) parts.push(`1u ${pct(h1, true)}`);
  if (isNum(h4)) parts.push(`4u ${pct(h4, true)}`);
  if (isNum(h24)) parts.push(`24u ${pct(h24, true)}`);
  if (parts.length === 1) return null;
  return { available: true, trend, change1hPct: round(h1, 2), change4hPct: round(h4, 2),
    change24hPct: round(h24, 2), ok: !negative, summary: parts.join(", ") };
}

function lessonFor(item) {
  if (item.lesson) return item.lesson;
  const failed = (item.checks || []).filter((check) => check.ok === false).map((check) => check.label.toLowerCase());
  if (item.status === "pending") {
    return failed.length ? `Niet alle instapregels kloppen: ${failed.join(", ")}.`
      : "Wacht op de koopzone; de instapregels zijn vooraf gecontroleerd.";
  }
  if (item.status === "open") {
    return failed.length ? `Positie loopt, maar controle vraagt aandacht: ${failed.join(", ")}.`
      : "Positie loopt; stop en doel zijn vastgelegd.";
  }
  if (item.status === "skipped") {
    const reason = item.reason || "overgeslagen";
    if (reason === "expired") return "Koopzone niet binnen de geldigheid geraakt; signaal vervallen.";
    if (reason === "invalidated") return "Signaal ongeldig geworden voordat de koopzone werd geraakt.";
    if (reason === "trial-ended") return "Proefperiode eindigde voordat de koopzone werd geraakt.";
    if (reason === "cancelled") return "Openstaand signaal geannuleerd.";
    return `Paperbot weigerde of sloeg het signaal over: ${reason}.`;
  }
  if (item.status === "closed") {
    const reason = item.reason || "onbekend";
    const netText = isNum(item.net) ? `${eur(item.net)} (${pct(item.netPct, true)})` : "zonder resultaat";
    if (item.followedRules && item.outcome === "right") return `Winst ${netText} via geldige exit (${reason}).`;
    if (item.followedRules && item.outcome === "wrong") return `Verlies ${netText} via ${reason}: vaste exitregel gevolgd, uitkomst onjuist.`;
    if (item.followedRules) return `Afgesloten ${netText} via ${reason}; vaste exitregel gevolgd.`;
    return `Afgesloten ${netText} met exitreden ${reason} buiten de vaste regels; beoordeel de exit.`;
  }
  return null;
}

function cleanCheck(check, index) {
  if (!check || typeof check !== "object") return null;
  return {
    key: clean(check.key, 40) || `check-${index + 1}`,
    label: clean(check.label, 120) || "Controle",
    ok: check.ok === true,
    detail: clean(check.detail, 300) || ""
  };
}

function cleanCoinContext(value) {
  if (!value || typeof value !== "object" || value.available === false) return null;
  const trend = clean(value.trend, 24) || "mixed";
  const summary = clean(value.summary, 200);
  if (!summary) return null;
  return {
    available: true, trend,
    change1hPct: round(num(value.change1hPct), 2),
    change4hPct: round(num(value.change4hPct), 2),
    change24hPct: round(num(value.change24hPct), 2),
    ok: value.ok !== false, summary
  };
}

function cleanItem(item) {
  if (!item || typeof item !== "object") return null;
  const symbol = symbolOf(item.symbol);
  if (!symbol) return null;
  const status = STATUSES.has(item.status) ? item.status : "pending";
  const publishedAt = num(item.publishedAt);
  const openedAt = num(item.openedAt);
  const closedAt = num(item.closedAt);
  const at = num(item.at) ?? (status === "closed" ? closedAt : status === "open" ? openedAt : publishedAt) ?? null;
  const net = num(item.net);
  const allocation = positive(item.allocation);
  const netPct = num(item.netPct) ?? (status === "closed" && allocation && isNum(net) ? round((net / allocation) * 100, 2) : null);
  const reason = clean(item.reason, 160);
  const followedRules = status === "closed" ? (typeof item.followedRules === "boolean" ? item.followedRules : false) : null;
  const outcome = OUTCOMES.has(item.outcome) ? item.outcome : outcomeOf(status, net);
  const checks = (Array.isArray(item.checks) ? item.checks : []).map(cleanCheck).filter(Boolean).slice(0, 10);
  const base = {
    id: clean(item.id, 160) || `${status}|${symbol}|${at ?? "unknown"}`,
    symbol, side: item.side === "sell" ? "sell" : "buy", status, at,
    publishedAt, openedAt, closedAt,
    entry: positive(item.entry), stop: positive(item.stop), target: positive(item.target),
    allocation, units: positive(item.units), net: isNum(net) ? round(net, 4) : null, netPct: round(netPct, 2),
    reason, checks, followedRules, outcome,
    coinContext: cleanCoinContext(item.coinContext),
    lesson: null
  };
  base.lesson = clean(item.lesson, 300) || lessonFor(base);
  return base;
}

export function normalizePaperValidation(value) {
  const source = value && typeof value === "object" ? value : {};
  const seen = new Set();
  const items = [];
  for (const raw of Array.isArray(source.items) ? source.items : []) {
    const item = cleanItem(raw);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
  }
  items.sort((a, b) => (a.at ?? a.publishedAt ?? 0) - (b.at ?? b.publishedAt ?? 0));
  return {
    version: PAPER_VALIDATION_VERSION,
    updatedAt: isNum(source.updatedAt) ? source.updatedAt : null,
    items: items.slice(-PAPER_VALIDATION_MAX_ITEMS)
  };
}

function lastTime(item) {
  return item.closedAt ?? item.at ?? item.openedAt ?? item.publishedAt ?? 0;
}

function matchesClosedAt(item, symbol, at) {
  return item.symbol === symbol && item.status === "closed" && item.closedAt === at;
}

function matchesOpenedAt(item, symbol, at) {
  return item.symbol === symbol && isNum(item.openedAt) && item.openedAt === at;
}

function matchesSkippedAt(item, symbol, at) {
  return item.symbol === symbol && item.status === "skipped" && item.at === at;
}

function publishedFromEvent(event, coinTime = null) {
  const signal = event?.signal && typeof event.signal === "object" ? event.signal : {};
  const symbol = symbolOf(signal.symbol ?? event.symbol);
  if (!symbol) return null;
  const at = num(signal.publishedAt) ?? num(event.at) ?? num(signal.sourceAt);
  const entry = positive(signal.entry), stop = positive(signal.stop), target = positive(signal.target);
  const allocation = positive(signal.allocation);
  const entryLow = positive(signal.entryLow);
  const riskReward = num(signal.netRiskReward);
  const coinContext = coinContextFor(coinTime, symbol);
  const checks = checksFor({ entry, entryLow, stop, target, allocation, riskReward, coinContext });
  const item = {
    id: `pub|${symbol}|${at ?? "unknown"}`, symbol, side: "buy", status: "pending", at,
    publishedAt: at, openedAt: null, closedAt: null,
    entry, stop, target, entryLow, allocation,
    units: positive(signal.units), net: null, netPct: null,
    reason: null, checks, followedRules: null, outcome: "unknown",
    coinContext, lesson: null
  };
  item.lesson = lessonFor(item);
  return item;
}

function applyOpened(item, event, symbol, at) {
  const fill = positive(event.price);
  const units = positive(event.units);
  const entry = fill ?? item.entry;
  const allocation = item.allocation ?? (entry && units ? round(units * entry * (1 + EXECUTION_COST_RATE), 6) : null);
  return {
    ...item, status: "open", at: at ?? item.at, openedAt: at ?? item.openedAt,
    entry: entry ?? item.entry, units: units ?? item.units, allocation: allocation ?? item.allocation,
    net: null, netPct: null, reason: null, closedAt: null, followedRules: null, outcome: "open",
    lesson: null
  };
}

function applyClosed(item, event, symbol, at, coinTime) {
  const entry = positive(event.entry) ?? item.entry;
  const units = positive(event.units) ?? item.units;
  const allocation = positive(event.allocation) ?? item.allocation
    ?? (entry && units ? round(units * entry * (1 + EXECUTION_COST_RATE), 6) : null);
  const net = num(event.net);
  const netPct = allocation && isNum(net) ? round((net / allocation) * 100, 2) : null;
  const reason = clean(event.reason, 160) || "onbekend";
  const followedRules = VALID_EXIT_REASONS.has(reason);
  const base = {
    ...item, status: "closed", at: at ?? item.at, closedAt: at ?? item.closedAt,
    entry, units, allocation, net: isNum(net) ? round(net, 4) : null, netPct,
    reason, followedRules, outcome: outcomeOf("closed", net), lesson: null
  };
  if (!base.coinContext && coinTime) base.coinContext = coinContextFor(coinTime, symbol);
  base.lesson = lessonFor(base);
  return base;
}

function skipReason(event) {
  const explicit = clean(event?.reason, 160);
  if (explicit) return explicit;
  const type = clean(event?.type, 40) || "overgeslagen";
  return type;
}

function appendUnique(items, seen, item) {
  if (!item || seen.has(item.id)) return;
  seen.add(item.id);
  items.push(item);
}

export function updatePaperValidation(previous, { ledger = null, market = null, coinTime = null, now = Date.now() } = {}) {
  const base = normalizePaperValidation(previous);
  const items = base.items.slice();
  const seen = new Set(items.map((item) => item.id));
  const events = Array.isArray(ledger?.events) ? ledger.events.slice(-MAX_EVENTS) : [];
  const coinArg = coinTime || null;

  // Events zijn chronologisch; dezelfde gebeurtenis mag bij een volgende ronde
  // niet nogmaals een nieuw controlepunt maken.
  const ordered = events.map((event, index) => ({ event, index }))
    .filter(({ event }) => event && typeof event === "object")
    .sort((a, b) => ((num(a.event.at) ?? 0) - (num(b.event.at) ?? 0)) || (a.index - b.index));

  for (const { event } of ordered) {
    const type = clean(event.type, 40);
    const at = num(event.at);
    if (type === "published") {
      const item = publishedFromEvent(event, coinArg);
      appendUnique(items, seen, item);
      continue;
    }
    if (type === "opened") {
      const symbol = symbolOf(event.symbol);
      if (!symbol) continue;
      if (items.some((item) => matchesOpenedAt(item, symbol, at))) continue;
      const target = [...items].reverse().find((item) => item.symbol === symbol && item.status === "pending");
      if (target) {
        target.status = "open"; target.at = at ?? target.at; target.openedAt = at;
        target.entry = positive(event.price) ?? target.entry;
        target.units = positive(event.units) ?? target.units;
        target.outcome = "open"; target.lesson = null; target.lesson = lessonFor(target);
      } else {
        const fill = positive(event.price), units = positive(event.units);
        const allocation = fill && units ? round(units * fill * (1 + EXECUTION_COST_RATE), 6) : null;
        const item = {
          id: `open|${symbol}|${at ?? "unknown"}`, symbol, side: "buy", status: "open", at,
          publishedAt: null, openedAt: at, closedAt: null, entry: fill, stop: null, target: null,
          allocation, units, net: null, netPct: null, reason: null, checks: [], followedRules: null,
          outcome: "open", coinContext: coinContextFor(coinArg, symbol), lesson: null
        };
        item.lesson = lessonFor(item);
        appendUnique(items, seen, item);
      }
      continue;
    }
    if (type === "closed") {
      const symbol = symbolOf(event.symbol);
      if (!symbol) continue;
      if (items.some((item) => matchesClosedAt(item, symbol, at))) continue;
      const target = [...items].reverse().find((item) => item.symbol === symbol && item.status === "open")
        || [...items].reverse().find((item) => item.symbol === symbol && item.status === "pending");
      if (target) {
        const updated = applyClosed(target, event, symbol, at, coinArg);
        const index = items.indexOf(target);
        items[index] = updated;
      } else {
        const entry = positive(event.entry), units = positive(event.units);
        const allocation = positive(event.allocation) ?? (entry && units ? round(units * entry * (1 + EXECUTION_COST_RATE), 6) : null);
        const net = num(event.net);
        const reason = clean(event.reason, 160) || "onbekend";
        const followedRules = VALID_EXIT_REASONS.has(reason);
        const item = cleanItem({
          id: `close|${symbol}|${at ?? "unknown"}`, symbol, side: "buy", status: "closed", at,
          publishedAt: num(event.publishedAt), openedAt: num(event.openedAt), closedAt: at,
          entry, stop: null, target: null, allocation, units, net,
          netPct: allocation && isNum(net) ? round((net / allocation) * 100, 2) : null,
          reason, checks: [], followedRules, outcome: outcomeOf("closed", net),
          coinContext: coinContextFor(coinArg, symbol), lesson: null
        });
        appendUnique(items, seen, item);
      }
      continue;
    }
    if (type === "expired" || type === "invalidated" || type === "signal-rejected" || type === "cancelled") {
      const symbol = symbolOf(event.symbol);
      if (!symbol) continue;
      if (items.some((item) => matchesSkippedAt(item, symbol, at))) continue;
      const target = [...items].reverse().find((item) => item.symbol === symbol && item.status === "pending");
      const reason = skipReason(event);
      if (target) {
        target.status = "skipped"; target.at = at ?? target.at; target.reason = reason;
        target.outcome = "unknown"; target.lesson = null;
        target.lesson = lessonFor(target);
      } else {
        const item = {
          id: `skip|${type}|${symbol}|${at ?? "unknown"}`, symbol, side: "buy", status: "skipped", at,
          publishedAt: num(event.publishedAt), openedAt: null, closedAt: null,
          entry: positive(event.price ?? event.quote?.ask), stop: null, target: null,
          allocation: null, units: null, net: null, netPct: null, reason, checks: [],
          followedRules: null, outcome: "unknown", coinContext: null, lesson: null
        };
        item.lesson = lessonFor(item);
        appendUnique(items, seen, item);
      }
    }
  }

  // Een lopende paperpositie is altijd zichtbaar, ook als de gebeurtenislijst
  // inmiddels is ingekort of als de positie uit een ouder register komt.
  const position = ledger?.position && typeof ledger.position === "object" ? ledger.position : null;
  if (position) {
    const symbol = symbolOf(position.symbol);
    if (symbol) {
      const openedAt = num(position.openedAt);
      const coinContext = coinContextFor(coinArg, symbol);
      let target = [...items].reverse().find((item) => item.symbol === symbol && item.status === "open"
        && (openedAt === null || item.openedAt === openedAt))
        || [...items].reverse().find((item) => item.symbol === symbol && item.status === "pending");
      if (!target) {
        target = [...items].reverse().find((item) => item.symbol === symbol && item.status === "open");
      }
      if (target) {
        if (target.status === "pending" || (openedAt !== null && target.openedAt === null)) {
          target.status = "open"; target.openedAt = openedAt ?? target.openedAt;
        }
        target.entry = positive(position.entry) ?? target.entry;
        target.stop = positive(position.stop) ?? target.stop;
        target.target = positive(position.target) ?? target.target;
        target.allocation = positive(position.allocation) ?? target.allocation;
        target.units = positive(position.units) ?? target.units;
        target.at = openedAt ?? target.at;
        if (!target.checks.length) {
          target.checks = checksFor({
            entry: target.entry, entryLow: positive(position.entryLow), stop: target.stop, target: target.target,
            allocation: target.allocation, riskReward: num(position.netRiskReward), coinContext: target.coinContext || coinContext
          });
        }
        target.outcome = "open"; target.lesson = null; target.lesson = lessonFor(target);
      } else {
        const entry = positive(position.entry), stop = positive(position.stop), tgt = positive(position.target);
        const allocation = positive(position.allocation), units = positive(position.units);
        const context = coinContext;
        const item = {
          id: `pos|${symbol}|${openedAt ?? "unknown"}`, symbol, side: "buy", status: "open", at: openedAt,
          publishedAt: num(position.publishedAt), openedAt, closedAt: null,
          entry, stop, target: tgt, allocation, units, net: null, netPct: null, reason: null,
          checks: checksFor({ entry, entryLow: positive(position.entryLow), stop, target: tgt, allocation,
            riskReward: num(position.netRiskReward), coinContext: context }),
          followedRules: null, outcome: "open", coinContext: context, lesson: null
        };
        item.lesson = lessonFor(item);
        appendUnique(items, seen, item);
      }
    }
  }

  // Een wachtend papiersignaal zonder published-gebeurtenis krijgt ook een
  // controlepunt, zodat de proefcontrole meteen vanaf de eerste ronde start.
  const pending = ledger?.pending && typeof ledger.pending === "object" ? ledger.pending : null;
  if (pending && !position) {
    const symbol = symbolOf(pending.symbol);
    if (symbol && !items.some((item) => item.symbol === symbol && (item.status === "pending" || item.status === "open"))) {
      const at = num(pending.publishedAt);
      const coinContext = coinContextFor(coinArg, symbol);
      const item = cleanItem({
        id: `pub|${symbol}|${at ?? "unknown"}`, symbol, side: "buy", status: "pending", at,
        publishedAt: at, openedAt: null, closedAt: null,
        entry: positive(pending.entry), stop: positive(pending.stop), target: positive(pending.target),
        allocation: positive(pending.allocation), units: positive(pending.units),
        checks: checksFor({ entry: positive(pending.entry), entryLow: positive(pending.entryLow),
          stop: positive(pending.stop), target: positive(pending.target), allocation: positive(pending.allocation),
          riskReward: num(pending.netRiskReward), coinContext }),
        coinContext, lesson: null
      });
      appendUnique(items, seen, item);
    }
  }

  items.sort((a, b) => lastTime(a) - lastTime(b) || String(a.id).localeCompare(String(b.id)));
  return {
    version: PAPER_VALIDATION_VERSION,
    updatedAt: isNum(now) ? now : Date.now(),
    items: items.slice(-PAPER_VALIDATION_MAX_ITEMS)
  };
}

export function summarizePaperValidation(value, { now = Date.now() } = {}) {
  const base = normalizePaperValidation(value);
  const items = base.items;
  const closed = items.filter((item) => item.status === "closed");
  const wins = closed.filter((item) => isNum(item.net) && item.net > 0).length;
  const losses = closed.filter((item) => isNum(item.net) && item.net < 0).length;
  const decided = wins + losses;
  const winRatePct = decided ? round((wins / decided) * 100, 1) : null;
  const netValues = closed.map((item) => item.net).filter(isNum);
  const netEur = netValues.length ? round(netValues.reduce((sum, value) => sum + value, 0), 2) : 0;
  const pctValues = closed.map((item) => item.netPct).filter(isNum);
  const avgNetPct = pctValues.length ? round(pctValues.reduce((sum, value) => sum + value, 0) / pctValues.length, 2) : null;
  const ruleKnown = closed.filter((item) => typeof item.followedRules === "boolean");
  const ruleGood = ruleKnown.filter((item) => item.followedRules === true).length;
  const followedRulesPct = ruleKnown.length ? round((ruleGood / ruleKnown.length) * 100, 1) : null;
  const allChecks = items.flatMap((item) => item.checks || []);
  const passed = allChecks.filter((check) => check.ok === true).length;
  const failed = allChecks.filter((check) => check.ok === false).length;
  const rightCount = closed.filter((item) => item.outcome === "right").length;
  const wrongCount = closed.filter((item) => item.outcome === "wrong").length;

  const lessons = [];
  for (const item of [...items].reverse()) {
    if (item.lesson && !lessons.includes(item.lesson)) lessons.push(item.lesson);
    if (lessons.length >= 6) break;
  }
  if (!lessons.length) {
    lessons.push("Nog geen proefbeslissingen vastgelegd; de controle start bij de eerste publicatie.");
  }
  if (failed > 0) {
    const text = "Minstens één gecontroleerde paperbeslissing voldeed niet aan alle vaste instapregels.";
    if (!lessons.includes(text)) lessons.unshift(text);
  }
  if (closed.length >= 3 && isNum(followedRulesPct) && followedRulesPct < 100) {
    const text = "Niet elke afgesloten trade verliep via een vaste exitregel; beoordeel de afwijkingen.";
    if (!lessons.includes(text)) lessons.unshift(text);
  }

  const counts = {
    pending: items.filter((item) => item.status === "pending").length,
    open: items.filter((item) => item.status === "open").length,
    closed: closed.length,
    skipped: items.filter((item) => item.status === "skipped").length
  };
  const stats = {
    total: items.length, pending: counts.pending, open: counts.open, closed: counts.closed, skipped: counts.skipped,
    wins, losses, winRatePct, avgNetPct, netEur, followedRulesPct, rightCount, wrongCount
  };
  const verdict = !items.length ? "geen_data"
    : (failed > 0 || (closed.length > 0 && isNum(followedRulesPct) && followedRulesPct < 100)) ? "aandacht"
      : (closed.length >= 5 && isNum(winRatePct) && winRatePct >= 50 && (followedRulesPct ?? 100) >= 90) ? "op_koers"
        : "meten";

  let summary;
  if (!items.length) {
    summary = "Nog geen paperbeslissingen om te controleren.";
  } else {
    const parts = [`Proefhandel: ${items.length} beslissingen gecontroleerd (${counts.closed} afgesloten, ${counts.open} open, ${counts.pending} wachtend, ${counts.skipped} overgeslagen)`];
    if (closed.length) {
      parts.push(`${wins} goed / ${losses} fout${isNum(winRatePct) ? ` (${pctFmt.format(winRatePct)}% winst)` : ""}`);
      if (isNum(followedRulesPct)) parts.push(`${pctFmt.format(followedRulesPct)}% volgens vaste exitregels`);
      parts.push(`netto ${eur(netEur)}`);
    }
    if (failed > 0) parts.push(`${failed} controle${failed === 1 ? "" : "s"} niet gehaald`);
    summary = `${parts.join("; ")}.`;
  }

  const latest = [...items].sort((a, b) => lastTime(b) - lastTime(a))
    .slice(0, 20)
    .map((item) => ({ ...item }));
  return {
    items: latest, stats, lessons, checks: { passed, failed }, summary, verdict, generatedAt: isNum(now) ? now : Date.now(),
    note: "Proefcontrole toetst alleen vastgelegde paperbeslissingen en latere paperresultaten; er worden geen koersen of resultaten verzonnen en er gaat geen echte order uit."
  };
}

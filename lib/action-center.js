// Actiecentrum: bundelt alleen zaken die nu aandacht vragen uit bestaande
// deskdata. Alleen-lezen prioritering, geen order en geen wijziging van state.
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const positive = (value) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 };

function minutesLeft(at, now) {
  return Number.isFinite(at) && at > now ? Math.max(1, Math.ceil((at - now) / 60000)) : null;
}

function shortText(value, limit = 180) {
  return String(value ?? "").trim().slice(0, limit);
}

export function buildActionCenter({ portfolio = null, trading = null, ledger = null, dataTrust = null,
  priceTriggers = null, orderJournal = null, liveDryRun = null, planner = null, notifications = null, now = Date.now() } = {}) {
  const liveBook = ledger?.live && typeof ledger.live === "object" ? ledger.live : {};
  const livePosition = trading?.position || liveBook.position || null;
  const paperPosition = portfolio?.position || null;
  const pending = portfolio?.pending || null;
  const pendingOrder = liveBook.pendingOrder || trading?.pendingOrder || null;
  const stopOrder = liveBook.stopOrder || trading?.stopOrder || null;
  const items = [];
  const seen = new Set();
  const add = (item) => {
    if (!item?.id || seen.has(item.id)) return;
    seen.add(item.id);
    const at = isNum(Number(item.at)) ? Number(item.at) : null;
    items.push({ priority: 3, severity: "info", source: "desk", actionLabel: "Bekijk", target: "positions",
      ...item, at, ageMinutes: at !== null ? Math.max(0, Math.round((now - at) / 60000)) : null });
  };

  const blocked = trading?.blocked || liveBook.blocked || null;
  if (blocked) {
    add({ id: "live-blocked", priority: 1, severity: "critical", source: "live", at: blocked.at,
      title: "Livehandel gestopt", detail: `Reden: ${shortText(blocked.reason || "onbekend", 100)}. Zet de schakelaar pas weer aan na controle.`,
      actionLabel: "Bekijk modus", target: "risk" });
  }
  const pauseUntil = positive(trading?.pauseUntil) ?? positive(liveBook.pauseUntil);
  if (pauseUntil && pauseUntil > now) {
    add({ id: "live-pause", priority: 2, severity: "warning", source: "live", at: pauseUntil - 24 * 3600000,
      title: "Herstelpauze actief", detail: `Nieuwe live-instappen zijn gepauzeerd; nog ongeveer ${minutesLeft(pauseUntil, now) || 1} minuten.`,
      actionLabel: "Bekijk risico", target: "risk" });
  }
  if (livePosition && !stopOrder) {
    add({ id: "live-stop-missing", priority: 1, severity: "critical", source: "live", at: livePosition.openedAt || null,
      title: "Open live-positie zonder stop", symbol: livePosition.symbol || null,
      detail: `${livePosition.symbol || "Positie"}/EUR is gevolgd, maar er is geen beschermende stoporder bekend. Controleer Bitvavo of herstel de order.`,
      actionLabel: "Naar handel", target: "trades" });
  }
  if (pendingOrder && (pendingOrder.uncertain === true || !pendingOrder.orderId)) {
    add({ id: "live-order-uncertain", priority: 1, severity: "critical", source: "order", at: pendingOrder.createdAt || pendingOrder.at || null,
      symbol: pendingOrder.symbol || null,
      title: "Orderuitkomst onzeker", detail: `${pendingOrder.side === "sell" ? "Verkoop" : "Koop"}order zonder bevestigd order-id. Er wordt niets dubbel verstuurd; gebruik Order herstellen.`,
      actionLabel: "Order herstellen", target: "order" });
  }
  const journalCounts = orderJournal?.counts || {};
  const journalQuarantined = Number(journalCounts.quarantined) || 0;
  if (orderJournal?.blocked || journalQuarantined > 0) {
    const reasons = Array.isArray(orderJournal?.blockingReasons) ? orderJournal.blockingReasons : [];
    const first = orderJournal?.quarantined?.[0];
    add({ id: "order-journal-quarantine", priority: 1, severity: "critical", source: "order", at: first?.quarantinedAt || first?.at || null,
      symbol: first?.symbol || null, title: "Orderquarantaine",
      detail: reasons.length ? shortText(reasons[0], 160) : `${journalQuarantined} onzekere order(s) blokkeren nieuwe orders tot herstel.`,
      actionLabel: "Bekijk orderjournaal", target: "order" });
  }
  const plannerVerdict = planner?.verdict || null;
  const plannerActive = Boolean(paperPosition || pending || livePosition);
  if (plannerVerdict && plannerVerdict !== "healthy") {
    const severe = ["late", "stopped", "no_delivery"].includes(plannerVerdict);
    const label = { late: "te laat", stopped: "gestopt", no_delivery: "nog geen oproepen", rebuilding: "herbouwt de zes controles" }[plannerVerdict] || plannerVerdict;
    add({ id: "planner-unhealthy", priority: plannerActive && severe ? 1 : plannerActive ? 2 : 3,
      severity: plannerActive && severe ? "critical" : plannerActive ? "warning" : "info", source: "planner", at: planner?.lastAt || null,
      title: "Minuutplanner niet gezond", detail: `Status: ${label}.${plannerActive ? " Een open positie of koopzone wacht op tijdige controles." : " Controleer de planner voordat een positie opent."}`,
      actionLabel: "Bekijk systeem", target: "risk" });
  } else if (ledger?.cadence?.ready === false && plannerActive) {
    add({ id: "planner-not-ready", priority: 2, severity: "warning", source: "planner", at: ledger?.cadence?.lastAt || null,
      title: "Minuutplanner nog niet klaar", detail: "Er zijn nog niet genoeg vertrouwde minuutoproepen; nieuwe fictieve instappen wachten.",
      actionLabel: "Bekijk systeem", target: "risk" });
  }
  if (dataTrust?.status === "block") {
    add({ id: "datatrust-block", priority: 1, severity: "critical", source: "data", at: dataTrust.checkedAt || null,
      title: "Datapoort blokkeert nieuwe instappen", detail: shortText(dataTrust.summary || "Broncontrole geeft een blokkade; verkopen blijven mogelijk.", 160),
      actionLabel: "Bekijk datapoort", target: "safety" });
  } else if (dataTrust?.status === "warn") {
    add({ id: "datatrust-warn", priority: 2, severity: "warning", source: "data", at: dataTrust.checkedAt || null,
      symbol: dataTrust.symbol || null, title: "Datapoort waarschuwt", detail: shortText(dataTrust.summary || "Broncontrole vraagt aandacht.", 160),
      actionLabel: "Bekijk datapoort", target: "safety" });
  }
  if (paperPosition) {
    const entry = Number(paperPosition.entry), stop = Number(paperPosition.stop);
    if (!(stop > 0) || !(entry > 0) || stop >= entry) {
      add({ id: "paper-stop-invalid", priority: 1, severity: "critical", source: "paper", at: paperPosition.openedAt || null,
        symbol: paperPosition.symbol || null, title: "Open positie zonder geldige stop",
        detail: `${paperPosition.symbol || "Positie"}/EUR heeft geen stop onder de instap; het verlies is niet begrensd.`,
        actionLabel: "Bekijk positie", target: "positions" });
    }
  }
  if (pending) {
    const entry = Number(pending.entry), stop = Number(pending.stop), expiresAt = Number(pending.expiresAt);
    if (!(stop > 0) || !(entry > 0) || stop >= entry) {
      add({ id: "pending-stop-invalid", priority: 2, severity: "warning", source: "paper", at: pending.publishedAt || null,
        symbol: pending.symbol || null, title: "Koopzone zonder geldige stop",
        detail: `${pending.symbol || "Koopzone"}/EUR heeft een ongeldige stop; controleer de paperbotregels.`,
        actionLabel: "Bekijk positie", target: "positions" });
    }
    if (Number.isFinite(expiresAt)) {
      if (expiresAt <= now) {
        add({ id: "pending-expired", priority: 2, severity: "warning", source: "paper", at: expiresAt,
          symbol: pending.symbol || null, title: "Koopzone verlopen",
          detail: `De papieren koopzone in ${pending.symbol || "deze markt"}/EUR is verlopen en wacht op opruimen door de minuutcontrole.`,
          actionLabel: "Bekijk positie", target: "positions" });
      } else if (expiresAt - now <= 10 * 60000) {
        add({ id: "pending-expiring", priority: 3, severity: "info", source: "paper", at: expiresAt,
          symbol: pending.symbol || null, title: "Koopzone verloopt bijna",
          detail: `${pending.symbol || "Koopzone"}/EUR verloopt over ongeveer ${minutesLeft(expiresAt, now)} minuten.`,
          actionLabel: "Bekijk positie", target: "positions" });
      }
    }
  }
  const triggerItems = Array.isArray(priceTriggers?.items) ? priceTriggers.items : [];
  const near = triggerItems.filter((item) => item?.near === true || ["in-zone", "in_zone", "triggered", "verkoop-bij-stop", "verkoop-bij-doel"].includes(item?.status));
  if (near.length) {
    const symbols = [...new Set(near.map((item) => item.symbol).filter(Boolean))].slice(0, 3);
    add({ id: "triggers-near", priority: 2, severity: "warning", source: "trigger", at: now,
      title: "Prijstrigger nadert", detail: `${near.length} papieren trigger(s) dicht bij of in de zone${symbols.length ? `: ${symbols.join(", ")}` : ""}.`,
      actionLabel: "Bekijk advies", target: "advice" });
  } else if (Number(priceTriggers?.nearCount) > 0) {
    add({ id: "triggers-near-count", priority: 3, severity: "info", source: "trigger", at: now,
      title: "Prijstrigger nadert", detail: `${Number(priceTriggers.nearCount)} papieren trigger(s) naderen de koers.`,
      actionLabel: "Bekijk advies", target: "advice" });
  }
  const budget = trading?.budget || null;
  if (budget) {
    for (const [key, label] of [["day", "Dagverlies"], ["week", "Weekverlies"], ["total", "Totaalverlies"]]) {
      const row = budget[key];
      if (!row) continue;
      if (row.hit) {
        add({ id: `budget-hit-${key}`, priority: 1, severity: "critical", source: "risk", at: now,
          title: `${label}plafond bereikt`, detail: `${label} heeft het plafond geraakt; nieuwe live-instappen staan uit. Verkopen blijven mogelijk.`,
          actionLabel: "Bekijk risico", target: "risk" });
      } else if (isNum(Number(row.remainingEur)) && isNum(Number(row.limitEur)) && Number(row.limitEur) > 0 &&
        Number(row.remainingEur) / Number(row.limitEur) <= 0.2) {
        add({ id: `budget-low-${key}`, priority: 2, severity: "warning", source: "risk", at: now,
          title: "Verliesruimte bijna op", detail: `${label}: nog €${Number(row.remainingEur).toFixed(2)} van €${Number(row.limitEur).toFixed(2)} over.`,
          actionLabel: "Bekijk risico", target: "risk" });
      }
    }
  }
  const dryLast = liveDryRun?.last || liveDryRun || null;
  if (dryLast && typeof dryLast === "object") {
    if (dryLast.status === "blocked") {
      const codes = (dryLast.blockers || []).map((row) => row.code || row).filter(Boolean);
      const severe = codes.some((code) => /order|quarantine|stop|sell|journal/.test(String(code)));
      add({ id: "dryrun-blocked", priority: severe ? 1 : 2, severity: severe ? "critical" : "warning", source: "dryrun", at: dryLast.at || null,
        symbol: dryLast.symbol || null, title: "Dry-run ziet blokkade",
        detail: shortText((dryLast.blockers || [])[0]?.message || `Dry-run status: geblokkeerd${codes.length ? ` (${codes.slice(0, 3).join(", ")})` : ""}.`, 160),
        actionLabel: "Bekijk orderlaag", target: "order" });
    } else if (["ready", "would_buy", "would_sell"].includes(dryLast.status) && dryLast.orderPreview) {
      add({ id: "dryrun-ready", priority: 3, severity: "info", source: "dryrun", at: dryLast.at || null,
        symbol: dryLast.symbol || null, title: "Dry-run: ordervoorstel klaar",
        detail: shortText(dryLast.orderPreview.summary || `${dryLast.action || "ordervoorstel"} voor ${dryLast.symbol || "markt"} staat klaar; er is niets verstuurd.`, 160),
        actionLabel: "Bekijk orderlaag", target: "order" });
    }
  }
  items.sort((a, b) => a.priority - b.priority || SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
    (b.ageMinutes ?? -1) - (a.ageMinutes ?? -1) || a.id.localeCompare(b.id));
  const capped = items.slice(0, 12);
  const counts = { critical: 0, warning: 0, info: 0 };
  for (const item of capped) counts[item.severity] += 1;
  const summary = capped.length ? `${capped.length} actie${capped.length === 1 ? "" : "s"} nodig` : "Geen acties nodig; de desk is rustig.";
  return { items: capped, counts, summary, generatedAt: now, readOnly: true,
    note: "Alleen-lezen prioritering van bestaande signalen. Meldingen en acties worden niet aangepast en er wordt geen order verstuurd." };
}

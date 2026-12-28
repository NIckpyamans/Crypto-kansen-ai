// Controlelijst per scan: data, datagaten, leeftijd, spread en meldingslatentie.
// Puur rekenwerk op bestaande scan- en meldingsgegevens; plaats geen order en
// wijzigt geen officiële paperbotregel.
import { MAX_SPREAD_PCT } from "./config.js";
import { COIN_DOSSIER_STALE_MS } from "./coin-dossiers.js";

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const pct = (value) => isNum(value) ? `${new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)}%` : "—";

function row(key, label, status, value, detail) {
  return { key, label, status, value: String(value ?? "—"), detail: String(detail ?? "") };
}

export function buildScanChecklist({ market = {}, state = {}, now = Date.now(), alertItems = [], delivery = null } = {}) {
  const at = isNum(Number(now)) ? Number(now) : Date.now();
  const health = market.health && typeof market.health === "object" ? market.health : {};
  const checkedAt = Number(health.checkedAt ?? health.completedAt ?? state.lastCheck?.checkedAt
    ?? health.fetchedAt ?? health.tickerAt);
  const ageMs = isNum(checkedAt) && checkedAt > 0 ? Math.max(0, at - checkedAt) : null;
  const checklistAt = Number(state.scanChecklist?.at ?? state.lastCheck?.completedAt ?? checkedAt);
  const dossierAt = Number(market.coinDossiers?.updatedAt ?? state.coinDossiers?.updatedAt);
  const dossierAgeMs = isNum(dossierAt) && dossierAt > 0 ? Math.max(0, at - dossierAt) : null;
  const failedFrames = Array.isArray(health.failedFrames) ? health.failedFrames : [];
  const failedFrameCount = failedFrames.length || Math.max(0, Number(health.failedFrames) || 0)
    || Math.max(0, Number(health.failedCandles) || 0);
  const dossierList = Array.isArray(market.coinDossiers?.items) ? market.coinDossiers.items
    : market.coinDossiers?.items && typeof market.coinDossiers.items === "object" ? Object.values(market.coinDossiers.items) : [];
  const gaps = market.coinDossiers?.dataGaps || {
    gapCount: dossierList.filter((item) => item?.dataQuality?.status === "datagat").length,
    noDataCount: dossierList.filter((item) => item?.dataQuality?.status === "geen-data").length,
    symbols: dossierList.filter((item) => item?.dataQuality && item.dataQuality.status !== "compleet").map((item) => item.symbol).slice(0, 8)
  };
  const gapCount = Math.max(0, Number(gaps.gapCount) || 0);
  const noDataCount = Math.max(0, Number(gaps.noDataCount) || 0);
  const gapSymbols = Array.isArray(gaps.symbols) ? gaps.symbols.slice(0, 8) : [];
  const selected = market.selectedMarket || null;
  const selectedSpread = Number(selected?.spreadPct);
  const rows = Array.isArray(market.universeMarkets) ? market.universeMarkets : [];
  const wide = rows.filter((item) => isNum(Number(item?.spreadPct)) && Number(item.spreadPct) > MAX_SPREAD_PCT).length;
  const quote = market.quotes instanceof Map ? market.quotes.get("BTC") : market.quotes?.BTC;
  const quoteAt = Number(quote?.at ?? quote?.timestamp);
  const quoteAgeMs = isNum(quoteAt) && quoteAt > 0 ? Math.max(0, at - quoteAt) : null;

  const hasCronHealth = typeof health.ok === "boolean";
  const hasDeskHealth = typeof health.tickersOk === "boolean";
  const dataOk = hasCronHealth ? health.ok : hasDeskHealth
    ? health.tickersOk && health.marketsOk !== false && health.candlesOk !== false : null;
  const dataStatus = dataOk === false ? "fail" : dataOk === true && health.entryReady !== false ? "ok" : "warn";
  const dataValue = dataOk === null ? "onbekend" : dataOk ? (health.entryReady === false ? "in orde · wacht" : "in orde") : "gestoord";
  const dataDetail = [
    health.scanMode ? `scan ${health.scanMode}` : hasDeskHealth ? "deskdata live" : null,
    health.entryReady === true ? "instapcontrole klaar" : health.entryReady === false ? "instapcontrole wacht" : null,
    health.sourceFallback ? `terugvalbron ${health.sourceFallback}` : null,
    Array.isArray(health.entryBlockers) && health.entryBlockers.length ? `blokkades: ${health.entryBlockers.join(", ")}` : null,
    hasDeskHealth ? `${Number(health.scanned) || 0} tickers · orderboek ${health.orderBookOk ? "ok" : "aandacht"} · trades ${health.tradesOk ? "ok" : "aandacht"}` : null
  ].filter(Boolean).join(" · ");

  const gapStatus = failedFrameCount > 0 || noDataCount > 0 ? "fail" : gapCount > 0 ? "warn" : "ok";
  const gapDetail = [
    gapCount ? `${gapCount} munt(en) met datagat` : "geen datagaten in de dossiers",
    noDataCount ? `${noDataCount} zonder kaarsen` : null,
    failedFrameCount ? `${failedFrameCount} kaarsreeks(en) mislukt of ontbrekend` : null,
    gapSymbols.length ? `bij ${gapSymbols.join(", ")}` : null
  ].filter(Boolean).join(" · ");

  const ageStatus = ageMs === null ? "warn" : ageMs > 15 * 60000 || (dossierAgeMs !== null && dossierAgeMs > COIN_DOSSIER_STALE_MS) ? "fail"
    : ageMs > 6 * 60000 || quoteAgeMs !== null && quoteAgeMs > 2 * 60000 ? "warn" : "ok";
  const ageDetail = ageMs === null ? "geen scanleeftijd bekend"
    : `scan ${Math.max(0, Math.round(ageMs / 1000))} s oud${dossierAgeMs !== null ? ` · dossiers ${Math.max(0, Math.round(dossierAgeMs / 60000))} min oud` : ""}${quoteAgeMs !== null ? ` · BTC-koers ${Math.max(0, Math.round(quoteAgeMs / 1000))} s oud` : ""}`;

  const spreadStatus = isNum(selectedSpread) && selectedSpread > 1 ? "fail"
    : isNum(selectedSpread) && selectedSpread > MAX_SPREAD_PCT || wide > 0 ? "warn" : "ok";
  const spreadDetail = `${selected?.symbol || state.selected || "geen markt"} spread ${pct(isNum(selectedSpread) ? selectedSpread : null)} · ${wide} van ${rows.length} markten boven ${MAX_SPREAD_PCT}%`;

  const items = Array.isArray(alertItems) ? alertItems.filter(Boolean) : [];
  const sent = Array.isArray(delivery?.sent) ? delivery.sent : [];
  const failed = Array.isArray(delivery?.failed) ? delivery.failed : [];
  const channels = delivery?.channels || {};
  const configured = Boolean(channels.webhook || channels.email || channels.ntfy);
  const times = items.map((item) => Number(item.at)).filter(Number.isFinite);
  const oldest = times.length ? Math.min(...times) : null;
  const latencyMs = oldest !== null ? Math.max(0, at - oldest) : null;
  const deliveryStatus = failed.length > 0 ? "fail" : !configured ? (items.length ? "warn" : "info")
    : items.length && sent.length === 0 ? "warn" : "ok";
  const deliveryDetail = [
    `${items.length} melding(en) deze ronde`,
    configured ? `kanalen: ${["webhook", "email", "ntfy"].filter((key) => channels[key]).join(", ")}` : "geen extern kanaal ingesteld (archief alleen)",
    sent.length ? `verzonden ${sent.length}` : null,
    failed.length ? `mislukt ${failed.length}` : null,
    latencyMs !== null ? `oudste melding ${Math.max(0, Math.round(latencyMs / 1000))} s` : "geen melding open"
  ].filter(Boolean).join(" · ");

  const checks = [
    row("data", "Data & bronnen", dataStatus, dataValue, dataDetail || "Geen gezondheidsstatus ontvangen."),
    row("gaps", "Datagaten", gapStatus, gapCount + noDataCount + failedFrameCount === 0 ? "geen" : `${gapCount + noDataCount} munt(en) · ${failedFrameCount} reeks(en)`, gapDetail),
    row("age", "Leeftijd scan & koers", ageStatus, ageMs === null ? "—" : `${Math.max(0, Math.round(ageMs / 1000))} s`, ageDetail),
    row("spread", "Spread", spreadStatus, isNum(selectedSpread) ? pct(selectedSpread) : "—", spreadDetail),
    row("delivery", "Meldingen & latentie", deliveryStatus, latencyMs === null ? (configured ? "geen nieuwe" : "archief") : `${Math.max(0, Math.round(latencyMs / 1000))} s`, deliveryDetail)
  ];
  const warnings = checks.filter((check) => check.status === "warn" || check.status === "fail")
    .map((check) => `${check.label}: ${check.detail || check.value}`);
  const failCount = checks.filter((check) => check.status === "fail").length;
  return {
    version: 1, at: checklistAt && isNum(checklistAt) && checklistAt > 0 ? checklistAt : at, checkedAt: at,
    ok: failCount === 0 && checks.every((check) => check.status !== "warn"),
    status: failCount > 0 ? "fail" : warnings.length ? "warn" : "ok",
    checks, warnings, failCount,
    counts: { dataGaps: gapCount + noDataCount, failedFrames: failedFrameCount, wideSpreads: wide,
      alerts: items.length, sent: sent.length, failed: failed.length, latencyMs },
    latencyMs, ageMs, dossierAgeMs, quoteAgeMs,
    note: "Controlelijst per scan: data, gaten, leeftijd, spread en meldingslatentie. Alleen observatie; de paperbot beslist."
  };
}

export function summarizeScanChecklist(value) {
  if (!value || typeof value !== "object") return buildScanChecklist({});
  return value;
}

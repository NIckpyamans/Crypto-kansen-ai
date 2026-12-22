// Veilige herstelwizard: stelt alleen een controlelijst en veilige stappen op
// voor vastgelopen orders en ontbrekende stops. De module verstuurt nooit een
// order en hergebruikt alleen bestaande, bevestigde eigenaarsacties. Alleen de
// papierstop kan lokaal worden hersteld; live data blijft ongemoeid.
import { isTerminalJournalStatus, normalizeOrderJournal, staleUnresolvedOrders } from "./order-state-machine.js";

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const positive = (value) => isNum(Number(value)) && Number(value) > 0 ? Number(value) : null;
const round = (value, digits = 8) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const floor = (value, digits = 8) => isNum(value) ? Math.floor(value * 10 ** digits) / 10 ** digits : null;
const symbolOf = (value) => String(value ?? "").trim().toUpperCase().slice(0, 15);

function paperPositionOf(ledger) {
  const position = ledger?.position;
  if (!position || typeof position !== "object") return null;
  const symbol = symbolOf(position.symbol);
  if (!symbol) return null;
  return { ...position, symbol };
}

function livePositionsOf({ live = null, portfolio = null }) {
  const found = [];
  const fromLive = live?.position;
  if (fromLive && typeof fromLive === "object" && symbolOf(fromLive.symbol)) found.push(fromLive);
  for (const row of Array.isArray(portfolio?.positions) ? portfolio.positions : []) {
    if (row?.source === "live" && symbolOf(row.symbol) && !found.some((item) => symbolOf(item.symbol) === symbolOf(row.symbol))) {
      found.push(row);
    }
  }
  return found;
}

function paperStopInvalid(position, price = null) {
  const entry = positive(position?.entry);
  const stop = positive(position?.stop);
  if (stop === null) return true;
  if (entry !== null && stop >= entry) return true;
  if (isNum(price) && price > 0 && stop >= price) return true;
  return false;
}

function liveStopInvalid(position, live, portfolio) {
  const entry = positive(position?.entry);
  const stop = positive(position?.stop);
  if (stop === null) return true;
  if (entry !== null && stop >= entry) return true;
  if (position?.stopMissing === true) return true;
  if (position?.source === "live") return false;
  const stopOrder = live?.stopOrder;
  return !stopOrder || !String(stopOrder.orderId ?? "").trim();
}

export function buildRecoveryWizard({ ledger = null, orderJournal = null, portfolio = null, live = null, now = Date.now() } = {}) {
  const at = isNum(now) ? now : Date.now();
  const journal = normalizeOrderJournal(orderJournal);
  const items = [];
  const seenOrders = new Set();
  const counts = { critical: 0, warning: 0, info: 0 };
  const add = (item) => {
    if (counts[item.severity] !== undefined) counts[item.severity] += 1;
    items.push(item);
  };

  // Vastgelopen of onzekere orders. Een onzekere order wordt nooit opnieuw
  // verstuurd; de eigenaar controleert eerst de beurs en bevestigt daarna.
  for (const order of journal.orders) {
    if (isTerminalJournalStatus(order.status) || order.resolvedAt !== null) continue;
    const stuck = order.quarantined || ["uncertain", "quarantined", "unknown"].includes(order.status);
    if (!stuck) continue;
    seenOrders.add(order.key);
    const symbol = symbolOf(order.symbol) || null;
    const reason = order.quarantineReason || (order.status === "unknown" ? "onbekende uitkomst" : "onzekere uitkomst");
    add({
      id: `order:${order.key}`, kind: "order", severity: "critical", symbol,
      title: `Order vastgelopen: ${order.type || "order"} ${symbol || order.market || order.key}`,
      detail: `Status ${order.status}${reason ? ` — ${reason}` : ""}. Nieuwe orders zijn geblokkeerd zolang deze order niet is opgelost.`,
      steps: [
        "Controleer de order eerst in het orderjournaal en op de beurs; vertrouw alleen een bevestigde beursstatus.",
        "Herhaal een onzekere order nooit automatisch of met dezelfde idempotentiesleutel.",
        "Gebruik daarna de bevestigde actie 'ORDER HERSTELEN' of rond de order handmatig af op de beurs.",
        symbol ? `Controleer daarna of ${symbol}/EUR geen open positie of ontbrekende stop heeft.` : "Controleer daarna of er geen open positie of ontbrekende stop is."
      ],
      actions: [
        { type: "recover_order", label: "Herstel order (bevestiging)", orderKey: order.key, symbol: symbol || undefined, needsPhrase: true, safe: true }
      ],
      blocked: true, reason
    });
  }

  // Oude intenties of verzonden orders zonder bevestiging.
  for (const order of staleUnresolvedOrders(journal, { book: live || {}, now: at })) {
    if (seenOrders.has(order.key)) continue;
    seenOrders.add(order.key);
    const symbol = symbolOf(order.symbol) || null;
    const ageMs = at - (order.createdAt ?? order.at ?? at);
    const reason = `geen bevestiging sinds ${Math.max(0, Math.round(ageMs / 60000))} min`;
    add({
      id: `stale:${order.key}`, kind: "order", severity: "warning", symbol,
      title: `Openstaande order-intentie: ${order.type || "order"} ${symbol || order.market || order.key}`,
      detail: `Status ${order.status} — ${reason}. De order blokkeert nieuwe orders tot de uitkomst is gecontroleerd.`,
      steps: [
        "Controleer op de beurs of de order bestaat en (deels) is gevuld.",
        "Bevestig geen uitvoering zonder beursbewijs; herhaal de order nooit automatisch.",
        "Gebruik 'ORDER HERSTELEN' om de beursstatus op te halen en de order af te sluiten."
      ],
      actions: [
        { type: "recover_order", label: "Controleer en herstel (bevestiging)", orderKey: order.key, symbol: symbol || undefined, needsPhrase: true, safe: true }
      ],
      blocked: true, reason
    });
  }

  // Livepositie zonder geldige beschermende stop. De wizard plaatst zelf geen
  // stoporder; de eigenaar stopt de livehandel of kiest de nooduitstap.
  for (const raw of livePositionsOf({ live, portfolio })) {
    const symbol = symbolOf(raw.symbol);
    if (!symbol || !(positive(raw.units) > 0)) continue;
    if (!liveStopInvalid(raw, live, portfolio)) continue;
    const stop = positive(raw.stop);
    add({
      id: `live-stop:${symbol}`, kind: "stop", severity: "critical", symbol,
      title: `Livepositie ${symbol}/EUR zonder bevestigde beschermende stop`,
      detail: stop === null ? "De stop ontbreekt of is ongeldig; de livehandel hoort hierdoor gestopt te zijn." : "De stop ligt niet onder de instap of is niet als stoporder bevestigd.",
      steps: [
        "Controleer op de beurs of de positie open is en of er een stoporder actief is.",
        "Stop de livehandel (ga naar papier); dit kan altijd met één klik en is nooit geblokkeerd.",
        "Kies alleen bij een bevestigde open positie de nooduitstap met de bevestigingszin; de wizard plaatst zelf geen order."
      ],
      actions: [
        { type: "stop_live", label: "Stop livehandel", symbol, needsPhrase: false, safe: true },
        { type: "emergency_exit", label: "Nooduitstap (bevestiging)", symbol, needsPhrase: true, safe: true }
      ],
      blocked: true, reason: "stop_missing"
    });
  }

  // Papierpositie zonder geldige stop: lokaal en veilig te herstellen.
  const paper = paperPositionOf(ledger);
  if (paper && positive(paper.units) > 0 && paperStopInvalid(paper)) {
    add({
      id: `paper-stop:${paper.symbol}`, kind: "paper_stop", severity: "critical", symbol: paper.symbol,
      title: `Papierpositie ${paper.symbol}/EUR mist een geldige stop`,
      detail: "Zonder stop onder de instap kan de paperbot het verlies niet automatisch begrenzen.",
      steps: [
        "Controleer de actuele biedkoers van de paperpositie.",
        "Herstel de papierstop lokaal; de stop komt strikt onder de instap en de huidige koers en het doel blijft ongewijzigd.",
        "Er wordt hierbij geen echte order geplaatst en live data blijft onaangeroerd."
      ],
      actions: [
        { type: "paper_protect_stop", label: "Herstel papierstop", symbol: paper.symbol, needsPhrase: false, safe: true }
      ],
      blocked: true, reason: "paper_stop_missing"
    });
  }

  const critical = counts.critical, warning = counts.warning;
  const needed = critical + warning > 0;
  const summary = !needed
    ? "Geen herstel nodig: geen vastgelopen orders en geen ontbrekende stops."
    : `${critical} kritiek${critical === 1 ? "" : "e"} en ${warning} aandachtspunt${warning === 1 ? "" : "en"} voor herstel.`;
  return {
    needed, counts, summary, items,
    note: "Veilige herstelwizard: alleen-lezen advies plus een lokale papierstop. Onzekere orders worden nooit automatisch opnieuw verstuurd; live herstel en nooduitstap vragen de vaste bevestigingszin."
  };
}

// Herstel lokaal een ontbrekende of ongeldige stop op de papierpositie. De
// functie muteert het invoerregister niet en raakt uitsluitend papierdata aan.
export function paperProtectStop(ledger, { symbol = null, price = null, now = Date.now(), stopPct = 0.009 } = {}) {
  const position = paperPositionOf(ledger);
  if (!position) return { changed: false, ledger, position: null, reason: "no_position" };
  const wanted = symbolOf(symbol);
  if (wanted && wanted !== position.symbol) return { changed: false, ledger, position, reason: "symbol_mismatch" };
  const mark = positive(price);
  if (mark === null) return { changed: false, ledger, position, reason: "price_unavailable" };
  if (positive(position.units) === null) return { changed: false, ledger, position, reason: "no_units" };
  const entry = positive(position.entry);
  if (entry === null) return { changed: false, ledger, position, reason: "entry_unavailable" };
  if (!paperStopInvalid(position, mark)) return { changed: false, ledger, position, reason: "stop_already_valid" };
  const pct = isNum(Number(stopPct)) && Number(stopPct) > 0 && Number(stopPct) <= 0.5 ? Number(stopPct) : 0.009;
  const base = Math.min(mark, entry);
  let stop = floor(base * (1 - pct), 8);
  if (!(stop > 0) || stop >= mark || stop >= entry) stop = floor(base * (1 - pct / 2), 8);
  if (!(stop > 0) || stop >= mark || stop >= entry) return { changed: false, ledger, position, reason: "stop_calculation_failed" };
  const nextLedger = structuredClone(ledger);
  const nextPosition = { ...nextLedger.position, stop };
  nextLedger.position = nextPosition;
  if (Array.isArray(nextLedger.events)) {
    nextLedger.events = [...nextLedger.events, {
      type: "stop-repaired", at: isNum(now) ? now : Date.now(), symbol: position.symbol,
      stop, price: mark, source: "recovery_wizard", previousStop: positive(position.stop)
    }];
  }
  return { changed: true, ledger: nextLedger, position: nextPosition, reason: "stop_repaired" };
}

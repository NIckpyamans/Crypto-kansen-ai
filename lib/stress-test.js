// Stresstest voor een open positie of openstaande kooporder. Laat zien wat een
// koerssprong door de stop, een planneruitval of een verdubbelde spread kost.
// Alleen rekenwerk: dit plaatst geen order en wijzigt geen positie.
const FEE = 0.0025;
const round = (value, digits = 2) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const positive = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
};
const priceOf = (quote, fallback = null) => positive(quote?.bid) ?? positive(quote?.mid) ?? positive(quote?.price) ?? positive(fallback);

function spreadFrom({ quote, orderBook }) {
  const direct = Number(quote?.spreadPct ?? orderBook?.spreadPct);
  if (Number.isFinite(direct) && direct >= 0) return direct;
  const bid = positive(quote?.bid), ask = positive(quote?.ask);
  return bid && ask && ask >= bid ? ((ask - bid) / ((ask + bid) / 2)) * 100 : null;
}

function gapLoss({ valueNow, units, mark, gapPct }) {
  const proceeds = units * mark * (1 - gapPct) * (1 - FEE);
  const loss = Math.max(0, valueNow - proceeds);
  return { lossEur: round(loss), lossPct: valueNow > 0 ? round((loss / valueNow) * 100, 2) : null };
}

export function stressTestPosition({ position = null, pending = null, quote = null, orderBook = null,
  stopOrder = null, live = false, now = Date.now() } = {}) {
  const empty = { available: false, kind: null, symbol: position?.symbol || pending?.symbol || null, scenarios: [],
    plannedStopLossEur: null, worstLossEur: null, updatedAt: now,
    note: "Geen open positie of kooporder om te stressen." };

  if (position && Number(position.units) > 0 && Number(position.entry) > 0) {
    const mark = priceOf(quote, position.entry);
    const units = Number(position.units);
    const valueNow = units * mark;
    const stop = positive(position.stop);
    const plannedStopLossEur = stop && stop < mark ? round(Math.max(0, valueNow - units * stop * (1 - FEE))) : 0;
    const gap5 = gapLoss({ valueNow, units, mark, gapPct: 0.05 });
    const gap10 = gapLoss({ valueNow, units, mark, gapPct: 0.10 });
    const protectedByStop = Boolean(live && stopOrder);
    const outageLoss = protectedByStop ? Math.max(0, gap5.lossEur - plannedStopLossEur) : gap5.lossEur;
    const spreadPct = spreadFrom({ quote, orderBook });
    const scenarios = [
      { key: "gap5", label: "Koerssprong -5% door de stop", lossEur: gap5.lossEur, lossPct: gap5.lossPct,
        detail: `Verkoop op ${round(mark * 0.95, 4)} in plaats van de stop ${stop ?? "—"}.` },
      { key: "gap10", label: "Koerssprong -10% door de stop", lossEur: gap10.lossEur, lossPct: gap10.lossPct,
        detail: `Verkoop op ${round(mark * 0.90, 4)}; een gat onder de stop kan veel meer kosten dan gepland.` },
      { key: "planner_outage", label: "Planner 15–60 min uit (koers -5%)", lossEur: round(outageLoss),
        lossPct: valueNow > 0 ? round((outageLoss / valueNow) * 100, 2) : null,
        detail: protectedByStop
          ? "De beursstop beschermt ook als de planner uitvalt; alleen het gat onder de stop blijft risico."
          : live
            ? "Geen beursstop bekend: bij planneruitval loopt het volledige verlies van -5% door."
            : "Papier gebruikt de minuutplanner als stop; zonder planner loopt de koers door tot -5%." }
    ];
    if (spreadPct !== null) {
      const extra = valueNow * (spreadPct / 100);
      scenarios.push({ key: "spread_x2", label: "Spread verdubbelt", lossEur: round(extra),
        lossPct: valueNow > 0 ? round((extra / valueNow) * 100, 2) : null,
        detail: `Extra kosten bij spread ${round(spreadPct, 2)}% in plaats van de helft daarvan.` });
    }
    const worstLossEur = round(Math.max(...scenarios.map((row) => Number(row.lossEur) || 0)));
    return { available: true, kind: "position", symbol: position.symbol || null, mark: round(mark, 8),
      valueNow: round(valueNow), plannedStopLossEur, worstLossEur, scenarios, updatedAt: now,
      protectedByStop, spreadPct: round(spreadPct, 3),
      note: "Geschatte verliezen in euro op de huidige positiewaarde, inclusief 0,25% verkoopkosten. Een koerssprong kan erger uitvallen dan de stop." };
  }

  const allocation = positive(pending?.allocation);
  const entry = positive(pending?.entry);
  if (allocation && entry) {
    const units = allocation / (entry * (1 + FEE));
    const stop = positive(pending?.stop);
    const plannedStopLossEur = stop && stop < entry ? round(Math.max(0, allocation - units * stop * (1 - FEE))) : 0;
    const gap5 = gapLoss({ valueNow: allocation, units, mark: entry, gapPct: 0.05 });
    const gap10 = gapLoss({ valueNow: allocation, units, mark: entry, gapPct: 0.10 });
    const protectedByStop = Boolean(live && stopOrder);
    const outageLoss = protectedByStop ? Math.max(0, gap5.lossEur - plannedStopLossEur) : gap5.lossEur;
    const spreadPct = spreadFrom({ quote, orderBook });
    const scenarios = [
      { key: "gap5", label: "Order vult en koers valt direct -5%", lossEur: gap5.lossEur, lossPct: gap5.lossPct,
        detail: `Gerekend vanaf instap ${round(entry, 4)} met ${round(allocation)} inleg.` },
      { key: "gap10", label: "Order vult en koers valt direct -10%", lossEur: gap10.lossEur, lossPct: gap10.lossPct,
        detail: "Een gat onder de stop kan meer kosten dan de geplande stop." },
      { key: "planner_outage", label: "Planner 15–60 min uit (koers -5%)", lossEur: round(outageLoss),
        lossPct: allocation > 0 ? round((outageLoss / allocation) * 100, 2) : null,
        detail: protectedByStop ? "De beursstop begrenst het verlies boven de stop."
          : "Zonder beursstop of planner loopt het verlies door tot -5% of meer." }
    ];
    if (spreadPct !== null) {
      const extra = allocation * (spreadPct / 100);
      scenarios.push({ key: "spread_x2", label: "Spread verdubbelt", lossEur: round(extra),
        lossPct: allocation > 0 ? round((extra / allocation) * 100, 2) : null,
        detail: `Extra kosten bij spread ${round(spreadPct, 2)}%.` });
    }
    return { available: true, kind: "pending", symbol: pending.symbol || null, mark: round(entry, 8),
      valueNow: round(allocation), plannedStopLossEur, worstLossEur: round(Math.max(...scenarios.map((row) => Number(row.lossEur) || 0))),
      scenarios, updatedAt: now, protectedByStop, spreadPct: round(spreadPct, 3),
      note: "Geschatte verliezen als de kooporder vult en de koers daarna direct daalt, inclusief kosten. Geen voorspelling en geen order." };
  }
  return empty;
}

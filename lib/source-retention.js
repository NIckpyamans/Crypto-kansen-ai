// Automatische opschoning van bronhistorie vóór elke schrijfactie naar Redis.
// De papierkern (state, orders, posities) blijft ongemoeid; alleen lange
// bronlijsten met journaal, meldingen, adviezen en proefportefeuilles worden
// begrensd zodat de opslag niet langzaam volloopt.
export const SOURCE_RETENTION = Object.freeze({
  "agent-journal": Object.freeze({ entries: 240 }),
  "agent-track-record": Object.freeze({ pending: 120, resolved: 120 }),
  "agent-notifications": Object.freeze({ items: 120 }),
  "agent-advice": Object.freeze({ points: 60 }),
  "advice-scoreboard": Object.freeze({ pending: 120, recent: 12 }),
  "advice-disagreements": Object.freeze({ pending: 80, resolved: 60 }),
  "regie-portfolio": Object.freeze({ trades: 100, actions: 60 }),
  "order-journal": Object.freeze({ orders: 200 }),
  "advice-passports": Object.freeze({ items: 80 }),
  "advice-stability": Object.freeze({ changes: 120 })
});

function cloneShallow(value) {
  if (Array.isArray(value)) return [...value];
  if (value && typeof value === "object") return { ...value };
  return value;
}

// Geeft een nieuwe waarde terug met begrensde lijsten en hoeveel items zijn
// verwijderd. Onbekende sleutels of kleine lijsten blijven exact gelijk.
export function pruneSourceValue(key, value) {
  const limits = SOURCE_RETENTION[key];
  if (!limits || !value || typeof value !== "object" || Array.isArray(value)) return { value, removed: 0 };
  let next = null;
  let removed = 0;
  for (const [field, max] of Object.entries(limits)) {
    const list = value[field];
    if (!Array.isArray(list) || list.length <= max) continue;
    if (!next) next = { ...value };
    removed += list.length - max;
    next[field] = list.slice(-max);
  }
  return { value: next || value, removed };
}

export function retentionSummary() {
  return Object.entries(SOURCE_RETENTION).map(([key, fields]) => ({
    key, fields: Object.entries(fields).map(([field, max]) => ({ field, max }))
  }));
}

export { cloneShallow };

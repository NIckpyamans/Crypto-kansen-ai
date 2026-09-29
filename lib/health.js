const FRAMES = ["fiveMinute", "fifteenMinute", "oneHour", "fourHour", "oneDay"];

export function classifyMarketHealth({ coreReady, tracked = {}, quotes = {}, trackedSymbols = [], shortlist = [] }) {
  const criticalSymbols = [...new Set(["BTC", ...trackedSymbols.filter(Boolean)])];
  const candidateSymbols = [...new Set(shortlist.map(candidate => candidate.symbol))];
  const unavailable = symbol => !tracked[symbol]?.technical?.available || !quotes[symbol];
  const missingCritical = criticalSymbols.filter(unavailable);
  const missingCandidates = candidateSymbols.filter(unavailable);
  const failedFrames = Object.entries(tracked).flatMap(([symbol, item]) => FRAMES.flatMap(interval => {
    const frame = item.technical?.[interval];
    if (frame?.available !== false) return [];
    return [{ symbol, interval, reason: frame.reason || "unavailable", count: frame.count ?? null,
      closedAt: frame.closedAt ?? null, error: frame.error || null }];
  }));
  return {
    ok: Boolean(coreReady && missingCritical.length === 0),
    entryReady: Boolean(coreReady),
    missingCritical,
    candidateCoverage: { checked: candidateSymbols.length, unavailable: missingCandidates },
    failedFrames
  };
}

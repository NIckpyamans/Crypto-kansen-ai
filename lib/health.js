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
  const symbols = Object.fromEntries([...new Set([...criticalSymbols, ...candidateSymbols, ...Object.keys(tracked)])].map((symbol) => {
    const missingTechnical = !tracked[symbol]?.technical?.available;
    const missingQuote = !quotes[symbol];
    const failed = failedFrames.filter((row) => row.symbol === symbol);
    const usable = !missingTechnical && !missingQuote;
    const reasons = [missingTechnical ? "technical_unavailable" : null, missingQuote ? "quote_unavailable" : null,
      ...failed.map((row) => `${row.interval}:${row.reason}`)].filter(Boolean);
    return [symbol, { symbol, usable, critical: criticalSymbols.includes(symbol),
      candidate: candidateSymbols.includes(symbol), failedFrames: failed.length, reasons }];
  }));
  return {
    ok: Boolean(coreReady && missingCritical.length === 0),
    entryReady: Boolean(coreReady),
    missingCritical,
    candidateCoverage: { checked: candidateSymbols.length, unavailable: missingCandidates },
    symbols,
    nonCriticalIssues: Object.values(symbols).filter((row) => !row.critical && (!row.usable || row.failedFrames > 0)).map((row) => row.symbol),
    failedFrames
  };
}

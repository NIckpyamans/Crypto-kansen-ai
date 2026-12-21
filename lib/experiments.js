// Research experiment journal from "Build J.A.R.V.I.S. for Algo Trading": every
// research run is appended, the trial counter never resets, and the luck bar
// (the best Sharpe expected from that many attempts with no skill) rises with
// it. A file on disk, no state machine and no orders.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { expectedMaxSharpe } from "./hidden-math.js";

export const JOURNAL_VERSION = 1;
export const MAX_EXPERIMENTS = 200;

export function emptyJournal() {
  return { version: JOURNAL_VERSION, updatedAt: null, trialsTotal: 0, experiments: [] };
}

export function loadJournal(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || parsed.version !== JOURNAL_VERSION || !Array.isArray(parsed.experiments)) return emptyJournal();
    return {
      version: JOURNAL_VERSION,
      updatedAt: parsed.updatedAt || null,
      trialsTotal: Number.isFinite(parsed.trialsTotal) && parsed.trialsTotal >= 0 ? parsed.trialsTotal : 0,
      experiments: parsed.experiments.slice(-MAX_EXPERIMENTS)
    };
  } catch {
    return emptyJournal();
  }
}

// The report is fixed before a run starts, so planned trials are added up front
// to set the luck bar. People who run more tests must clear a higher bar.
export function recordExperiment(report, { file, at = new Date() } = {}) {
  const journal = loadJournal(file);
  const funnel = report.funnel || {};
  const trialsTotal = journal.trialsTotal + (funnel.evaluated || 0);
  const entry = {
    id: `${at.toISOString().slice(0, 19)}Z`,
    generatedAt: report.generatedAt || at.toISOString(),
    strategySpace: report.strategySpace || null,
    candidates: funnel.candidates || 0,
    evaluated: funnel.evaluated || 0,
    passedInSampleFilters: funnel.passedInSampleFilters || 0,
    finalists: (funnel.kept || 0) + (funnel.review || 0) + (funnel.rejected || 0),
    kept: funnel.kept || 0,
    review: funnel.review || 0,
    rejected: funnel.rejected || 0,
    trialsTotal,
    luckBar: Math.round(expectedMaxSharpe(trialsTotal) * 1e4) / 1e4,
    policyHash: report.settings?.policyHash || null,
    harnessHash: report.harness?.hash || null,
    harnessChanged: report.harness?.changed === true
  };
  const next = {
    version: JOURNAL_VERSION,
    updatedAt: at.toISOString(),
    trialsTotal,
    fingerprint: journalFingerprint({ experiments: [...journal.experiments, entry].slice(-MAX_EXPERIMENTS) }),
    experiments: [...journal.experiments, entry].slice(-MAX_EXPERIMENTS)
  };
  if (file) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(next));
  }
  return { journal: next, entry };
}

export const luckBarFor = (trialsTotal) => Math.round(expectedMaxSharpe(trialsTotal) * 1e4) / 1e4;

// Fingerprint of the journal rows (Self-Improving Bot): a daily report can pin
// the journal so a later edit of an old row no longer matches.
export function journalFingerprint(journal) {
  return createHash("sha256").update(JSON.stringify(journal?.experiments || [])).digest("hex");
}

// Holdout vault (Strategy Research Engine book): the last part of the data may be
// examined only once per strategy. The store maps strategyId to the numbers of
// that first look; later runs reuse them instead of looking again.
export const HOLDOUT_VERSION = 1;
export function loadHoldout(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || parsed.version !== HOLDOUT_VERSION || !parsed.looked || typeof parsed.looked !== "object") return { version: HOLDOUT_VERSION, updatedAt: null, looked: {} };
    return { version: HOLDOUT_VERSION, updatedAt: parsed.updatedAt || null, looked: parsed.looked };
  } catch {
    return { version: HOLDOUT_VERSION, updatedAt: null, looked: {} };
  }
}
export function saveHoldout(file, store, at = new Date()) {
  const next = { version: HOLDOUT_VERSION, updatedAt: at.toISOString(), looked: store.looked || {} };
  if (file) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(next));
  }
  return next;
}

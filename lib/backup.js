// Dagelijkse reservekopie en terugzetproef van het papierregister en de
// REGIE-proefportefeuille. De kopie is alleen-lezen data; de proef herstelt de
// kopie in het geheugen en controleert bedragen, posities en tellingen. Er
// wordt nooit automatisch iets teruggezet in productie.
import { createHash } from "node:crypto";
import { normalizeRegiePortfolio } from "./regie-portfolio.js";

export const BACKUP_VERSION = 1;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function backupDigest(value) {
  return createHash("sha256").update(stable(value)).digest("hex");
}

function ledgerSummary(ledger) {
  if (!ledger || typeof ledger !== "object") return null;
  const events = Array.isArray(ledger.events) ? ledger.events : [];
  return {
    initialCash: isNum(Number(ledger.initialCash)) ? round(Number(ledger.initialCash), 2) : null,
    cash: isNum(Number(ledger.cash)) ? round(Number(ledger.cash), 2) : null,
    realized: isNum(Number(ledger.realized)) ? round(Number(ledger.realized), 2) : null,
    wins: Math.max(0, Math.floor(Number(ledger.wins) || 0)),
    losses: Math.max(0, Math.floor(Number(ledger.losses) || 0)),
    events: events.length,
    closedTrades: events.filter((event) => event?.type === "closed").length,
    position: ledger.position?.symbol ? String(ledger.position.symbol) : null,
    pending: ledger.pending?.symbol ? String(ledger.pending.symbol) : null
  };
}

function regieSummary(portfolio) {
  const clean = normalizeRegiePortfolio(portfolio);
  return {
    initialCash: round(clean.initialCash, 2), cash: round(clean.cash, 2), realized: round(clean.realized, 2),
    wins: clean.wins, losses: clean.losses, trades: clean.trades.length,
    positions: clean.positions.map((position) => position.symbol), updatedAt: clean.updatedAt
  };
}

export function buildBackup({ ledger = null, regiePortfolio = null, now = Date.now() } = {}) {
  const at = isNum(now) ? now : Date.now();
  const body = { version: BACKUP_VERSION, source: "crypto-kansen-ai", at,
    ledger: ledger && typeof ledger === "object" ? ledger : null,
    regiePortfolio: regiePortfolio && typeof regiePortfolio === "object" ? regiePortfolio : null };
  return { ...body, digest: backupDigest({ ledger: body.ledger, regiePortfolio: body.regiePortfolio }) };
}

// Terugzetproef: decodeert een kopie, normaliseert beide registers en
// controleert dat de kerncijfers gelijk blijven. Geeft alleen een rapport terug.
export function verifyBackup(snapshot, { now = Date.now() } = {}) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
  const source = snapshot && typeof snapshot === "object" ? snapshot : null;
  add("snapshot", Boolean(source), source ? "kopie gelezen" : "kopie ontbreekt of is geen object");
  if (!source) return { ok: false, at: now, checks, restored: null, note: "Geen geldige reservekopie." };
  add("version", source.version === BACKUP_VERSION, `versie ${source.version ?? "onbekend"}`);
  const ledger = source.ledger && typeof source.ledger === "object" ? source.ledger : null;
  const regie = source.regiePortfolio && typeof source.regiePortfolio === "object" ? source.regiePortfolio : null;
  add("registers", Boolean(ledger && regie), ledger && regie ? "register en REGIE aanwezig" : "register of REGIE ontbreekt");
  const digest = source.digest ? backupDigest({ ledger: source.ledger ?? null, regiePortfolio: source.regiePortfolio ?? null }) : null;
  add("digest", Boolean(source.digest && digest === source.digest), source.digest ? "sha256 controle" : "geen digest");
  const ledgerOk = Boolean(ledger && isNum(Number(ledger.initialCash)) && Number(ledger.initialCash) > 0 &&
    isNum(Number(ledger.cash)) && Number(ledger.cash) >= 0 && Array.isArray(ledger.events));
  add("ledger", ledgerOk, ledgerOk ? "bedragen en boekingen geldig" : "register mist geldige bedragen of boekingen");
  let restored = null;
  if (ledgerOk && regie) {
    try {
      const ledgerCopy = JSON.parse(JSON.stringify(ledger));
      const regieCopy = normalizeRegiePortfolio(JSON.parse(JSON.stringify(regie)));
      const sameLedger = stable(ledgerSummary(ledgerCopy)) === stable(ledgerSummary(ledger));
      const sameRegie = stable(regieSummary(regieCopy)) === stable(regieSummary(regie));
      add("restore_ledger", sameLedger, "register hersteld met gelijke kerncijfers");
      add("restore_regie", sameRegie, "REGIE hersteld met gelijke kerncijfers");
      restored = { ledger: ledgerCopy, regiePortfolio: regieCopy, summary: { ledger: ledgerSummary(ledgerCopy), regie: regieSummary(regieCopy) } };
    } catch (error) {
      add("restore", false, String(error?.message || "herstel mislukt").slice(0, 120));
    }
  }
  const ok = checks.every((check) => check.ok);
  return { ok, checkedAt: now, backupAt: source.at !== null && source.at !== undefined && isNum(Number(source.at)) ? Number(source.at) : null, digest,
    checks, restored, summary: restored?.summary || null,
    note: ok ? "Terugzetproef geslaagd: register en REGIE zijn in het geheugen hersteld en gecontroleerd. Er is niets in productie gewijzigd."
      : "Terugzetproef niet geslaagd; controleer de reservekopie voordat je iets terugzet." };
}

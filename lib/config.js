import { COIN_IDS, MAX_SPREAD_RATE } from "./universe.js";
export { MAX_SPREAD_RATE };
export const PAPER_BUDGET_EUR = 50;
export const PAPER_TRIAL_DAYS = 7;
export const MAX_POSITION_HOURS = 72;
export const MAX_RISK_RATE = 0.02;
// Bitvavo entry tier for EUR markets: market orders pay 0.25% per side and
// limit orders that rest in the book pay 0.15% per side. The paper engine uses
// the taker rate because it fills against the ask; the higher rate stays as a
// cost-stress scenario.
export const EXECUTION_COST_RATE = 0.0025;
export const MAKER_COST_RATE = 0.0015;
export const STRESS_COST_RATE = 0.005;
export const MAX_SPREAD_PCT = 0.3;
export const LIVE_MIN_EVIDENCE_TRADES = 30;
export const LIVE_MIN_EVIDENCE_DAYS = 7;
export const LIVE_DEFAULT_MAX_ORDER_EUR = 25;
export const LIVE_DEFAULT_MAX_EXPOSURE_PCT = 0.5;
export const LIVE_DEFAULT_CANARY_EUR = 10;
export const MIN_NET_PROFIT_EUR = 0.1;

export const ALLOWED_SYMBOLS = new Set(Object.values(COIN_IDS));

export const PROTECTED_SYMBOLS = new Set(["XRP", "ONDO"]);

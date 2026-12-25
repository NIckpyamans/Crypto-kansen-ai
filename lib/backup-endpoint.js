// Beveiligde reservekopie-uitgang voor de dagelijkse externe back-up.
// Alleen de cron-sleutel (of owner-login) krijgt de kopie; er wordt niets
// gewijzigd en de uitgang plaatst geen order.
import { buildBackup, verifyBackup } from "./backup.js";
import { initialLedger } from "./paper.js";
import { normalizeRegiePortfolio } from "./regie-portfolio.js";
import { requirePaperCheck } from "./security.js";
import { loadState, readSource, storeAvailable } from "./store.js";

export async function backupHandler(request, response) {
  if (!requirePaperCheck(request, response)) return;
  if (request.method !== "GET") return response.status(405).json({ error: "method_not_allowed" });
  response.setHeader("Cache-Control", "no-store");
  if (!storeAvailable()) return response.status(503).json({ error: "persistent_store_missing" });
  try {
    const now = Date.now();
    // De externe reservekopie valt onder de papierlaag, net als de dagelijkse
    // kopie in de cron. Zo kan een volle dashboard- of bronlaag de reservekopie
    // niet blokkeren.
    const ledger = await loadState(initialLedger, { lane: "paper" });
    const regiePortfolio = normalizeRegiePortfolio(await readSource("regie-portfolio", { lane: "paper" }));
    const backup = buildBackup({ ledger, regiePortfolio, now });
    const verification = verifyBackup(backup, { now });
    if (!verification.ok) {
      return response.status(500).json({ error: "backup_invalid", verification });
    }
    return response.status(200).json(backup);
  } catch (error) {
    return response.status(503).json({ error: "backup_unavailable", message: error.message });
  }
}

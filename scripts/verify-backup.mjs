// Terugzetproef voor een gedownloade dagelijkse reservekopie.
// Gebruik: node scripts/verify-backup.mjs pad/naar/backup.json
import { readFileSync } from "node:fs";
import { verifyBackup } from "../lib/backup.js";

const file = process.argv[2];
if (!file) {
  console.error("Gebruik: node scripts/verify-backup.mjs backup.json");
  process.exit(2);
}
let snapshot;
try {
  snapshot = JSON.parse(readFileSync(file, "utf8"));
} catch (error) {
  console.error("Reservekopie niet leesbaar:", error.message);
  process.exit(1);
}
const result = verifyBackup(snapshot);
console.log(JSON.stringify({ ok: result.ok, backupAt: result.backupAt, digest: result.digest,
  summary: result.summary, checks: result.checks, note: result.note }, null, 2));
if (!result.ok) process.exit(1);

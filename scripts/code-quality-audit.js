import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const ignored = new Set([".git", ".vercel", "node_modules"]);
const extensions = new Set([".js", ".html", ".css", ".json", ".md"]);

function walk(directory, files = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && ignored.has(entry.name)) continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(file, files);
    else if (extensions.has(path.extname(entry.name))) files.push(file);
  }
  return files;
}

const files = walk(root);
const findings = [];
for (const file of files) {
  const relative = path.relative(root, file);
  const source = fs.readFileSync(file, "utf8");
  const lines = source.split(/\r?\n/).length;
  if (lines > 700) findings.push({ severity: "high", file: relative, message: "Bestand is " + lines + " regels; controleer modularisatie." });
  if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(source) && relative !== "scripts/code-quality-audit.js") {
    findings.push({ severity: "critical", file: relative, message: "Dynamische code-uitvoering gevonden." });
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  status: findings.some((item) => item.severity === "critical") ? "critical" : findings.length ? "attention" : "healthy",
  filesScanned: files.length,
  findings,
  guardrail: "AI mag adviseren, maar nooit zelfstandig echte orders plaatsen, wijzigingen mergen of productie deployen."
};
fs.mkdirSync(path.join(root, "monitor"), { recursive: true });
fs.writeFileSync(path.join(root, "monitor", "code-quality.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report));
if (report.status === "critical") process.exitCode = 1;

import { readFileSync } from "node:fs";
import { requireOwner } from "../lib/security.js";

// Owner-only, read-only view of the last offline strategy research run.
export default function handler(request, response) {
  if (!requireOwner(request, response)) return;
  if (request.method !== "GET") return response.status(405).json({ error: "method_not_allowed" });
  response.setHeader("Cache-Control", "private, no-store");
  try {
    const report = JSON.parse(readFileSync(new URL("../research/strategy-report.json", import.meta.url), "utf8"));
    return response.status(200).json(report);
  } catch {
    return response.status(200).json({ version: 1, status: "Nog geen strategie-run beschikbaar. Draai npm run research." });
  }
}

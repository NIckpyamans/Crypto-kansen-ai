import { readFileSync } from "node:fs";
import { requireOwner } from "../lib/security.js";

const files = {
  "index.html": ["index.html", "text/html; charset=utf-8"],
  "app.js": ["app.js", "text/javascript; charset=utf-8"],
  "desk.js": ["desk.js", "text/javascript; charset=utf-8"],
  "shadow-ui.js": ["shadow-ui.js", "text/javascript; charset=utf-8"],
  "bots-ui.js": ["bots-ui.js", "text/javascript; charset=utf-8"],
  "insights-ui.js": ["insights-ui.js", "text/javascript; charset=utf-8"],
  "desk-extra-ui.js": ["desk-extra-ui.js", "text/javascript; charset=utf-8"],
  "extra-ui.js": ["extra-ui.js", "text/javascript; charset=utf-8"],
  "next-ui.js": ["next-ui.js", "text/javascript; charset=utf-8"],
  "styles.css": ["styles.css", "text/css; charset=utf-8"],
  "samenwerking.css": ["samenwerking.css", "text/css; charset=utf-8"]
};

export default function handler(request, response) {
  if (!requireOwner(request, response)) return;
  if (request.method !== "GET") return response.status(405).send("method_not_allowed");
  const requestedAsset = request.query?.asset || new URL(request.url, "https://local.invalid").searchParams.get("asset");
  const asset = files[requestedAsset];
  if (!asset) return response.status(404).send("not_found");
  response.setHeader("Content-Type", asset[1]);
  response.setHeader("Cache-Control", "private, no-store");
  return response.status(200).send(readFileSync(new URL(`../public/${asset[0]}`, import.meta.url)));
}

// Local development server. It mounts the same API handlers as Vercel so every
// dashboard tab, route and action behaves the same way locally.
import http from "node:http";
import app from "./api/app.js";
import bitvavo from "./api/bitvavo.js";
import context from "./api/context.js";
import cron from "./api/cron.js";
import desk from "./api/desk.js";
import market from "./api/market.js";
import mode from "./api/mode.js";
import research from "./api/research.js";
import review from "./api/review.js";
import signal from "./api/signal.js";
import status from "./api/status.js";
import strategy from "./api/strategy.js";

const api = { app, bitvavo, context, cron, desk, market, mode, research, review, signal, status, strategy };
const assets = new Set(["index.html", "login.html", "app.js", "desk.js", "shadow-ui.js", "bots-ui.js", "insights-ui.js", "desk-extra-ui.js", "extra-ui.js", "next-ui.js", "styles.css", "samenwerking.css"]);

function readBody(request) {
  return new Promise((resolve) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", () => resolve(""));
  });
}

async function handle(request, response) {
  const url = new URL(request.url || "/", "http://localhost");
  const path = url.pathname;
  request.query = Object.fromEntries(url.searchParams);
  if (request.method === "POST" || request.method === "PUT" || request.method === "PATCH") request.body = await readBody(request);
  response.status = (code) => { response.statusCode = code; return response; };
  response.json = (data) => { response.setHeader("Content-Type", "application/json; charset=utf-8"); response.end(JSON.stringify(data)); return response; };
  response.send = (body) => { response.end(body); return response; };

  if (path === "/login" || path === "/logout") {
    request.query = { ...request.query, action: path.slice(1) };
    return app(request, response);
  }
  if (path === "/api/preflight") {
    request.query = { ...request.query, action: "preflight" };
    return status(request, response);
  }
  if (path === "/api/strategy") return strategy(request, response);
  if (path.startsWith("/api/")) {
    const name = path.slice(5);
    const handler = !name.includes("/") ? api[name] : null;
    if (handler) return handler(request, response);
    return response.status(404).json({ error: "not_found" });
  }
  const asset = path === "/" ? "index.html" : path.slice(1);
  if (assets.has(asset)) {
    request.query = { ...request.query, asset };
    return app(request, response);
  }
  response.statusCode = 404;
  response.end("Not found");
}

http.createServer(async (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  try {
    await handle(request, response);
  } catch (error) {
    console.error("request_failed", error);
    if (!response.headersSent) response.statusCode = 500;
    response.end(JSON.stringify({ error: "internal_error" }));
  }
}).listen(Number(process.env.PORT || 3000), process.env.HOST || "127.0.0.1", () => {
  console.log(`Crypto dashboard: http://${process.env.HOST || "127.0.0.1"}:${process.env.PORT || 3000}`);
});

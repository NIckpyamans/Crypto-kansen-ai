// Vaste mobiele controle voor de productie- of lokale app.
// Standaard: alle vijf pagina's op 390 x 844, plus extra maten voor de kleinste
// telefoons (320, 360), tablet (768) en tussenmaat (1024). Meet horizontaal
// scrollen, raakvlakken, de compacte kopbalk, de statusbalk, het
// samenwerkingsdiagram (tekst binnen kaarten en cirkel), het Nu doen-blok,
// open posities, het lui laden van zware secties, meldingssprongen en de
// tik-uitlezing van de koersgrafiek.
// De controle logt via het formulier op /login in en gebruikt daarna de
// HttpOnly sessiecookie cka_session. Basic-auth wordt niet gebruikt.
// Gebruik:
//   BASE_URL=https://crypto-kansen-ai.vercel.app APP_USER=... APP_PASSWORD=... npm run mobile:check
// APP_USER en APP_PASSWORD zijn de GitHub-secrets voor de productiecontrole.
// Zonder APP_USER/APP_PASSWORD werkt de controle alleen op een lokaal open dashboard.
// Playwright staat als devDependency in package.json. Installeer lokaal met
// `npm ci && npx playwright install chromium` (op Linux: `install --with-deps chromium`).
// Zet MOBILE_REPORT voor een JSON-rapport op schijf en MOBILE_ARTIFACTS voor
// schermafbeeldingen van mislukte controles.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const BASE_URL = (process.env.BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const MAIN_WIDTH = Number(process.env.MOBILE_WIDTH) || 390;
const MAIN_HEIGHT = Number(process.env.MOBILE_HEIGHT) || 844;
const USER = process.env.APP_USER || "";
const PASSWORD = process.env.APP_PASSWORD || "";
const REPORT_PATH = process.env.MOBILE_REPORT || "";
const ARTIFACTS_DIR = process.env.MOBILE_ARTIFACTS || "";
const TIMEOUT = 30000;
const PRIMARY_VIEWS = ["advice", "overview", "bots", "teams", "history"];
const EXTRA_CHECKS = [
  { width: 320, height: 700, views: ["overview", "teams"] },
  { width: 360, height: 760, views: ["overview", "teams"] },
  { width: 768, height: 1024, views: ["teams"] },
  { width: 1024, height: 800, views: ["overview", "teams"] }
];
const RUNS = [
  ...PRIMARY_VIEWS.map((view) => ({ view, width: MAIN_WIDTH, height: MAIN_HEIGHT })),
  ...EXTRA_CHECKS.flatMap((extra) => extra.views.map((view) => ({ view, width: extra.width, height: extra.height })))
];
const READY = {
  advice: "#advice-overview .bv-hero",
  overview: "#desk-freshness-text",
  bots: "#bots-overview .bv-hero",
  teams: ".bv-network-wrap",
  history: "#trade-rows"
};

function inspectPage(viewName) {
  const section = document.querySelector(`#view-${viewName}`) || document.body;
  const offenders = [];
  for (const node of section.querySelectorAll("*")) {
    const style = getComputedStyle(node);
    const scrolls = ["auto", "scroll"].includes(style.overflowX);
    if (scrolls && node.scrollWidth > node.clientWidth + 1) {
      offenders.push({
        tag: node.tagName.toLowerCase(),
        id: node.id || null,
        class: String(node.className || "").slice(0, 80),
        clientWidth: node.clientWidth,
        scrollWidth: node.scrollWidth
      });
    }
  }
  const touchSelector = ".view-tabs button, #refresh, #logout, #desk-unread-link, .bv-jumpnav a, [data-desk-tab], .track-tabs button, .dossier-chip, .next-actions button";
  const smallTargets = [];
  for (const node of document.querySelectorAll(touchSelector)) {
    if (node.closest("[hidden]") || !node.getClientRects().length) continue;
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    if (rect.height < 43.5) {
      smallTargets.push({ text: (node.textContent || "").trim().slice(0, 30), cls: String(node.className || ""), height: Math.round(rect.height) });
    }
  }
  const topbar = document.querySelector(".desk-topbar");
  const tabs = document.querySelector(".view-tabs");
  const freshness = document.querySelector("#desk-freshness-text");
  const freshBox = document.querySelector("#desk-freshness");
  const narrow = window.innerWidth <= 760;
  const networkIssues = [];
  let networkVisible = null;
  if (viewName === "teams") {
    const visibleSvgs = [...document.querySelectorAll(".bv-network-wrap svg")].filter((svg) => getComputedStyle(svg).display !== "none");
    networkVisible = visibleSvgs.map((svg) => String(svg.getAttribute("class") || ""));
    if (!visibleSvgs.length) networkIssues.push("geen zichtbaar netwerkdiagram");
    if (narrow && !visibleSvgs.some((svg) => svg.classList.contains("bv-network-compact"))) networkIssues.push("compact netwerkdiagram ontbreekt op smal scherm");
    for (const svg of visibleSvgs) {
      const wrap = svg.closest(".bv-network-wrap");
      if (svg.getBoundingClientRect().width > (wrap ? wrap.clientWidth : window.innerWidth) + 1) networkIssues.push("diagram is breder dan de kaart");
      const box = svg.viewBox.baseVal;
      for (const text of svg.querySelectorAll("text")) {
        const b = text.getBBox();
        const label = (text.textContent || "").trim().slice(0, 36);
        if (b.x < box.x - 0.5 || b.y < box.y - 0.5 || b.x + b.width > box.x + box.width + 0.5 || b.y + b.height > box.y + box.height + 0.5) {
          networkIssues.push(`tekst buiten tekening: ${label}`);
        }
        const group = text.closest("g");
        const rect = group && group.querySelector(":scope > rect");
        if (rect) {
          const x = Number(rect.getAttribute("x")), y = Number(rect.getAttribute("y"));
          const w = Number(rect.getAttribute("width")), h = Number(rect.getAttribute("height"));
          if (b.x < x + 0.5 || b.x + b.width > x + w - 0.5 || b.y < y + 0.5 || b.y + b.height > y + h - 0.5) {
            networkIssues.push(`tekst buiten kaart: ${label}`);
          }
        }
        const hub = text.closest(".bv-network-hub");
        if (hub) {
          const circle = hub.querySelector(":scope > circle");
          if (circle) {
            const cx = Number(circle.getAttribute("cx")), cy = Number(circle.getAttribute("cy")), r = Number(circle.getAttribute("r"));
            const corners = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]];
            if (corners.some(([px, py]) => Math.hypot(px - cx, py - cy) > r - 0.5)) {
              networkIssues.push(`tekst buiten ORKEST-cirkel: ${label}`);
            }
          }
        }
      }
    }
  }
  const advice = viewName === "advice" ? {
    hasSummary: Boolean(document.querySelector("#regie-account-summary")),
    hasJumpNav: Boolean(document.querySelector(".bv-jumpnav")),
    hasAccount: Boolean(document.querySelector("#regie-account")),
    hasPortfolio: Boolean(document.querySelector("#advice-regie-portfolio")),
    hasScoreboard: Boolean(document.querySelector("#advice-scoreboard")),
    hasInputs: Boolean(document.querySelector("#advice-inputs"))
  } : undefined;
  const overview = viewName === "overview" ? (() => {
    const lazy = [...document.querySelectorAll("#view-overview [data-lazy-section]")];
    const notifications = [...document.querySelectorAll("#desk-notifications .notify-item")];
    const readout = document.querySelector("#desk-chart-readout");
    return {
      nowPresent: Boolean(document.querySelector("#desk-now")),
      nowRows: document.querySelectorAll("#desk-now .now-row").length,
      positionsPresent: Boolean(document.querySelector("#desk-positions")),
      positionCards: document.querySelectorAll("#desk-positions .pos-card").length,
      positionsEmpty: document.querySelectorAll("#desk-positions .pos-empty").length,
      unreadLink: Boolean(document.querySelector("#desk-unread-link")),
      unreadBadge: Boolean(document.querySelector("#desk-unread-badge")),
      lazyTotal: lazy.length,
      lazyReady: lazy.filter((node) => node.dataset.lazyReady === "true").length,
      notifyTotal: notifications.length,
      notifyMissingView: notifications.filter((node) => !node.dataset.notifyView).length,
      chartHasSvg: Boolean(document.querySelector("#desk-chart svg")),
      chartReadoutText: (readout?.textContent || "").trim()
    };
  })() : undefined;
  return {
    view: viewName,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    documentScrollWidth: document.documentElement.scrollWidth,
    horizontalPageScroll: document.documentElement.scrollWidth > window.innerWidth + 1,
    sectionClientWidth: section.clientWidth,
    sectionScrollWidth: section.scrollWidth,
    offenders: offenders.slice(0, 20),
    smallTargets: smallTargets.slice(0, 20),
    topbar: {
      height: topbar ? Math.round(topbar.getBoundingClientRect().height) : null,
      tabsInsideTopbar: Boolean(topbar && tabs && topbar.contains(tabs)),
      expectedTabsInside: !narrow,
      sticky: topbar ? getComputedStyle(topbar).position : null
    },
    freshness: {
      text: (freshness?.textContent || "").trim(),
      visible: Boolean(freshBox && freshBox.getClientRects().length),
      tone: freshBox ? freshBox.className.replace("desk-freshness", "").trim() : null
    },
    chartReadout: viewName === "overview" ? Boolean(document.querySelector("#desk-chart-readout")) : undefined,
    network: viewName === "teams" ? { visible: networkVisible, issues: networkIssues } : undefined,
    advice,
    overview
  };
}

function failuresFor(row) {
  const reasons = [];
  const mobile = row.viewport.width <= 760;
  if (row.horizontalPageScroll) reasons.push("pagina scrollt horizontaal");
  // Op telefoonmaat moet ook elke kaart zonder interne scroll passen. Op tablet en
  // desktop mogen brede tabellen en de marktenstrook intern scrollen.
  if (mobile && row.offenders.length) reasons.push("interne horizontale scroll: " + row.offenders.map((item) => `${item.tag}.${item.class || item.id}`).join(", "));
  if (mobile && row.smallTargets.length) reasons.push("kleine raakvlakken: " + row.smallTargets.map((item) => `${item.text || item.cls} (${item.height}px)`).join(", "));
  if (!row.freshness.visible || !row.freshness.text) reasons.push("statusbalk ontbreekt of is leeg");
  if (mobile) {
    if (!row.topbar.height || row.topbar.height > 72) reasons.push(`kopbalk te hoog (${row.topbar.height}px)`);
    if (row.topbar.tabsInsideTopbar) reasons.push("tabbladen zitten nog in de plakkende kopbalk");
  } else if (!row.topbar.tabsInsideTopbar) {
    reasons.push("tabbladen staan niet in de kopbalk op breed scherm");
  }
  if (row.network?.issues.length) reasons.push("diagram: " + row.network.issues.join("; "));
  if (row.view === "overview" && !row.chartReadout) reasons.push("uitlezing koersgrafiek ontbreekt");
  if (row.overview) {
    const o = row.overview;
    if (!o.nowPresent) reasons.push("Nu doen-blok ontbreekt");
    else if (o.nowRows < 3) reasons.push(`Nu doen-blok onvolledig (${o.nowRows} rijen)`);
    if (!o.positionsPresent) reasons.push("positieblok ontbreekt");
    else if (!o.positionCards && !o.positionsEmpty) reasons.push("positieblok toont geen positie of lege status");
    if (!o.unreadLink || !o.unreadBadge) reasons.push("ongelezen-badge in kopbalk ontbreekt");
    if (!o.lazyTotal) reasons.push("geen luie secties gevonden");
    else if (o.lazyReady !== o.lazyTotal) reasons.push(`lazy secties niet allemaal gerenderd (${o.lazyReady}/${o.lazyTotal})`);
    if (o.notifyTotal && o.notifyMissingView) reasons.push(`melding zonder sprongdoel (${o.notifyMissingView}/${o.notifyTotal})`);
    if (!o.chartHasSvg) reasons.push("koersgrafiek ontbreekt");
    else if (!o.chartReadoutText || o.chartReadoutText.startsWith("Tik op de grafiek")) reasons.push("tikken op grafiek vult uitlezing niet");
  }
  if (row.advice && (!row.advice.hasSummary || !row.advice.hasJumpNav || !row.advice.hasInputs)) reasons.push("REGIE-blok onvolledig");
  return reasons;
}

// Scroll de overview in stappen door zodat alle luie secties renderen, tik op de
// grafiek en ga daarna terug naar boven voor de kopbalk- en raakvlakcontrole.
async function warmOverview(page) {
  await page.evaluate(async () => {
    const step = 600;
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    let y = 0, guard = 0;
    while (y <= document.documentElement.scrollHeight + step && guard < 120) {
      window.scrollTo(0, y);
      await pause(90);
      y += step;
      guard += 1;
    }
    window.scrollTo(0, document.documentElement.scrollHeight);
    await pause(250);
  });
  await page.waitForFunction(() => {
    const nodes = [...document.querySelectorAll("#view-overview [data-lazy-section]")];
    return nodes.length > 0 && nodes.every((node) => node.dataset.lazyReady === "true");
  }, { timeout: 4000 }).catch(() => {});
  const chart = page.locator("#desk-chart svg").first();
  if (await chart.count()) {
    await page.evaluate(() => document.querySelector("#desk-chart svg")?.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(350);
    const box = await chart.boundingBox().catch(() => null);
    if (box && box.width > 0 && box.height > 0) {
      await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.5);
      await page.waitForTimeout(300);
    }
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(250);
}

export async function loginWithForm(page, options = {}) {
  const baseUrl = (options.baseUrl ?? BASE_URL).replace(/\/$/, "");
  const user = options.user ?? USER;
  const password = options.password ?? PASSWORD;
  const timeout = options.timeout ?? TIMEOUT;
  const next = encodeURIComponent("/?view=advice");
  const response = await page.goto(`${baseUrl}/login?next=${next}`, { waitUntil: "domcontentloaded", timeout });
  if (!response || !response.ok()) {
    throw new Error(`Kon ${baseUrl}/login niet laden (status ${response ? response.status() : "geen"}).`);
  }
  const form = page.locator('form[action="/login"]');
  if (!(await form.count())) throw new Error("Het inlogformulier op /login ontbreekt.");
  await page.fill("#username", user);
  await page.fill("#password", password);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout }),
    form.locator('button[type="submit"]').click()
  ]);
  if (new URL(page.url()).pathname.startsWith("/login")) {
    const errorText = ((await page.locator(".login-error").textContent().catch(() => "")) || "").trim();
    throw new Error(`Inloggen via /login mislukt${errorText ? `: ${errorText}` : ""}. Controleer de logininstellingen en de GitHub-secrets APP_USER en APP_PASSWORD.`);
  }
  const cookies = await page.context().cookies(baseUrl);
  const session = cookies.find((cookie) => cookie.name === "cka_session" && cookie.value);
  if (!session || !session.httpOnly) {
    throw new Error("Inloggen via /login zette geen HttpOnly sessiecookie cka_session.");
  }
}

export async function main() {
  let chromium = null;
  try {
    ({ chromium } = await import("playwright"));
  } catch {
    console.error("Playwright ontbreekt. Installeer met: npm ci && npx playwright install chromium");
    process.exit(2);
  }

  if (Boolean(USER) !== Boolean(PASSWORD)) {
    console.error("Stel APP_USER en APP_PASSWORD samen in voor login via /login.");
    process.exit(2);
  }

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: MAIN_WIDTH, height: MAIN_HEIGHT }
    });
    const page = await context.newPage();
    if (USER && PASSWORD) await loginWithForm(page);
    const report = [];
    for (const run of RUNS) {
      await page.setViewportSize({ width: run.width, height: run.height });
      const response = await page.goto(`${BASE_URL}/?view=${run.view}`, { waitUntil: "domcontentloaded", timeout: TIMEOUT });
      if (!response || !response.ok()) {
        throw new Error(`Kon ${BASE_URL}/?view=${run.view} niet laden (status ${response ? response.status() : "geen"}).`);
      }
      if (new URL(page.url()).pathname.startsWith("/login")) {
        throw new Error("De app vraagt om inloggen. Stel APP_USER en APP_PASSWORD in voor login via /login.");
      }
      await page.waitForSelector(READY[run.view], { timeout: TIMEOUT }).catch(() => {});
      await page.waitForTimeout(1400);
      if (run.view === "overview") await warmOverview(page);
      const result = await page.evaluate(inspectPage, run.view);
      const failures = failuresFor(result);
      report.push({ ...result, width: run.width, failures });
      if (failures.length && ARTIFACTS_DIR) {
        try {
          mkdirSync(ARTIFACTS_DIR, { recursive: true });
          await page.screenshot({ path: join(ARTIFACTS_DIR, `${run.view}-${run.width}.png`) });
        } catch (error) {
          console.error(`Schermafbeelding mislukt voor ${run.view} @ ${run.width}px: ${error?.message || error}`);
        }
      }
    }
    const failures = report.filter((row) => row.failures.length);
    const output = {
      baseUrl: BASE_URL,
      checks: report.length,
      widths: [...new Set(report.map((row) => row.width))],
      passed: report.length - failures.length,
      failed: failures.length,
      views: report
    };
    const text = JSON.stringify(output, null, 2);
    console.log(text);
    if (REPORT_PATH) {
      try {
        writeFileSync(REPORT_PATH, `${text}\n`);
      } catch (error) {
        console.error(`Rapport opslaan mislukt: ${error?.message || error}`);
        process.exitCode = 1;
      }
    }
    if (failures.length) {
      console.error(`Mobiele controle mislukt voor ${failures.length} van ${report.length} controles:`);
      for (const row of failures) console.error(`- ${row.view} @ ${row.width}px: ${row.failures.join(" | ")}`);
      process.exitCode = 1;
    } else {
      console.log(`Mobiele controle geslaagd voor ${report.length} controles.`);
    }
  } catch (error) {
    if (REPORT_PATH) {
      try {
        writeFileSync(REPORT_PATH, `${JSON.stringify({ baseUrl: BASE_URL, error: String(error?.message || error) }, null, 2)}\n`);
      } catch { /* rapport opslaan mislukt; oorspronkelijke fout blijft zichtbaar */ }
    }
    throw error;
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

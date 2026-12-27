// Vaste mobiele controle voor de productie- of lokale app.
// Standaard: alle vijf pagina's op 390 x 844, plus extra maten voor de kleinste
// telefoons (320, 360), tablet (768) en tussenmaat (1024). Meet horizontaal
// scrollen, raakvlakken, de compacte kopbalk, de statusbalk en het
// samenwerkingsdiagram (tekst binnen kaarten en cirkel).
// Gebruik:
//   BASE_URL=https://crypto-kansen-ai.vercel.app APP_USER=... APP_PASSWORD=... npm run mobile:check
// Zonder APP_USER/APP_PASSWORD werkt de controle alleen op een lokale server.
// Playwright is geen projectafhankelijkheid: ontbreekt het pakket, dan stopt het
// script met uitleg. Installeren kan lokaal met: npm i --no-save playwright
let chromium = null;
try {
  ({ chromium } = await import("playwright"));
} catch {
  console.error("Playwright ontbreekt. Installeer het lokaal met: npm i --no-save playwright");
  process.exit(2);
}

const BASE_URL = (process.env.BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const MAIN_WIDTH = Number(process.env.MOBILE_WIDTH) || 390;
const MAIN_HEIGHT = Number(process.env.MOBILE_HEIGHT) || 844;
const USER = process.env.APP_USER || "";
const PASSWORD = process.env.APP_PASSWORD || "";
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
  const touchSelector = ".view-tabs button, #refresh, .bv-jumpnav a, [data-desk-tab], .track-tabs button, .dossier-chip, .next-actions button";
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
    advice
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
  if (row.advice && (!row.advice.hasSummary || !row.advice.hasJumpNav || !row.advice.hasInputs)) reasons.push("REGIE-blok onvolledig");
  return reasons;
}

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({
    viewport: { width: MAIN_WIDTH, height: MAIN_HEIGHT },
    ...(USER && PASSWORD ? { httpCredentials: { username: USER, password: PASSWORD } } : {})
  });
  const page = await context.newPage();
  const report = [];
  for (const run of RUNS) {
    await page.setViewportSize({ width: run.width, height: run.height });
    const response = await page.goto(`${BASE_URL}/?view=${run.view}`, { waitUntil: "domcontentloaded", timeout: TIMEOUT });
    if (!response || !response.ok()) {
      throw new Error(`Kon ${BASE_URL}/?view=${run.view} niet laden (status ${response ? response.status() : "geen"}). Controleer APP_USER en APP_PASSWORD.`);
    }
    await page.waitForSelector(READY[run.view], { timeout: TIMEOUT }).catch(() => {});
    await page.waitForTimeout(1400);
    const result = await page.evaluate(inspectPage, run.view);
    const failures = failuresFor(result);
    report.push({ ...result, width: run.width, failures });
  }
  const failures = report.filter((row) => row.failures.length);
  console.log(JSON.stringify({
    baseUrl: BASE_URL,
    checks: report.length,
    widths: [...new Set(report.map((row) => row.width))],
    passed: report.length - failures.length,
    failed: failures.length,
    views: report
  }, null, 2));
  if (failures.length) {
    console.error(`Mobiele controle mislukt voor ${failures.length} van ${report.length} controles:`);
    for (const row of failures) console.error(`- ${row.view} @ ${row.width}px: ${row.failures.join(" | ")}`);
    process.exitCode = 1;
  } else {
    console.log(`Mobiele controle geslaagd voor ${report.length} controles.`);
  }
} finally {
  await browser.close();
}

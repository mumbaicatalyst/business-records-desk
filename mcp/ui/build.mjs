#!/usr/bin/env node
/**
 * Bundles mcp/ui/dashboard.js + Apache ECharts + @modelcontextprotocol/ext-apps
 * into a single self-contained, offline MCP App HTML document (mcp/ui/dist/dashboard.html).
 */
import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, "dist");
mkdirSync(distDir, { recursive: true });

const result = await build({
  entryPoints: [join(here, "dashboard.js")],
  bundle: true,
  minify: true,
  format: "iife",
  target: ["es2022"],
  write: false,
});

const jsBundle = result.outputFiles[0].text.replaceAll("</script>", "<\\/script>");

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Accounting Analytics Dashboard</title>
<style>
  :root {
    --bg: #F5F2EB;
    --card: #FFFFFF;
    --card-subtle: #FAF9F5;
    --border: #DDD8CE;
    --text: #141413;
    --muted: #57534E;
    --accent: #15803D;
    --accent-ink: #FFFFFF;
    --active-bg: #141413;
    --active-ink: #FFFFFF;
  }
  html[data-theme="dark"] {
    --bg: #111214;
    --card: #1A1C20;
    --card-subtle: #16181C;
    --border: #2C3038;
    --text: #F8FAFC;
    --muted: #9CA3AF;
    --accent: #22C55E;
    --accent-ink: #052E16;
    --active-bg: #F8FAFC;
    --active-ink: #111214;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 18px 20px;
    background: var(--bg);
    color: var(--text);
    font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif);
    font-size: 13px;
    line-height: 1.45;
    font-variant-numeric: tabular-nums;
  }
  .topbar {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    margin-bottom: 14px;
  }
  .topbar h1 { margin: 0; font-size: 18px; font-weight: 700; letter-spacing: -0.01em; }
  .subtitle { color: var(--muted); font-size: 12px; margin-top: 2px; }
  .controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .pill {
    font-size: 11px;
    padding: 3px 8px;
    border-radius: 999px;
    border: 1px solid var(--border);
    color: var(--muted);
  }
  button {
    background: var(--card);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 5px 10px;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    transition: border-color 140ms ease, background-color 140ms ease;
  }
  button:hover { border-color: var(--text); }
  button.active { background: var(--active-bg); color: var(--active-ink); border-color: var(--active-bg); font-weight: 600; }
  .kpis {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
    gap: 10px;
    margin-bottom: 14px;
  }
  .kpi {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px;
  }
  .kpi .label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
  .kpi .val { font-size: 20px; font-weight: 700; margin-top: 4px; letter-spacing: -0.02em; }
  .kpi .sub { font-size: 11px; color: var(--muted); margin-top: 2px; }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
    gap: 12px;
    margin-bottom: 12px;
  }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 14px;
  }
  .card h2 {
    margin: 0 0 10px;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  .chart { width: 100%; height: 240px; }
  .chart-tall { width: 100%; height: 260px; }
  .forecast {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
    gap: 8px;
    margin-bottom: 12px;
  }
  .f-item {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 9px 10px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .f-item span { font-size: 11px; color: var(--muted); }
  .f-item strong { font-size: 14px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { padding: 8px 6px; border-bottom: 1px solid var(--border); text-align: left; }
  th { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
  td.num, th.num { text-align: right; white-space: nowrap; }
  tbody tr.clickable { cursor: pointer; transition: background-color 120ms ease; }
  tbody tr.clickable:hover { background: var(--card-subtle); }
  .act-link { color: var(--accent); font-weight: 600; font-size: 11px; margin-left: 8px; }
  .sep { width: 1px; height: 18px; background: var(--border); margin: 0 2px; }
  .toast {
    position: fixed;
    right: 20px;
    bottom: 20px;
    background: var(--active-bg);
    color: var(--active-ink);
    padding: 10px 14px;
    border-radius: 8px;
    font-size: 12px;
    font-weight: 500;
    opacity: 0;
    pointer-events: none;
    transition: opacity 180ms ease;
    z-index: 99;
  }
  .toast.show { opacity: 1; }
  .muted { color: var(--muted); }
  @media print {
    body { background: #FFFFFF !important; padding: 0; }
    .controls, .act-link, .toast { display: none !important; }
    .card, .kpi, .f-item { break-inside: avoid; box-shadow: none !important; }
  }
</style>
</head>
<body>
  <div class="topbar">
    <div>
      <h1 id="biz-title">Accounting Analytics</h1>
      <div class="subtitle" id="period-subtitle">Loading live ledger snapshot…</div>
    </div>
    <div class="controls">
      <span class="pill" id="status-pill">Connecting…</span>
      <button class="range-btn" data-range="month">Month</button>
      <button class="range-btn" data-range="quarter">Quarter</button>
      <button class="range-btn active" data-range="ytd">YTD</button>
      <button class="range-btn" data-range="last_fy">Last FY</button>
      <span class="sep"></span>
      <button class="basis-btn active" data-basis="accrual">Accrual</button>
      <button class="basis-btn" data-basis="cash">Cash</button>
      <button id="refresh-btn">Refresh</button>
      <button id="print-btn">Print / PDF</button>
      <button id="ask-ai-btn">Ask AI for Insights</button>
    </div>
  </div>

  <div class="kpis">
    <div class="kpi"><div class="label">Revenue</div><div class="val" id="kpi-revenue">—</div></div>
    <div class="kpi"><div class="label">OPEX</div><div class="val" id="kpi-expenses">—</div></div>
    <div class="kpi"><div class="label">Net Profit</div><div class="val" id="kpi-profit">—</div><div class="sub" id="kpi-margin">—</div></div>
    <div class="kpi"><div class="label">Bank Cash</div><div class="val" id="kpi-cash">—</div></div>
    <div class="kpi"><div class="label">Open Receivables</div><div class="val" id="kpi-ar">—</div><div class="sub" id="kpi-ar-count">—</div></div>
  </div>

  <div class="forecast" id="forecast-strip"></div>

  <div class="grid">
    <div class="card"><h2>Monthly Revenue vs OPEX &amp; Net Profit</h2><div class="chart-tall" id="chart-trends"></div></div>
    <div class="card"><h2>Money Flow (Clients → Revenue → OPEX / Profit)</h2><div class="chart-tall" id="chart-sankey"></div></div>
  </div>

  <div class="grid">
    <div class="card"><h2>Client Profitability</h2><div class="chart" id="chart-clients"></div></div>
    <div class="card"><h2>Expense Breakdown</h2><div class="chart" id="chart-expenses"></div></div>
  </div>

  <div class="grid">
    <div class="card"><h2>Receivables Aging</h2><div class="chart" id="chart-aging"></div></div>
    <div class="card"><h2 id="gauge-title">Business Health &amp; Tax Thresholds</h2><div class="chart" id="chart-gauge"></div></div>
  </div>

  <div class="card">
    <h2>Open &amp; Overdue Invoices <span class="muted" style="font-weight:400;text-transform:none;letter-spacing:0;">(click any row to draft a reminder in chat)</span></h2>
    <table>
      <thead><tr><th>Invoice</th><th>Client</th><th>Status</th><th class="num">Balance</th></tr></thead>
      <tbody id="overdue-body"><tr><td colspan="4" class="muted">Loading…</td></tr></tbody>
    </table>
  </div>
  <div class="toast" id="toast"></div>

  <script>${jsBundle}</script>
</body>
</html>
`;

const outPath = join(distDir, "dashboard.html");
writeFileSync(outPath, html, "utf8");
console.log(`Built ${outPath} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB)`);

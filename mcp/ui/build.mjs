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
    --bg: var(--color-background-primary, #0b1220);
    --card: var(--color-background-secondary, #111a2e);
    --border: var(--color-border-primary, rgba(148, 163, 184, 0.2));
    --text: var(--color-text-primary, #f1f5f9);
    --muted: var(--color-text-secondary, #94a3b8);
    --accent: #14b8a6;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px;
    background: var(--bg);
    color: var(--text);
    font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    font-size: 13px;
    line-height: 1.45;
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
  button:hover { border-color: var(--accent); }
  button.active { background: var(--accent); color: #042f2e; border-color: var(--accent); font-weight: 600; }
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
  th, td { padding: 7px 6px; border-bottom: 1px solid var(--border); text-align: left; }
  th { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
  td.num, th.num { text-align: right; white-space: nowrap; }
  .muted { color: var(--muted); }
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
      <button class="basis-btn active" data-basis="accrual">Accrual</button>
      <button class="basis-btn" data-basis="cash">Cash</button>
      <button id="refresh-btn">Refresh</button>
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
    <div class="card"><h2>India Tax Thresholds (GST ₹20L · 44ADA ₹75L)</h2><div class="chart" id="chart-gauge"></div></div>
  </div>

  <div class="card">
    <h2>Open &amp; Overdue Invoices</h2>
    <table>
      <thead><tr><th>Invoice</th><th>Client</th><th>Status</th><th class="num">Balance</th></tr></thead>
      <tbody id="overdue-body"><tr><td colspan="4" class="muted">Loading…</td></tr></tbody>
    </table>
  </div>

  <script>${jsBundle}</script>
</body>
</html>
`;

const outPath = join(distDir, "dashboard.html");
writeFileSync(outPath, html, "utf8");
console.log(`Built ${outPath} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB)`);

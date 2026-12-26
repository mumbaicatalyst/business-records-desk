import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart, SankeyChart, GaugeChart } from "echarts/charts";
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
  TitleComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  SankeyChart,
  GaugeChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  TitleComponent,
  CanvasRenderer,
]);

const app = new App({ name: "Accounting Analytics", version: "1.0.0" }, {});
const charts = new Map();
let currentData = null;
let currentTheme = "light";
let currentRange = "ytd";

function showToast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove("show"), 2600);
}

async function sendPromptToHost(promptText) {
  try {
    const caps = app.getHostCapabilities?.();
    if (caps?.message) {
      await app.sendMessage({ role: "user", content: [{ type: "text", text: promptText }] });
      showToast("Sent prompt to AI chat");
      return;
    }
  } catch {}
  try {
    await navigator.clipboard.writeText(promptText);
    showToast("Copied follow-up prompt to clipboard");
  } catch {
    showToast(promptText.slice(0, 72) + "…");
  }
}

function computeDateRange(rangeKey, meta) {
  const today = meta?.today || new Date().toISOString().slice(0, 10);
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const isIN = meta?.tax_jurisdiction === "IN";
  const fyStart = isIN ? (m >= 4 ? y : y - 1) : y;
  if (rangeKey === "month") {
    return { from: `${y}-${String(m).padStart(2, "0")}-01`, to: today };
  }
  if (rangeKey === "quarter") {
    const qStartMonth = Math.floor((m - 1) / 3) * 3 + 1;
    return { from: `${y}-${String(qStartMonth).padStart(2, "0")}-01`, to: today };
  }
  if (rangeKey === "last_fy") {
    return isIN
      ? { from: `${fyStart - 1}-04-01`, to: `${fyStart}-03-31` }
      : { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
  }
  return {
    from: isIN ? `${fyStart}-04-01` : `${y}-01-01`,
    to: today,
  };
}

const SYMBOLS = { INR: "₹", USD: "$", EUR: "€", GBP: "£", AED: "AED ", CAD: "CA$", AUD: "A$", SGD: "S$" };

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function fmtMoney(val, curr = "INR") {
  const n = Number(val || 0);
  const sym = SYMBOLS[curr] || `${curr} `;
  const abs = Math.abs(n);
  const locale = curr === "INR" ? "en-IN" : "en-US";
  const str = abs.toLocaleString(locale, { maximumFractionDigits: 0 });
  return `${n < 0 ? "-" : ""}${sym}${str}`;
}

function getPalette() {
  const isDark = currentTheme === "dark";
  return {
    text: isDark ? "#F8FAFC" : "#141413",
    muted: isDark ? "#9CA3AF" : "#57534E",
    grid: isDark ? "rgba(255,255,255,0.10)" : "#E7E2D8",
    tooltipBg: isDark ? "#1A1C20" : "#FFFFFF",
    tooltipBorder: isDark ? "#2C3038" : "#DDD8CE",
    revenue: isDark ? "#22C55E" : "#15803D",
    expense: isDark ? "#F97316" : "#C2410C",
    profit: isDark ? "#60A5FA" : "#1D4ED8",
    gold: isDark ? "#EAB308" : "#B45309",
    danger: isDark ? "#EF4444" : "#B91C1C",
    purple: isDark ? "#A78BFA" : "#4F46E5",
  };
}

function mountChart(id, option) {
  const el = document.getElementById(id);
  if (!el) return;
  let inst = charts.get(id);
  if (!inst) {
    inst = echarts.init(el, undefined, { renderer: "canvas" });
    charts.set(id, inst);
  }
  inst.setOption(option, true);
}

function renderDashboard(data) {
  if (!data || !data.kpis) return;
  currentData = data;
  const { meta, kpis, monthly_trends, sankey, expense_breakdown, ar_aging, client_profitability, thresholds, forecast_90d } = data;
  const curr = meta.base_currency || "INR";
  const pal = getPalette();

  document.getElementById("biz-title").textContent = meta.business || "Accounting Analytics";
  document.getElementById("period-subtitle").textContent =
    `${meta.from} to ${meta.to} · ${meta.basis.toUpperCase()} basis · ${curr}`;

  document.querySelectorAll(".basis-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.basis === meta.basis);
  });

  // KPI strip
  document.getElementById("kpi-revenue").textContent = fmtMoney(kpis.revenue, curr);
  document.getElementById("kpi-expenses").textContent = fmtMoney(kpis.expenses, curr);
  document.getElementById("kpi-profit").textContent = fmtMoney(kpis.net_profit, curr);
  document.getElementById("kpi-margin").textContent =
    kpis.net_margin_percent != null ? `${kpis.net_margin_percent.toFixed(1)}% margin` : "—";
  document.getElementById("kpi-cash").textContent = fmtMoney(kpis.bank_cash, curr);
  document.getElementById("kpi-ar").textContent = fmtMoney(kpis.open_ar, curr);
  document.getElementById("kpi-ar-count").textContent = `${kpis.open_invoices_count} open invoice${kpis.open_invoices_count === 1 ? "" : "s"}`;

  const commonTooltip = {
    backgroundColor: pal.tooltipBg,
    borderColor: pal.tooltipBorder,
    textStyle: { color: pal.text, fontSize: 12 },
  };

  // 1. Monthly Revenue vs Expenses & Net Profit
  mountChart("chart-trends", {
    tooltip: { ...commonTooltip, trigger: "axis" },
    legend: { top: 0, textStyle: { color: pal.muted, fontSize: 11 } },
    grid: { left: 56, right: 20, top: 36, bottom: 28 },
    xAxis: {
      type: "category",
      data: monthly_trends.map((m) => m.month),
      axisLabel: { color: pal.muted, fontSize: 11 },
      axisLine: { lineStyle: { color: pal.grid } },
    },
    yAxis: {
      type: "value",
      axisLabel: { color: pal.muted, fontSize: 11 },
      splitLine: { lineStyle: { color: pal.grid } },
    },
    series: [
      {
        name: "Revenue",
        type: "bar",
        barMaxWidth: 26,
        itemStyle: { color: pal.revenue, borderRadius: [4, 4, 0, 0] },
        data: monthly_trends.map((m) => m.revenue),
      },
      {
        name: "OPEX",
        type: "bar",
        barMaxWidth: 26,
        itemStyle: { color: pal.expense, borderRadius: [4, 4, 0, 0] },
        data: monthly_trends.map((m) => m.expenses),
      },
      {
        name: "Net Profit",
        type: "line",
        smooth: true,
        symbolSize: 7,
        lineStyle: { width: 2.5, color: pal.profit },
        itemStyle: { color: pal.profit },
        data: monthly_trends.map((m) => m.net_profit),
      },
    ],
  });

  // 2. Money Flow Sankey
  mountChart("chart-sankey", {
    tooltip: {
      ...commonTooltip,
      trigger: "item",
      formatter: (p) =>
        p.dataType === "edge"
          ? `${esc(p.data.source)} → ${esc(p.data.target)}: <strong>${esc(fmtMoney(p.data.value, curr))}</strong>`
          : `${esc(p.name)}: <strong>${esc(fmtMoney(p.value, curr))}</strong>`,
    },
    series: [
      {
        type: "sankey",
        emphasis: { focus: "adjacency" },
        left: 10,
        right: 90,
        top: 10,
        bottom: 10,
        nodeGap: 12,
        label: { color: pal.text, fontSize: 11 },
        lineStyle: { color: "gradient", curveness: 0.5, opacity: 0.45 },
        data: sankey.nodes.length ? sankey.nodes : [{ name: "No revenue in period" }],
        links: sankey.links,
      },
    ],
  });

  // 3. Client Profitability
  mountChart("chart-clients", {
    tooltip: { ...commonTooltip, trigger: "axis", axisPointer: { type: "shadow" } },
    legend: { top: 0, textStyle: { color: pal.muted, fontSize: 11 } },
    grid: { left: 110, right: 20, top: 32, bottom: 24 },
    xAxis: {
      type: "value",
      axisLabel: { color: pal.muted, fontSize: 11 },
      splitLine: { lineStyle: { color: pal.grid } },
    },
    yAxis: {
      type: "category",
      data: client_profitability.map((c) => c.client),
      axisLabel: { color: pal.text, fontSize: 11, width: 100, overflow: "truncate" },
    },
    series: [
      {
        name: "Net Revenue",
        type: "bar",
        itemStyle: { color: pal.revenue, borderRadius: [0, 4, 4, 0] },
        data: client_profitability.map((c) => c.net_revenue),
      },
      {
        name: "Contribution",
        type: "bar",
        itemStyle: { color: pal.profit, borderRadius: [0, 4, 4, 0] },
        data: client_profitability.map((c) => c.contribution),
      },
    ],
  });

  // 4. Expense Breakdown Donut
  mountChart("chart-expenses", {
    tooltip: {
      ...commonTooltip,
      trigger: "item",
      formatter: (p) => `${esc(p.name)}: <strong>${esc(fmtMoney(p.value, curr))}</strong> (${esc(p.percent)}%)`,
    },
    legend: { bottom: 0, textStyle: { color: pal.muted, fontSize: 11 } },
    series: [
      {
        type: "pie",
        radius: ["45%", "72%"],
        center: ["50%", "44%"],
        avoidLabelOverlap: true,
        label: { show: false },
        data: expense_breakdown.length
          ? expense_breakdown.map((e) => ({ name: e.category, value: e.amount }))
          : [{ name: "No OPEX", value: 0 }],
      },
    ],
  });

  // 5. AR Aging Bar
  const primaryAging = ar_aging.buckets_by_currency[curr] ||
    Object.values(ar_aging.buckets_by_currency)[0] || {
      current: 0,
      days_1_30: 0,
      days_31_60: 0,
      days_61_90: 0,
      days_90_plus: 0,
    };
  mountChart("chart-aging", {
    tooltip: { ...commonTooltip, trigger: "axis" },
    grid: { left: 52, right: 16, top: 20, bottom: 28 },
    xAxis: {
      type: "category",
      data: ["Current", "1–30d", "31–60d", "61–90d", "90d+"],
      axisLabel: { color: pal.muted, fontSize: 11 },
    },
    yAxis: {
      type: "value",
      axisLabel: { color: pal.muted, fontSize: 11 },
      splitLine: { lineStyle: { color: pal.grid } },
    },
    series: [
      {
        type: "bar",
        barMaxWidth: 34,
        data: [
          { value: primaryAging.current, itemStyle: { color: pal.revenue, borderRadius: [4, 4, 0, 0] } },
          { value: primaryAging.days_1_30, itemStyle: { color: pal.gold, borderRadius: [4, 4, 0, 0] } },
          { value: primaryAging.days_31_60, itemStyle: { color: pal.expense, borderRadius: [4, 4, 0, 0] } },
          { value: primaryAging.days_61_90, itemStyle: { color: pal.danger, borderRadius: [4, 4, 0, 0] } },
          { value: primaryAging.days_90_plus, itemStyle: { color: "#991b1b", borderRadius: [4, 4, 0, 0] } },
        ],
      },
    ],
  });

  // 6. Jurisdiction-Aware Gauges (India GST/44ADA, UK/UAE VAT, US/Global Health)
  const gaugeTitleEl = document.getElementById("gauge-title");
  if (gaugeTitleEl && thresholds.title) gaugeTitleEl.textContent = thresholds.title;
  const g1 = thresholds.gauges?.[0] || { name: "GST ₹20L", value: Number((thresholds.gst_percent || 0).toFixed(1)), warnAt: 75, tone: "revenue" };
  const g2 = thresholds.gauges?.[1] || { name: "44ADA ₹75L", value: Number((thresholds.ada_percent || 0).toFixed(1)), warnAt: 85, tone: "profit" };
  const toneColor = (g) => {
    if (g.warnAt != null && g.value >= g.warnAt) return pal.danger;
    return g.tone === "profit" ? pal.profit : pal.revenue;
  };
  mountChart("chart-gauge", {
    tooltip: commonTooltip,
    series: [
      {
        name: g1.name,
        type: "gauge",
        center: ["28%", "58%"],
        radius: "78%",
        startAngle: 200,
        endAngle: -20,
        min: 0,
        max: 100,
        progress: { show: true, width: 10, itemStyle: { color: toneColor(g1) } },
        axisLine: { lineStyle: { width: 10, color: [[1, pal.grid]] } },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { show: false },
        pointer: { show: false },
        title: { offsetCenter: [0, "34%"], color: pal.muted, fontSize: 11 },
        detail: { valueAnimation: true, offsetCenter: [0, "-4%"], fontSize: 18, color: pal.text, formatter: "{value}%" },
        data: [{ value: g1.value, name: g1.name }],
      },
      {
        name: g2.name,
        type: "gauge",
        center: ["72%", "58%"],
        radius: "78%",
        startAngle: 200,
        endAngle: -20,
        min: 0,
        max: 100,
        progress: { show: true, width: 10, itemStyle: { color: toneColor(g2) } },
        axisLine: { lineStyle: { width: 10, color: [[1, pal.grid]] } },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { show: false },
        pointer: { show: false },
        title: { offsetCenter: [0, "34%"], color: pal.muted, fontSize: 11 },
        detail: { valueAnimation: true, offsetCenter: [0, "-4%"], fontSize: 18, color: pal.text, formatter: "{value}%" },
        data: [{ value: g2.value, name: g2.name }],
      },
    ],
  });

  // 90-day forecast summary strip
  document.getElementById("forecast-strip").innerHTML = [
    ["Bank Cash", fmtMoney(forecast_90d.current_cash, curr)],
    ["+ Open AR", fmtMoney(forecast_90d.open_receivables, curr)],
    ["+ 90d Retainers", fmtMoney(forecast_90d.projected_recurring_inflow, curr)],
    ["− 90d Subs", fmtMoney(forecast_90d.projected_subscription_outflow, curr)],
    ["= 90d Projected", fmtMoney(forecast_90d.projected_cash_position, curr)],
  ]
    .map(([l, v]) => `<div class="f-item"><span>${esc(l)}</span><strong>${esc(v)}</strong></div>`)
    .join("");

  // Overdue list (clickable for instant follow-up drill-down)
  const tbody = document.getElementById("overdue-body");
  if (!ar_aging.top_overdue.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="muted">All issued invoices are settled.</td></tr>';
  } else {
    tbody.innerHTML = ar_aging.top_overdue
      .map((r) => {
        const statusStr = r.days_overdue > 0 ? `${Number(r.days_overdue)}d overdue` : `Due ${esc(r.due_date)}`;
        const balStr = fmtMoney(r.balance, r.currency);
        return `<tr class="clickable" data-inv="${esc(r.number)}" data-client="${esc(r.client)}" data-bal="${esc(balStr)}" data-status="${esc(statusStr)}"><td>${esc(r.number)}</td><td>${esc(r.client)}</td><td>${statusStr}<span class="act-link">Follow up →</span></td><td class="num">${esc(balStr)}</td></tr>`;
      })
      .join("");
  }

  // Click-to-drill-down on Client Profitability bars
  const clientChart = charts.get("chart-clients");
  if (clientChart) {
    clientChart.off("click");
    clientChart.on("click", (params) => {
      if (params?.name) {
        sendPromptToHost(
          `Show me a detailed profitability, payment history, and open-invoice breakdown for client "${params.name}".`,
        );
      }
    });
  }
}

async function reloadWith(overrides = {}) {
  const statusEl = document.getElementById("status-pill");
  if (statusEl) statusEl.textContent = "Refreshing…";
  try {
    const args = {
      ...(overrides.from ? { from: overrides.from } : currentData?.meta?.from ? { from: currentData.meta.from } : {}),
      ...(overrides.to ? { to: overrides.to } : currentData?.meta?.to ? { to: currentData.meta.to } : {}),
      basis: overrides.basis || currentData?.meta?.basis || "accrual",
    };
    const res = await app.callServerTool({ name: "analytics_dashboard", arguments: args });
    if (res?.structuredContent) renderDashboard(res.structuredContent);
    if (statusEl) statusEl.textContent = "Live SQLite";
  } catch {
    if (statusEl) statusEl.textContent = "Refresh failed";
  }
}

// Register handlers BEFORE connect()
app.ontoolinput = () => {
  const statusEl = document.getElementById("status-pill");
  if (statusEl) statusEl.textContent = "Loading…";
};
app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    renderDashboard(result.structuredContent);
    const statusEl = document.getElementById("status-pill");
    if (statusEl) statusEl.textContent = "Live SQLite";
  }
};
app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) {
    currentTheme = ctx.theme;
    applyDocumentTheme(ctx.theme);
  }
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (currentData) renderDashboard(currentData);
};

window.addEventListener("resize", () => {
  for (const inst of charts.values()) inst.resize();
});

document.addEventListener("click", (e) => {
  const rangeBtn = e.target.closest(".range-btn");
  if (rangeBtn) {
    currentRange = rangeBtn.dataset.range;
    document.querySelectorAll(".range-btn").forEach((b) => b.classList.toggle("active", b === rangeBtn));
    const { from, to } = computeDateRange(currentRange, currentData?.meta);
    reloadWith({ from, to });
    return;
  }
  const basisBtn = e.target.closest(".basis-btn");
  if (basisBtn) {
    reloadWith({ basis: basisBtn.dataset.basis });
    return;
  }
  if (e.target.closest("#refresh-btn")) {
    reloadWith();
    return;
  }
  if (e.target.closest("#print-btn")) {
    window.print();
    return;
  }
  const overdueRow = e.target.closest("tr.clickable");
  if (overdueRow) {
    const { inv, client, bal, status } = overdueRow.dataset;
    sendPromptToHost(
      `Draft a polite payment reminder email for ${client} regarding invoice ${inv} (outstanding balance ${bal}, ${status}).`,
    );
    return;
  }
  if (e.target.closest("#ask-ai-btn")) {
    sendPromptToHost(
      "Review my current analytics dashboard: highlight overdue collections, margin drivers, and my top 3 financial actions for this week.",
    );
  }
});

(async () => {
  if (globalThis.__BRD_PREVIEW_DATA__) {
    renderDashboard(globalThis.__BRD_PREVIEW_DATA__);
    const statusEl = document.getElementById("status-pill");
    if (statusEl) statusEl.textContent = "Live SQLite";
    return;
  }
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) {
    currentTheme = ctx.theme;
    applyDocumentTheme(ctx.theme);
  }
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  const caps = app.getHostCapabilities();
  if (!caps?.message) {
    const askBtn = document.getElementById("ask-ai-btn");
    if (askBtn) askBtn.style.display = "none";
  }
})();

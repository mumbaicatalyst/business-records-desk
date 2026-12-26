/**
 * Deterministic analytics aggregator for the interactive ECharts MCP App dashboard.
 * Computes monthly revenue/expenses/net cash flow, money-flow Sankey, AR aging,
 * client profitability, India GST (20L) & 44ADA (50L/75L) threshold gauges, and
 * 90-day cash runway forecast using integer BigInt minor units.
 */
import { date as validDate } from "./money.mjs";
import {
  buildArAging,
  buildBalanceSheet,
  buildCashForecast,
  buildClientProfitability,
  buildProfitAndLoss,
} from "./financial-reports.mjs";

const toMajor = (minorBigInt) => Number(BigInt(minorBigInt)) / 100;

function monthRange(from, to) {
  const out = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const endY = Number(to.slice(0, 4));
  const endM = Number(to.slice(5, 7));
  let guard = 0;
  while ((y < endY || (y === endY && m <= endM)) && guard++ < 60) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

export function buildAnalyticsDashboard({
  snapshot,
  today,
  from,
  to,
  basis = "accrual",
}) {
  validDate(today);
  const fyYear = Number(today.slice(0, 4));
  const fyMonth = Number(today.slice(5, 7));
  const fyStart = fyMonth >= 4 ? fyYear : fyYear - 1;
  const defaultFrom =
    snapshot.settings?.taxJurisdiction === "IN"
      ? `${fyStart}-04-01`
      : `${fyYear}-01-01`;
  const rangeFrom = from ? validDate(from) : defaultFrom;
  const rangeTo = to ? validDate(to) : today;
  if (rangeFrom > rangeTo) throw Error("Start date cannot be after end date.");
  if (!["accrual", "cash"].includes(basis)) throw Error("Choose accrual or cash basis.");

  const baseCurrency = snapshot.settings?.baseCurrency || "INR";
  const journal = snapshot.journal || [];
  const invoices = snapshot.invoices || [];
  const expenses = snapshot.expenses || [];
  const payments = snapshot.payments || [];
  const creditNotes = snapshot.creditNotes || [];
  const clients = snapshot.clients || [];
  const projects = snapshot.projects || [];
  const subscriptions = snapshot.subscriptions || [];
  const recurring = snapshot.recurringInvoices || [];

  const pnl = buildProfitAndLoss({
    journal,
    payments,
    expenses,
    from: rangeFrom,
    to: rangeTo,
    basis,
    baseCurrency,
  });
  const bs = buildBalanceSheet({ journal, asOf: rangeTo, baseCurrency });
  const aging = buildArAging({ invoices, payments, creditNotes, clients, asOf: rangeTo });
  const profitability = buildClientProfitability({
    invoices,
    payments,
    expenses,
    creditNotes,
    clients,
    projects,
    from: rangeFrom,
    to: rangeTo,
    baseCurrency,
  });

  // 1. Monthly trend series
  const months = monthRange(rangeFrom, rangeTo);
  const monthlyMap = new Map(
    months.map((m) => [m, { month: m, revenue: 0n, expenses: 0n, cash_in: 0n, capex: 0n }]),
  );

  for (const p of payments) {
    if (p.date < rangeFrom || p.date > rangeTo) continue;
    const bucket = monthlyMap.get(p.date.slice(0, 7));
    if (bucket) bucket.cash_in += BigInt(p.base || 0);
  }

  if (basis === "cash") {
    for (const p of payments) {
      if (p.date < rangeFrom || p.date > rangeTo) continue;
      const bucket = monthlyMap.get(p.date.slice(0, 7));
      if (bucket) bucket.revenue += BigInt(p.base || 0);
    }
    for (const e of expenses) {
      if (!e.paid) continue;
      const eff = e.paid_date || e.date;
      if (eff < rangeFrom || eff > rangeTo) continue;
      const bucket = monthlyMap.get(eff.slice(0, 7));
      if (!bucket) continue;
      if (e.expenditure_type === "CAPEX") bucket.capex += BigInt(e.base || 0);
      else bucket.expenses += BigInt(e.base || 0);
    }
  } else {
    for (const line of journal) {
      if (line.date < rangeFrom || line.date > rangeTo) continue;
      const bucket = monthlyMap.get(line.date.slice(0, 7));
      if (!bucket) continue;
      const amt = BigInt(line.amount);
      if (line.account === "Consulting revenue") bucket.revenue += -amt;
      else if (line.account.startsWith("Expense:")) bucket.expenses += amt;
      else if (line.account === "Assets:Fixed assets" && amt > 0n) bucket.capex += amt;
    }
  }

  const monthly_trends = [...monthlyMap.values()].map((m) => ({
    month: m.month,
    revenue: toMajor(m.revenue),
    expenses: toMajor(m.expenses),
    net_profit: toMajor(m.revenue - m.expenses),
    cash_in: toMajor(m.cash_in),
    capex: toMajor(m.capex),
  }));

  // 2. Money-flow Sankey (Clients -> Gross Revenue -> OPEX categories / Net Profit)
  const sankeyNodes = new Set();
  const sankeyLinks = [];
  const totalRevMinor = BigInt(pnl.revenue_minor || "0");
  if (totalRevMinor > 0n) {
    sankeyNodes.add("Total Revenue");
    for (const c of profitability.clients.slice(0, 8)) {
      const val = BigInt(c.net_revenue_minor || "0");
      if (val > 0n) {
        const label = `Client: ${c.client}`;
        sankeyNodes.add(label);
        sankeyLinks.push({ source: label, target: "Total Revenue", value: toMajor(val) });
      }
    }
    for (const [cat, minorStr] of Object.entries(pnl.expenses_by_category_minor || {})) {
      const val = BigInt(minorStr || "0");
      if (val > 0n) {
        const label = `OPEX: ${cat}`;
        sankeyNodes.add(label);
        sankeyLinks.push({ source: "Total Revenue", target: label, value: toMajor(val) });
      }
    }
    const netMinor = BigInt(pnl.net_profit_minor || "0");
    if (netMinor > 0n) {
      sankeyNodes.add("Net Profit");
      sankeyLinks.push({ source: "Total Revenue", target: "Net Profit", value: toMajor(netMinor) });
    }
  }

  // 3. Expense breakdown by category
  const expense_breakdown = Object.entries(pnl.expenses_by_category_minor || {})
    .map(([category, minorStr]) => ({ category, amount: toMajor(minorStr) }))
    .filter((x) => x.amount > 0)
    .sort((a, b) => b.amount - a.amount);

  // 4. Jurisdiction-aware thresholds & health gauges
  const jurisdiction = snapshot.settings?.taxJurisdiction || "IN";
  const periodFrom = jurisdiction === "IN" ? `${fyStart}-04-01` : `${fyYear}-01-01`;
  const periodTo = jurisdiction === "IN" ? `${fyStart + 1}-03-31` : `${fyYear}-12-31`;
  let fyIssuedBase = 0n;
  let fyDraftBase = 0n;
  let fyCollectedBase = 0n;
  for (const inv of invoices) {
    if (inv.date >= periodFrom && inv.date <= periodTo && Number.isSafeInteger(inv.base)) {
      if (inv.status === "issued") fyIssuedBase += BigInt(inv.base);
      else if (inv.status === "draft") fyDraftBase += BigInt(inv.base);
    }
  }
  for (const p of payments) {
    if (p.date >= periodFrom && p.date <= periodTo && Number.isSafeInteger(p.base)) {
      fyCollectedBase += BigInt(p.base);
    }
  }
  const fyTotalWithDrafts = fyIssuedBase + fyDraftBase;
  const gstThreshold = 200_000_000n; // ₹20,00,000
  const adaDigitalThreshold = 750_000_000n; // ₹75,00,000
  const gstPercent = Number((fyIssuedBase * 10000n) / gstThreshold) / 100;
  const adaPercent = Number((fyIssuedBase * 10000n) / adaDigitalThreshold) / 100;
  const collectionPercent =
    fyIssuedBase > 0n
      ? Math.min(100, Number((fyCollectedBase * 10000n) / fyIssuedBase) / 100)
      : 0;
  const marginPercent = Math.max(0, Math.min(100, Number(pnl.net_margin_percent || 0)));

  let thresholdTitle = "Business Health (Margin · Collections)";
  let gauges = [
    { name: "Net Margin", value: Number(marginPercent.toFixed(1)), warnAt: null, tone: "revenue" },
    { name: "Collected", value: Number(collectionPercent.toFixed(1)), warnAt: null, tone: "profit" },
  ];
  if (jurisdiction === "IN") {
    thresholdTitle = "India Tax Thresholds (GST ₹20L · 44ADA ₹75L)";
    gauges = [
      { name: "GST ₹20L", value: Number(gstPercent.toFixed(1)), warnAt: 75, tone: "revenue" },
      { name: "44ADA ₹75L", value: Number(adaPercent.toFixed(1)), warnAt: 85, tone: "profit" },
    ];
  } else if (jurisdiction === "UK") {
    const vatPct = Number((fyIssuedBase * 10000n) / 9_000_000n) / 100; // £90,000
    thresholdTitle = "UK VAT Threshold (£90k) & Net Margin";
    gauges = [
      { name: "VAT £90k", value: Number(vatPct.toFixed(1)), warnAt: 75, tone: "revenue" },
      { name: "Net Margin", value: Number(marginPercent.toFixed(1)), warnAt: null, tone: "profit" },
    ];
  } else if (jurisdiction === "AE") {
    const vatPct = Number((fyIssuedBase * 10000n) / 37_500_000n) / 100; // AED 375,000
    thresholdTitle = "UAE VAT Threshold (AED 375k) & Net Margin";
    gauges = [
      { name: "VAT AED 375k", value: Number(vatPct.toFixed(1)), warnAt: 75, tone: "revenue" },
      { name: "Net Margin", value: Number(marginPercent.toFixed(1)), warnAt: null, tone: "profit" },
    ];
  }

  // 5. 90-day cash forecast (Bank clearing + Account:* + open AR + recurring - unpaid bills - subscriptions - tax reserve)
  const bankCashMinor = Object.entries(bs.assets_minor || {})
    .filter(([acc]) => acc === "Bank clearing" || acc.startsWith("Account:"))
    .reduce((sum, [, val]) => sum + BigInt(val || "0"), 0n);
  const openArMinor = BigInt(bs.assets_minor?.["Accounts receivable"] || "0");
  const tdsRecMinor = BigInt(bs.assets_minor?.["Tax credits receivable"] || "0");
  const forecast90 = buildCashForecast({
    journal,
    invoices,
    payments,
    creditNotes,
    recurringInvoices: recurring,
    expenses,
    subscriptions,
    asOf: today,
    horizonDays: 90,
    baseCurrency,
    jurisdiction,
  });
  const monthlyRecurringBase = recurring
    .filter((r) => r.active)
    .reduce((sum, r) => {
      const lines = typeof r.lines === "string" ? JSON.parse(r.lines || "[]") : r.lines || [];
      const lineTotal = lines.reduce((s, l) => s + BigInt(l.amount || 0), 0n);
      const factor = r.frequency === "monthly" ? 3n : r.frequency === "quarterly" ? 1n : 0n;
      return sum + lineTotal * factor;
    }, 0n);
  const subs90d = subscriptions
    .filter((s) => s.active)
    .reduce((sum, s) => {
      const factor = s.frequency === "monthly" ? 3n : s.frequency === "quarterly" ? 1n : 0n;
      return sum + BigInt(s.amount || 0) * factor;
    }, 0n);

  const kpis = {
    revenue: toMajor(pnl.revenue_minor || "0"),
    expenses: toMajor(pnl.total_expenses_minor || "0"),
    net_profit: toMajor(pnl.net_profit_minor || "0"),
    net_margin_percent: pnl.net_margin_percent,
    bank_cash: toMajor(bankCashMinor),
    open_ar: toMajor(openArMinor),
    tds_receivable: toMajor(tdsRecMinor),
    open_invoices_count: aging.open_count,
  };

  return {
    meta: {
      business: snapshot.settings?.business || "Business Workspace",
      base_currency: baseCurrency,
      tax_jurisdiction: snapshot.settings?.taxJurisdiction || "IN",
      basis,
      from: rangeFrom,
      to: rangeTo,
      today,
      fy_label: `${fyStart}-${fyStart + 1}`,
    },
    kpis,
    monthly_trends,
    sankey: {
      nodes: [...sankeyNodes].map((name) => ({ name })),
      links: sankeyLinks,
    },
    expense_breakdown,
    ar_aging: {
      open_count: aging.open_count,
      buckets_by_currency: Object.fromEntries(
        Object.entries(aging.buckets_minor || {}).map(([curr, b]) => [
          curr,
          {
            current: toMajor(b.current),
            days_1_30: toMajor(b.days_1_30),
            days_31_60: toMajor(b.days_31_60),
            days_61_90: toMajor(b.days_61_90),
            days_90_plus: toMajor(b.days_90_plus),
            total: toMajor(b.total),
          },
        ]),
      ),
      top_overdue: aging.items.slice(0, 8).map((item) => ({
        number: item.number,
        client: item.client,
        currency: item.currency,
        balance: toMajor(item.balance_minor),
        days_overdue: item.days_overdue,
        due_date: item.due_date,
      })),
    },
    client_profitability: profitability.clients.slice(0, 10).map((c) => ({
      client: c.client,
      net_revenue: toMajor(c.net_revenue_minor),
      collected: toMajor(c.collected_minor),
      allocated_opex: toMajor(c.allocated_opex_minor),
      contribution: toMajor(c.contribution_minor),
      margin_percent: c.margin_percent,
    })),
    thresholds: {
      title: thresholdTitle,
      gauges,
      gst_issued: toMajor(fyIssuedBase),
      gst_projected: toMajor(fyTotalWithDrafts),
      gst_limit: toMajor(gstThreshold),
      gst_percent: gstPercent,
      ada_issued: toMajor(fyIssuedBase),
      ada_limit: toMajor(adaDigitalThreshold),
      ada_percent: adaPercent,
      collection_percent: collectionPercent,
    },
    forecast_90d: {
      current_cash: toMajor(bankCashMinor),
      open_receivables: toMajor(openArMinor),
      projected_recurring_inflow: toMajor(monthlyRecurringBase),
      projected_subscription_outflow: toMajor(subs90d),
      projected_cash_position: toMajor(forecast90.projected_ending_cash_minor),
      estimated_tax_reserve: toMajor(forecast90.estimated_tax_reserve_minor),
      spendable_cash: toMajor(forecast90.spendable_cash_minor),
      runway_months: forecast90.runway_months,
      buckets: forecast90.buckets,
    },
  };
}

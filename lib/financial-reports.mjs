/**
 * Deterministic server-computed financial statements and accountant pack builders.
 * All arithmetic uses integer BigInt minor units.
 */
import { date as validDate } from "./money.mjs";

const dayMs = 86_400_000;
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / dayMs);

function decimal(minorBigInt) {
  const neg = minorBigInt < 0n;
  const abs = neg ? -minorBigInt : minorBigInt;
  const whole = (abs / 100n).toString();
  const frac = (abs % 100n).toString().padStart(2, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

export function buildProfitAndLoss({
  journal = [],
  payments = [],
  expenses = [],
  from,
  to,
  basis = "accrual",
  baseCurrency = "INR",
}) {
  validDate(from);
  validDate(to);
  if (from > to) throw Error("Start date cannot be after end date.");
  if (!["accrual", "cash"].includes(basis)) throw Error("Choose accrual or cash basis.");

  if (basis === "cash") {
    let cashRevenue = 0n;
    for (const p of payments) {
      if (p.date >= from && p.date <= to) {
        cashRevenue += BigInt(p.base || 0);
      }
    }
    const byCategory = {};
    let totalExpenses = 0n;
    for (const e of expenses) {
      if (e.expenditure_type === "CAPEX") continue;
      if (!e.paid) continue;
      const effDate = e.paid_date || e.date;
      if (effDate >= from && effDate <= to) {
        const amt = BigInt(e.base || 0);
        byCategory[e.category] = (byCategory[e.category] || 0n) + amt;
        totalExpenses += amt;
      }
    }
    const netProfit = cashRevenue - totalExpenses;
    const marginPct = cashRevenue > 0n ? Number((netProfit * 10000n) / cashRevenue) / 100 : null;
    return {
      report: "profit_and_loss",
      basis: "cash",
      from,
      to,
      currency: baseCurrency,
      revenue_minor: cashRevenue.toString(),
      revenue_formatted: decimal(cashRevenue),
      expenses_by_category_minor: Object.fromEntries(
        Object.entries(byCategory)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, v.toString()]),
      ),
      total_expenses_minor: totalExpenses.toString(),
      total_expenses_formatted: decimal(totalExpenses),
      net_profit_minor: netProfit.toString(),
      net_profit_formatted: decimal(netProfit),
      net_margin_percent: marginPct,
      note: "Cash basis: collected payments minus paid operating expenses (excludes CAPEX).",
    };
  }

  // Accrual basis from balanced double-entry journal
  let revenue = 0n;
  let fxGainLoss = 0n;
  const expenseMap = {};
  let totalExpenses = 0n;

  for (const line of journal) {
    if (line.date < from || line.date > to) continue;
    const amt = BigInt(line.amount);
    if (line.account === "Consulting revenue") {
      // Revenue is credit-normal (negative in journal)
      revenue += -amt;
    } else if (line.account === "FX gain/loss") {
      // Credit is gain (-amt), debit is loss (+amt)
      fxGainLoss += -amt;
    } else if (line.account.startsWith("Expense:")) {
      const cat = line.account.slice("Expense:".length);
      expenseMap[cat] = (expenseMap[cat] || 0n) + amt;
      totalExpenses += amt;
    }
  }

  const totalIncome = revenue + fxGainLoss;
  const netProfit = totalIncome - totalExpenses;
  const marginPct = totalIncome > 0n ? Number((netProfit * 10000n) / totalIncome) / 100 : null;

  return {
    report: "profit_and_loss",
    basis: "accrual",
    from,
    to,
    currency: baseCurrency,
    revenue_minor: revenue.toString(),
    revenue_formatted: decimal(revenue),
    fx_gain_loss_minor: fxGainLoss.toString(),
    fx_gain_loss_formatted: decimal(fxGainLoss),
    total_income_minor: totalIncome.toString(),
    total_income_formatted: decimal(totalIncome),
    expenses_by_category_minor: Object.fromEntries(
      Object.entries(expenseMap)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, v.toString()]),
    ),
    total_expenses_minor: totalExpenses.toString(),
    total_expenses_formatted: decimal(totalExpenses),
    net_profit_minor: netProfit.toString(),
    net_profit_formatted: decimal(netProfit),
    net_margin_percent: marginPct,
    note: "Accrual basis computed directly from the double-entry journal (excludes CAPEX and GST collected).",
  };
}

export function buildBalanceSheet({ journal = [], asOf, baseCurrency = "INR" }) {
  validDate(asOf);
  const balances = {};
  for (const line of journal) {
    if (line.date > asOf) continue;
    balances[line.account] = (balances[line.account] || 0n) + BigInt(line.amount);
  }

  const assets = {};
  const liabilities = {};
  const equity = {};
  let retainedEarnings = 0n;

  for (const [account, bal] of Object.entries(balances)) {
    if (bal === 0n) continue;
    if (
      account === "Bank clearing" ||
      account === "Accounts receivable" ||
      account === "Tax credits receivable" ||
      account.startsWith("Assets:")
    ) {
      assets[account] = bal;
    } else if (
      account === "Accounts payable" ||
      account === "GST collected" ||
      account === "Client refunds payable" ||
      account.startsWith("Liability:")
    ) {
      // Credit-normal liabilities reported as positive numbers
      liabilities[account] = -bal;
    } else if (account === "Owner capital" || account === "Owner drawings") {
      // Credit-normal equity reported as positive (drawings debit reduces equity)
      equity[account] = -bal;
    } else if (
      account === "Consulting revenue" ||
      account === "FX gain/loss" ||
      account.startsWith("Expense:")
    ) {
      // Revenue (-), Expenses (+): net profit = -bal
      retainedEarnings += -bal;
    } else {
      // Fallback: debit balance -> asset, credit balance -> liability
      if (bal > 0n) assets[account] = bal;
      else liabilities[account] = -bal;
    }
  }

  if (retainedEarnings !== 0n) {
    equity["Retained earnings (net profit)"] = retainedEarnings;
  }

  const sumValues = (obj) => Object.values(obj).reduce((s, v) => s + v, 0n);
  const totalAssets = sumValues(assets);
  const totalLiabilities = sumValues(liabilities);
  const totalEquity = sumValues(equity);
  const balancedCheck = totalAssets === totalLiabilities + totalEquity;

  const fmtMap = (obj) =>
    Object.fromEntries(
      Object.entries(obj)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, v.toString()]),
    );

  return {
    report: "balance_sheet",
    as_of: asOf,
    currency: baseCurrency,
    assets_minor: fmtMap(assets),
    total_assets_minor: totalAssets.toString(),
    total_assets_formatted: decimal(totalAssets),
    liabilities_minor: fmtMap(liabilities),
    total_liabilities_minor: totalLiabilities.toString(),
    total_liabilities_formatted: decimal(totalLiabilities),
    equity_minor: fmtMap(equity),
    total_equity_minor: totalEquity.toString(),
    total_equity_formatted: decimal(totalEquity),
    equation_balanced: balancedCheck,
    note: "Assets = Liabilities + Equity verified directly from the double-entry journal.",
  };
}

export function buildArAging({
  invoices = [],
  payments = [],
  creditNotes = [],
  clients = [],
  asOf,
}) {
  validDate(asOf);
  const clientMap = new Map(clients.map((c) => [c.id, c.name]));
  const paidByInvoice = new Map();
  for (const p of payments) {
    if (p.date > asOf) continue;
    paidByInvoice.set(
      p.invoice_id,
      (paidByInvoice.get(p.invoice_id) || 0n) + BigInt(p.amount) + BigInt(p.bank_charges || 0),
    );
  }
  const creditByInvoice = new Map();
  for (const cn of creditNotes) {
    if (cn.date > asOf || cn.status === "cancelled") continue;
    creditByInvoice.set(cn.invoice_id, (creditByInvoice.get(cn.invoice_id) || 0n) + BigInt(cn.total));
  }

  const bucketsByCurrency = {};
  const ensureCurrency = (curr) => {
    if (!bucketsByCurrency[curr]) {
      bucketsByCurrency[curr] = {
        current: 0n,
        days_1_30: 0n,
        days_31_60: 0n,
        days_61_90: 0n,
        days_90_plus: 0n,
        total: 0n,
      };
    }
    return bucketsByCurrency[curr];
  };

  const openItems = [];
  for (const inv of invoices) {
    if (inv.status !== "issued" || inv.date > asOf) continue;
    const paid = paidByInvoice.get(inv.id) || 0n;
    const withheld = (inv.withholdings || [])
      .filter((w) => w.date <= asOf)
      .reduce((s, w) => s + BigInt(w.amount), 0n);
    const credited = creditByInvoice.get(inv.id) || 0n;
    const balance = BigInt(inv.total) - paid - withheld - credited;
    if (balance <= 0n) continue;

    const overdueDays = inv.due ? Math.max(0, daysBetween(inv.due, asOf)) : 0;
    const bucket =
      overdueDays === 0
        ? "current"
        : overdueDays <= 30
          ? "days_1_30"
          : overdueDays <= 60
            ? "days_31_60"
            : overdueDays <= 90
              ? "days_61_90"
              : "days_90_plus";

    const b = ensureCurrency(inv.currency);
    b[bucket] += balance;
    b.total += balance;

    openItems.push({
      invoice_id: inv.id,
      number: inv.number,
      client_id: inv.client_id,
      client: clientMap.get(inv.client_id) || "Unknown",
      issue_date: inv.date,
      due_date: inv.due,
      currency: inv.currency,
      balance_minor: balance.toString(),
      days_overdue: overdueDays,
      bucket,
    });
  }

  openItems.sort((a, b) => b.days_overdue - a.days_overdue || a.due_date.localeCompare(b.due_date));

  return {
    report: "ar_aging",
    as_of: asOf,
    open_count: openItems.length,
    buckets_minor: Object.fromEntries(
      Object.entries(bucketsByCurrency).map(([curr, b]) => [
        curr,
        Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.toString()])),
      ]),
    ),
    items: openItems,
  };
}

export function buildClientProfitability({
  invoices = [],
  payments = [],
  expenses = [],
  creditNotes = [],
  clients = [],
  projects = [],
  from,
  to,
  baseCurrency = "INR",
}) {
  validDate(from);
  validDate(to);
  if (from > to) throw Error("Start date cannot be after end date.");

  const projectNames = new Map(projects.map((p) => [p.id, p.name]));
  const rows = new Map();
  const ensure = (clientId, name) => {
    if (!rows.has(clientId)) {
      rows.set(clientId, {
        client_id: clientId,
        client: name,
        invoiced_base: 0n,
        credited_base: 0n,
        collected_base: 0n,
        allocated_opex_base: 0n,
        projects: new Map(),
      });
    }
    return rows.get(clientId);
  };
  for (const c of clients) ensure(c.id, c.name);

  const invById = new Map();
  for (const inv of invoices) {
    invById.set(inv.id, inv);
    if (inv.status !== "issued" || inv.date < from || inv.date > to) continue;
    const entry = ensure(inv.client_id, clients.find((c) => c.id === inv.client_id)?.name || "Unknown");
    const netBase = BigInt(inv.base || 0);
    entry.invoiced_base += netBase;
    if (inv.project_id) {
      const p = entry.projects.get(inv.project_id) || { invoiced: 0n, opex: 0n };
      p.invoiced += netBase;
      entry.projects.set(inv.project_id, p);
    }
  }

  for (const cn of creditNotes) {
    if (cn.status === "cancelled" || cn.date < from || cn.date > to) continue;
    const entry = ensure(cn.client_id, clients.find((c) => c.id === cn.client_id)?.name || "Unknown");
    entry.credited_base += BigInt(cn.base || 0);
  }

  for (const p of payments) {
    if (p.date < from || p.date > to) continue;
    const inv = invById.get(p.invoice_id);
    if (!inv) continue;
    const entry = ensure(inv.client_id, clients.find((c) => c.id === inv.client_id)?.name || "Unknown");
    entry.collected_base += BigInt(p.base || 0);
  }

  let unallocatedOverhead = 0n;
  for (const e of expenses) {
    if (e.expenditure_type === "CAPEX" || e.date < from || e.date > to) continue;
    for (const alloc of e.allocations || []) {
      const amt = BigInt(alloc.base || 0);
      if (!alloc.client_id) {
        unallocatedOverhead += amt;
        continue;
      }
      const entry = ensure(alloc.client_id, clients.find((c) => c.id === alloc.client_id)?.name || "Unknown");
      entry.allocated_opex_base += amt;
      if (alloc.project_id) {
        const p = entry.projects.get(alloc.project_id) || { invoiced: 0n, opex: 0n };
        p.opex += amt;
        entry.projects.set(alloc.project_id, p);
      }
    }
  }

  const clientList = [...rows.values()]
    .map((r) => {
      const netRevenue = r.invoiced_base - r.credited_base;
      const contribution = netRevenue - r.allocated_opex_base;
      const marginPct = netRevenue > 0n ? Number((contribution * 10000n) / netRevenue) / 100 : null;
      return {
        client_id: r.client_id,
        client: r.client,
        invoiced_minor: r.invoiced_base.toString(),
        credited_minor: r.credited_base.toString(),
        net_revenue_minor: netRevenue.toString(),
        collected_minor: r.collected_base.toString(),
        allocated_opex_minor: r.allocated_opex_base.toString(),
        contribution_minor: contribution.toString(),
        margin_percent: marginPct,
        projects: [...r.projects.entries()].map(([pid, v]) => ({
          project_id: pid,
          project: projectNames.get(pid) || pid,
          invoiced_minor: v.invoiced.toString(),
          allocated_opex_minor: v.opex.toString(),
          contribution_minor: (v.invoiced - v.opex).toString(),
        })),
      };
    })
    .filter((r) => r.invoiced_minor !== "0" || r.allocated_opex_minor !== "0" || r.collected_minor !== "0")
    .sort((a, b) => Number(BigInt(b.contribution_minor) - BigInt(a.contribution_minor)));

  return {
    report: "client_profitability",
    from,
    to,
    currency: baseCurrency,
    unallocated_overhead_minor: unallocatedOverhead.toString(),
    clients: clientList,
  };
}

export function toCsv(headers, rows) {
  const escCell = (v) => {
    const s = String(v ?? "");
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [headers.map(escCell).join(","), ...rows.map((r) => r.map(escCell).join(","))].join("\n") + "\n";
}

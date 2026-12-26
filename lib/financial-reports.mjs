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

function addDaysIso(iso, days) {
  const t = Date.parse(`${iso}T12:00:00Z`);
  if (Number.isNaN(t)) return iso;
  return new Date(t + days * dayMs).toISOString().slice(0, 10);
}

function advanceRecurringDate(iso, frequency) {
  const [y, m, d] = iso.split("-").map(Number);
  if (frequency === "weekly") return addDaysIso(iso, 7);
  if (frequency === "biweekly") return addDaysIso(iso, 14);
  const addMonths = frequency === "quarterly" ? 3 : frequency === "yearly" || frequency === "annual" ? 12 : 1;
  const targetMonth = m - 1 + addMonths;
  const ty = y + Math.floor(targetMonth / 12);
  const tm = ((targetMonth % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return `${String(ty).padStart(4, "0")}-${String(tm + 1).padStart(2, "0")}-${String(Math.min(d, maxDay)).padStart(2, "0")}`;
}

export function buildClientStatement({
  client,
  invoices = [],
  payments = [],
  creditNotes = [],
  from,
  to,
  baseCurrency = "INR",
}) {
  if (!client) throw Error("Client not found.");
  if (from) validDate(from);
  if (to) validDate(to);
  if (from && to && from > to) throw Error("Start date cannot be after end date.");

  const clientInvoices = invoices.filter((i) => i.client_id === client.id && i.status === "issued");
  const invById = new Map(clientInvoices.map((i) => [i.id, i]));
  const events = [];

  for (const inv of clientInvoices) {
    events.push({
      date: inv.date,
      type: "invoice",
      reference: inv.number || inv.id,
      description: `Invoice ${inv.number || ""}${inv.due ? ` (Due ${inv.due})` : ""}`.trim(),
      currency: inv.currency || baseCurrency,
      debit_minor: BigInt(inv.total || 0),
      credit_minor: 0n,
      base_delta_minor: BigInt(inv.base || 0),
    });
    for (const w of inv.withholdings || []) {
      events.push({
        date: w.date || inv.date,
        type: "withholding",
        reference: w.form16a_reference || w.section || "TDS",
        description: `Withholding / TDS on ${inv.number || inv.id}`,
        currency: inv.currency || baseCurrency,
        debit_minor: 0n,
        credit_minor: BigInt(w.amount || 0),
        base_delta_minor: -BigInt(w.base ?? w.amount ?? 0),
      });
    }
  }

  for (const p of payments) {
    const inv = invById.get(p.invoice_id);
    if (!inv) continue;
    const totalReduction = BigInt(p.amount || 0) + BigInt(p.bank_charges || 0);
    events.push({
      date: p.date,
      type: "payment",
      reference: p.reference || inv.number || p.id,
      description: `Payment for ${inv.number || inv.id}${p.bank_charges ? " (incl. bank charges)" : ""}`,
      currency: inv.currency || baseCurrency,
      debit_minor: 0n,
      credit_minor: totalReduction,
      base_delta_minor: -BigInt(p.base || 0),
    });
  }

  for (const cn of creditNotes) {
    if (cn.client_id !== client.id || cn.status === "cancelled") continue;
    events.push({
      date: cn.date,
      type: "credit_note",
      reference: cn.number || cn.id,
      description: `Credit Note ${cn.number || ""} — ${cn.reason || "Adjustment"}`.trim(),
      currency: cn.currency || baseCurrency,
      debit_minor: 0n,
      credit_minor: BigInt(cn.total || 0),
      base_delta_minor: -BigInt(cn.base || 0),
    });
  }

  events.sort((a, b) => a.date.localeCompare(b.date) || a.type.localeCompare(b.type));

  const currencies = [...new Set(events.map((e) => e.currency))];
  const statementCurrency = currencies.length === 1 ? currencies[0] : baseCurrency;
  const useNative = currencies.length === 1;

  let openingBalance = 0n;
  let totalInvoiced = 0n;
  let totalCredits = 0n;
  const lines = [];

  for (const ev of events) {
    const delta = useNative ? ev.debit_minor - ev.credit_minor : ev.base_delta_minor;
    if (from && ev.date < from) {
      openingBalance += delta;
      continue;
    }
    if (to && ev.date > to) continue;
    if (delta > 0n) totalInvoiced += delta;
    else totalCredits += -delta;
    lines.push({
      date: ev.date,
      type: ev.type,
      reference: ev.reference,
      description: ev.description,
      currency: statementCurrency,
      charge_minor: (delta > 0n ? delta : 0n).toString(),
      credit_minor: (delta < 0n ? -delta : 0n).toString(),
      delta_minor: delta,
    });
  }

  let running = openingBalance;
  const formattedLines = lines.map((l) => {
    running += l.delta_minor;
    return {
      date: l.date,
      type: l.type,
      reference: l.reference,
      description: l.description,
      charge_minor: l.charge_minor,
      charge_formatted: decimal(BigInt(l.charge_minor)),
      credit_minor: l.credit_minor,
      credit_formatted: decimal(BigInt(l.credit_minor)),
      running_balance_minor: running.toString(),
      running_balance_formatted: decimal(running),
    };
  });

  return {
    report: "client_statement",
    client_id: client.id,
    client_name: client.name,
    client_email: client.email || "",
    from: from || null,
    to: to || null,
    currency: statementCurrency,
    opening_balance_minor: openingBalance.toString(),
    opening_balance_formatted: decimal(openingBalance),
    total_charges_minor: totalInvoiced.toString(),
    total_charges_formatted: decimal(totalInvoiced),
    total_credits_minor: totalCredits.toString(),
    total_credits_formatted: decimal(totalCredits),
    closing_balance_minor: running.toString(),
    closing_balance_formatted: decimal(running),
    entries: formattedLines,
  };
}

export function renderClientStatementHtml(statement, businessSettings = {}) {
  const esc = (s) =>
    String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  const rows = statement.entries
    .map(
      (e) =>
        `<tr><td>${esc(e.date)}</td><td>${esc(e.reference)}</td><td>${esc(e.description)}</td><td class="num">${e.charge_minor !== "0" ? esc(e.charge_formatted) : "—"}</td><td class="num">${e.credit_minor !== "0" ? esc(e.credit_formatted) : "—"}</td><td class="num"><strong>${esc(e.running_balance_formatted)}</strong></td></tr>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Statement of Account — ${esc(statement.client_name)}</title><style>@page{size:A4;margin:16mm}body{font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1f2933;margin:0;padding:24px}header{display:flex;justify-content:space-between;border-bottom:2px solid #123944;padding-bottom:14px;margin-bottom:18px}h1{margin:0;font-size:20px;color:#123944}.meta{text-align:right;font-size:12px;color:#526166}.summary{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:16px 0 20px}.card{background:#f4f7f7;border:1px solid #d9e4e6;border-radius:6px;padding:10px 12px}.card small{display:block;font-size:10px;text-transform:uppercase;color:#526166}.card strong{font-size:15px;color:#123944}table{width:100%;border-collapse:collapse}th{background:#123944;color:#fff;text-align:left;padding:8px 10px;font-size:11px;text-transform:uppercase}td{padding:8px 10px;border-bottom:1px solid #e5ebec;font-size:12px}.num{text-align:right;white-space:nowrap}</style></head><body><header><div><h1>Statement of Account</h1><div>${esc(businessSettings.business || "Business")}</div></div><div class="meta"><div><strong>${esc(statement.client_name)}</strong></div><div>${esc(statement.client_email)}</div><div>Period: ${esc(statement.from || "Inception")} to ${esc(statement.to || "Present")}</div><div>Currency: ${esc(statement.currency)}</div></div></header><div class="summary"><div class="card"><small>Opening Balance</small><strong>${esc(statement.currency)} ${esc(statement.opening_balance_formatted)}</strong></div><div class="card"><small>Invoiced</small><strong>${esc(statement.currency)} ${esc(statement.total_charges_formatted)}</strong></div><div class="card"><small>Payments &amp; Credits</small><strong>${esc(statement.currency)} ${esc(statement.total_credits_formatted)}</strong></div><div class="card"><small>Balance Due</small><strong>${esc(statement.currency)} ${esc(statement.closing_balance_formatted)}</strong></div></div><table><thead><tr><th>Date</th><th>Ref</th><th>Description</th><th class="num">Charges</th><th class="num">Credits</th><th class="num">Balance</th></tr></thead><tbody>${rows || '<tr><td colspan="6">No transactions in this period.</td></tr>'}</tbody></table></body></html>`;
}

export function buildCashFlowStatement({
  journal = [],
  payments = [],
  expenses = [],
  ownerTransactions = [],
  from,
  to,
  baseCurrency = "INR",
}) {
  validDate(from);
  validDate(to);
  if (from > to) throw Error("Start date cannot be after end date.");

  const isCashAccount = (acc) => acc === "Bank clearing" || acc.startsWith("Account:");

  let openingCash = 0n;
  let closingCash = 0n;
  let bankChargesCash = 0n;

  for (const line of journal) {
    const amt = BigInt(line.amount || 0);
    if (isCashAccount(line.account)) {
      if (line.date < from) openingCash += amt;
      if (line.date <= to) closingCash += amt;
    }
    if (line.date >= from && line.date <= to && line.account === "Expense:Bank charges") {
      bankChargesCash += amt;
    }
  }

  let clientReceipts = 0n;
  for (const p of payments) {
    if (p.date >= from && p.date <= to) clientReceipts += BigInt(p.base || 0);
  }

  let paidOpex = 0n;
  let paidCapex = 0n;
  for (const e of expenses) {
    if (!e.paid) continue;
    const eff = e.paid_date || e.date;
    if (eff < from || eff > to) continue;
    if (e.expenditure_type === "CAPEX") paidCapex += BigInt(e.base || 0);
    else paidOpex += BigInt(e.base || 0);
  }

  let ownerInfusions = 0n;
  let ownerDrawings = 0n;
  for (const ot of ownerTransactions) {
    if (ot.date < from || ot.date > to) continue;
    const amt = BigInt(ot.base || 0);
    if (ot.kind === "infusion" || ot.kind === "contribution" || ot.kind === "capital_injection") {
      ownerInfusions += amt;
    } else if (ot.kind === "drawing" || ot.kind === "reimbursement" || ot.kind === "distribution") {
      ownerDrawings += amt;
    }
  }

  const operatingNet = clientReceipts - paidOpex - bankChargesCash;
  const investingNet = -paidCapex;
  const financingNet = ownerInfusions - ownerDrawings;
  const netChange = operatingNet + investingNet + financingNet;
  const ledgerNetChange = closingCash - openingCash;

  return {
    report: "cash_flow_statement",
    from,
    to,
    currency: baseCurrency,
    operating: {
      client_receipts_minor: clientReceipts.toString(),
      client_receipts_formatted: decimal(clientReceipts),
      paid_operating_expenses_minor: paidOpex.toString(),
      paid_operating_expenses_formatted: decimal(paidOpex),
      bank_charges_minor: bankChargesCash.toString(),
      bank_charges_formatted: decimal(bankChargesCash),
      net_minor: operatingNet.toString(),
      net_formatted: decimal(operatingNet),
    },
    investing: {
      capital_expenditure_minor: paidCapex.toString(),
      capital_expenditure_formatted: decimal(paidCapex),
      net_minor: investingNet.toString(),
      net_formatted: decimal(investingNet),
    },
    financing: {
      owner_infusions_minor: ownerInfusions.toString(),
      owner_infusions_formatted: decimal(ownerInfusions),
      owner_drawings_minor: ownerDrawings.toString(),
      owner_drawings_formatted: decimal(ownerDrawings),
      net_minor: financingNet.toString(),
      net_formatted: decimal(financingNet),
    },
    net_cash_change_minor: netChange.toString(),
    net_cash_change_formatted: decimal(netChange),
    opening_cash_minor: openingCash.toString(),
    opening_cash_formatted: decimal(openingCash),
    closing_cash_minor: closingCash.toString(),
    closing_cash_formatted: decimal(closingCash),
    ledger_cash_change_minor: ledgerNetChange.toString(),
    ledger_cash_change_formatted: decimal(ledgerNetChange),
  };
}

export function buildCashForecast({
  journal = [],
  invoices = [],
  payments = [],
  creditNotes = [],
  recurringInvoices = [],
  expenses = [],
  subscriptions = [],
  asOf,
  horizonDays = 90,
  baseCurrency = "INR",
  jurisdiction = "IN",
  estimatedTaxRatePercent,
}) {
  validDate(asOf);
  const horizonEnd = addDaysIso(asOf, horizonDays);

  // Starting cash across Bank clearing + all Account:* ledger accounts
  let startingCash = 0n;
  for (const line of journal) {
    if (line.date <= asOf && (line.account === "Bank clearing" || line.account.startsWith("Account:"))) {
      startingCash += BigInt(line.amount || 0);
    }
  }

  // Average monthly burn over last 90 days (paid OPEX)
  const burnStart = addDaysIso(asOf, -90);
  let burn90d = 0n;
  for (const e of expenses) {
    if (e.expenditure_type === "CAPEX" || !e.paid) continue;
    const eff = e.paid_date || e.date;
    if (eff >= burnStart && eff <= asOf) burn90d += BigInt(e.base || 0);
  }
  const avgMonthlyBurn = burn90d / 3n;

  // Compute YTD profit for estimated tax reserve
  const fyYear = jurisdiction === "IN" ? (asOf.slice(5, 7) < "04" ? Number(asOf.slice(0, 4)) - 1 : Number(asOf.slice(0, 4))) : Number(asOf.slice(0, 4));
  const ytdStart = jurisdiction === "IN" ? `${fyYear}-04-01` : `${fyYear}-01-01`;
  const pnlYtd = buildProfitAndLoss({ journal, from: ytdStart, to: asOf, basis: "accrual", baseCurrency });
  const ytdProfit = BigInt(pnlYtd.net_profit_minor || "0");
  const defaultTaxRate = jurisdiction === "AE" ? 0 : jurisdiction === "US" ? 25 : 20;
  const taxRate = estimatedTaxRatePercent ?? defaultTaxRate;
  const estimatedTaxReserve = ytdProfit > 0n && taxRate > 0 ? (ytdProfit * BigInt(Math.round(taxRate * 100))) / 10000n : 0n;

  // Build 30 / 60 / 90 day buckets
  const buckets = [30, 60, 90].filter((d) => d <= horizonDays || d === 30).map((d) => ({
    days: d,
    inflows_ar: 0n,
    inflows_recurring: 0n,
    outflows_bills: 0n,
    outflows_subscriptions: 0n,
  }));
  const pickBucket = (targetDate) => {
    const diff = daysBetween(asOf, targetDate);
    if (diff > horizonDays) return null;
    for (const b of buckets) {
      if (diff <= b.days) return b;
    }
    return buckets[buckets.length - 1];
  };

  // Open AR inflows (pro-rated to base currency)
  const paidByInv = new Map();
  for (const p of payments) {
    paidByInv.set(p.invoice_id, (paidByInv.get(p.invoice_id) || 0n) + BigInt(p.amount || 0) + BigInt(p.bank_charges || 0));
  }
  const creditByInv = new Map();
  for (const cn of creditNotes) {
    if (cn.status === "cancelled") continue;
    creditByInv.set(cn.invoice_id, (creditByInv.get(cn.invoice_id) || 0n) + BigInt(cn.total || 0));
  }

  let totalArInflow = 0n;
  for (const inv of invoices) {
    if (inv.status !== "issued") continue;
    const total = BigInt(inv.total || 0);
    const withheld = (inv.withholdings || []).reduce((s, w) => s + BigInt(w.amount || 0), 0n);
    const bal = total - (paidByInv.get(inv.id) || 0n) - withheld - (creditByInv.get(inv.id) || 0n);
    if (bal <= 0n) continue;
    const baseBal = total > 0n ? (BigInt(inv.base || 0) * bal) / total : 0n;
    const expectedDate = inv.due && inv.due >= asOf ? inv.due : addDaysIso(asOf, 7);
    const b = pickBucket(expectedDate);
    if (b) {
      b.inflows_ar += baseBal;
      totalArInflow += baseBal;
    }
  }

  // Recurring billing plans
  let totalRecurringInflow = 0n;
  for (const r of recurringInvoices) {
    if (!r.active || !r.next_date) continue;
    const lines = typeof r.lines === "string" ? JSON.parse(r.lines || "[]") : r.lines || [];
    const totalNative = lines.reduce((s, l) => s + BigInt(l.amount || 0), 0n);
    const rateNum = Number(r.rate || 1);
    const baseAmt = r.currency === baseCurrency || !Number.isFinite(rateNum) ? totalNative : BigInt(Math.round(Number(totalNative) * rateNum));
    let cur = r.next_date;
    let guard = 0;
    while (cur <= horizonEnd && guard < 24) {
      guard++;
      if (!r.end_date || cur <= r.end_date) {
        const expectedDate = addDaysIso(cur, Number(r.due_days || 0));
        const b = pickBucket(expectedDate);
        if (b) {
          b.inflows_recurring += baseAmt;
          totalRecurringInflow += baseAmt;
        }
      }
      const next = advanceRecurringDate(cur, r.frequency || "monthly");
      if (next <= cur) break;
      cur = next;
    }
  }

  // Unpaid vendor bills
  let totalBillsOutflow = 0n;
  for (const e of expenses) {
    if (e.paid) continue;
    const b = pickBucket(e.date >= asOf ? e.date : addDaysIso(asOf, 7));
    if (b) {
      const amt = BigInt(e.base || 0);
      b.outflows_bills += amt;
      totalBillsOutflow += amt;
    }
  }

  // Active subscriptions
  let totalSubsOutflow = 0n;
  for (const s of subscriptions) {
    if (!s.active || !s.next_renewal) continue;
    let cur = s.next_renewal;
    let guard = 0;
    while (cur <= horizonEnd && guard < 24) {
      guard++;
      const b = pickBucket(cur);
      if (b) {
        const amt = BigInt(s.amount || 0);
        b.outflows_subscriptions += amt;
        totalSubsOutflow += amt;
      }
      const next = advanceRecurringDate(cur, s.frequency || "monthly");
      if (next <= cur) break;
      cur = next;
    }
  }

  const projectedEndingCash = startingCash + totalArInflow + totalRecurringInflow - totalBillsOutflow - totalSubsOutflow;
  const spendableCash = projectedEndingCash - estimatedTaxReserve;
  const runwayMonths =
    avgMonthlyBurn > 0n && startingCash > 0n ? Number((startingCash * 10n) / avgMonthlyBurn) / 10 : null;

  let cumulative = startingCash;
  const bucketRows = buckets.map((b) => {
    const net = b.inflows_ar + b.inflows_recurring - b.outflows_bills - b.outflows_subscriptions;
    cumulative += net;
    return {
      horizon_days: b.days,
      ar_inflows_minor: b.inflows_ar.toString(),
      recurring_inflows_minor: b.inflows_recurring.toString(),
      unpaid_bills_outflow_minor: b.outflows_bills.toString(),
      subscriptions_outflow_minor: b.outflows_subscriptions.toString(),
      net_flow_minor: net.toString(),
      projected_cash_minor: cumulative.toString(),
      projected_cash_formatted: decimal(cumulative),
    };
  });

  return {
    report: "cash_forecast",
    as_of: asOf,
    horizon_days: horizonDays,
    horizon_end: horizonEnd,
    currency: baseCurrency,
    starting_cash_minor: startingCash.toString(),
    starting_cash_formatted: decimal(startingCash),
    projected_inflows_minor: (totalArInflow + totalRecurringInflow).toString(),
    projected_inflows_formatted: decimal(totalArInflow + totalRecurringInflow),
    projected_outflows_minor: (totalBillsOutflow + totalSubsOutflow).toString(),
    projected_outflows_formatted: decimal(totalBillsOutflow + totalSubsOutflow),
    projected_ending_cash_minor: projectedEndingCash.toString(),
    projected_ending_cash_formatted: decimal(projectedEndingCash),
    estimated_tax_rate_percent: taxRate,
    estimated_tax_reserve_minor: estimatedTaxReserve.toString(),
    estimated_tax_reserve_formatted: decimal(estimatedTaxReserve),
    spendable_cash_minor: spendableCash.toString(),
    spendable_cash_formatted: decimal(spendableCash),
    avg_monthly_burn_minor: avgMonthlyBurn.toString(),
    avg_monthly_burn_formatted: decimal(avgMonthlyBurn),
    runway_months: runwayMonths,
    buckets: bucketRows,
  };
}

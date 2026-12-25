import { SUPPORTED_CURRENCIES } from "./money.mjs";
// All queries run in a single read transaction. Only project fields needed by chat.
const dayMs = 86400000;
const daysBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / dayMs;
const timing = (date, today) => (date < today ? "past" : date === today ? "today" : "upcoming");
const amount = (currency, minor) => ({ currency, amount_minor: minor });
const identity = (row) => ({ client: row.client, client_id: row.client_id });
function totals(items) {
  const result = {};
  for (const item of items) {
    const c = item.currency;
    if (!SUPPORTED_CURRENCIES.includes(c) || !Number.isSafeInteger(item.amount_minor))
      throw Error("Check recorded amount or currency.");
    result[c] = (BigInt(result[c] ?? 0) + BigInt(item.amount_minor)).toString();
  }
  return result;
}
function section(items, limit, offset) {
  items.sort(
    (a, b) =>
      a.priority - b.priority ||
      (a.date || "9999").localeCompare(b.date || "9999") ||
      a.id.localeCompare(b.id),
  );
  return {
    count: items.length,
    more: items.length > offset + limit,
    items: items.slice(offset, offset + limit).map(({ priority, ...fields }) => fields),
  };
}

export function buildActionCentre(
  all,
  today,
  { days = 30, limit = 10, offset = 0, reported_paid = [] } = {},
) {
  const through = new Date(Date.parse(today) + days * dayMs).toISOString().slice(0, 10);
  const collect = [],
    bill = [],
    review = [],
    commit = [],
    decide = [];
  const reported = new Set(reported_paid);
  const invoices = all(
    `SELECT i.id,i.client_id,c.name client,i.number,i.status,i.date,i.due,i.currency,i.total,i.base,
  i.revision_of,i.billing_code,i.recurring_id,i.recurring_period,h.number held_number,
  m.claim_id,m.draft_id,m.claimed_at,
  EXISTS(SELECT 1 FROM invoices d WHERE d.status='draft' AND d.revision_of=i.id) correcting,
  COALESCE((SELECT SUM(p.amount+COALESCE(p.bank_charges,0)) FROM payments p WHERE p.invoice_id=i.id AND p.date<=?),0) paid,
  COALESCE((SELECT SUM(w.amount) FROM invoice_withholdings w WHERE w.invoice_id=i.id AND w.date<=?),0) withheld,
  COALESCE((SELECT SUM(cn.total) FROM credit_notes cn WHERE cn.invoice_id=i.id AND cn.status<>'cancelled' AND cn.date<=?),0) credited,
  EXISTS(SELECT 1 FROM payments p WHERE p.invoice_id=i.id AND p.date>?) OR
  EXISTS(SELECT 1 FROM invoice_withholdings w WHERE w.invoice_id=i.id AND w.date>?) future_settlement
  FROM invoices i JOIN clients c ON c.id=i.client_id
  LEFT JOIN invoice_number_holds h ON h.invoice_id=i.id
  LEFT JOIN invoice_email_drafts m ON m.invoice_id=i.id`,
    today,
    today,
    today,
    today,
    today,
  );
  const fyYear = Number(today.slice(0, 4)),
    fyMonth = Number(today.slice(5, 7));
  const fyStart = fyMonth >= 4 ? fyYear : fyYear - 1;
  const fyFrom = `${fyStart}-04-01`,
    fyTo = `${fyStart + 1}-03-31`,
    fyLabel = `${fyStart}-${fyStart + 1}`;
  let fyIssuedMinor = 0n,
    fyDraftMinor = 0n;
  const billedCodes = new Set(),
    periods = new Set();
  for (const i of invoices) {
    if (i.date >= fyFrom && i.date <= fyTo && Number.isSafeInteger(i.base)) {
      if (i.status === "issued") fyIssuedMinor += BigInt(i.base);
      else if (i.status === "draft") fyDraftMinor += BigInt(i.base);
    }
    const base = { id: i.id, ...identity(i), number: i.number || i.held_number || null };
    const ownerPaid = reported.delete(i.id);
    if (ownerPaid && i.status !== "issued") throw Error("Only active issued invoices can be reported paid.");
    if (i.billing_code) billedCodes.add(JSON.stringify([i.client_id, i.billing_code.trim().toUpperCase()]));
    if (i.recurring_id) periods.add(JSON.stringify([i.recurring_id, i.recurring_period]));
    if (i.status === "draft") {
      decide.push({
        ...base,
        priority: i.revision_of ? 0 : 2,
        kind: i.revision_of ? "review_correction" : "review_draft",
        date: i.date,
        due: i.due,
        ...amount(i.currency, i.total),
        original_id: i.revision_of,
        held: !!i.held_number,
      });
      continue;
    }
    const balance = i.total - i.paid - i.withheld - (i.credited || 0);
    const reason =
      i.status !== "issued"
        ? i.status
        : i.correcting
          ? "correction_pending"
          : ownerPaid
            ? "owner_reports_paid"
            : i.future_settlement
              ? "future_settlement"
              : i.date > today
                ? "future_invoice"
                : !i.due
                  ? "missing_due_date"
                  : null;
    if (i.claim_id) {
      const stale = reason || balance <= 0 || i.paid || i.withheld;
      decide.push({
        ...base,
        priority: stale || !i.draft_id ? 0 : 1,
        kind: stale ? "check_stale_email" : i.draft_id ? "verify_gmail_draft" : "check_gmail_before_retry",
        date: i.claimed_at.slice(0, 10),
        reason: reason || (stale ? "settlement_recorded" : null),
      });
    }
    if (i.status !== "issued" || balance === 0) continue;
    const open = {
      ...base,
      ...amount(i.currency, balance),
      date: i.due,
      issued_on: i.date,
      paid_minor: i.paid,
      withheld_minor: i.withheld,
    };
    if (reason || balance < 0) {
      decide.push({ ...open, priority: 0, kind: "reconcile_invoice", reason: reason || "negative_balance" });
      continue;
    }
    const late = Math.max(0, daysBetween(i.due, today));
    collect.push({
      ...open,
      priority: late ? 0 : 1,
      kind: late ? "past_due" : i.due === today ? "due_today" : "open",
      days_overdue: late,
      action: "Verify delivery and any unrecorded settlements before following up.",
    });
  }
  if (reported.size) throw Error("Unknown invoice ID in reported_paid. Check the selected workspace.");
  for (const w of all(`SELECT w.id,w.invoice_id,w.date,w.amount,i.number,i.currency,i.client_id,c.name client
  FROM invoice_withholdings w JOIN invoices i ON i.id=w.invoice_id JOIN clients c ON c.id=i.client_id
  WHERE w.form16a_received=0 AND i.status='issued'`)) {
    decide.push({
      priority: 3,
      id: w.id,
      ...identity(w),
      kind: "check_withholding_certificate",
      invoice_id: w.invoice_id,
      number: w.number,
      date: w.date,
      ...amount(w.currency, w.amount),
    });
  }
  const linked = new Set(
    all("SELECT contract_id,plan_key FROM contract_invoice_links").map((r) =>
      JSON.stringify([r.contract_id, r.plan_key]),
    ),
  );
  const milestones = new Map();
  for (const c of all(`SELECT k.id,k.title,k.plans,k.client_id,c.name client,json_extract(k.contract_json,'$.contract_id') ref
    FROM imported_contracts k JOIN clients c ON c.id=k.client_id WHERE k.signed=1`)) {
    const plans = JSON.parse(c.plans);
    if (!plans.length)
      decide.push({ priority: 2, kind: "review_signed_terms", id: c.id, ...identity(c), title: c.title });
    for (const p of plans) {
      const key = JSON.stringify([c.client_id, c.ref || "", p.key.trim().toUpperCase()]);
      const group = milestones.get(key) || [];
      group.push({ c, p });
      milestones.set(key, group);
    }
  }
  for (const group of milestones.values()) {
    if (
      group.some(
        ({ c, p }) =>
          p.previously_billed ||
          p.invoice_number ||
          linked.has(JSON.stringify([c.id, p.key])) ||
          billedCodes.has(JSON.stringify([c.client_id, p.key.trim().toUpperCase()])),
      )
    )
      continue;
    const { c, p } = group[0];
    const row = {
      id: c.id,
      ...identity(c),
      plan_key: p.key,
      title: p.label,
      trigger: p.trigger,
      priority: 2,
    };
    const wholeKey = p.key.replace(/\/\d+$/, "").toUpperCase();
    if (wholeKey !== p.key.toUpperCase() && billedCodes.has(JSON.stringify([c.client_id, wholeKey]))) {
      decide.push({ ...row, kind: "check_parent_milestone" });
      continue;
    }
    if (group.length > 1) decide.push({ ...row, kind: "review_contract_versions" });
    else bill.push({ ...row, kind: "confirm_milestone", ...amount(p.currency || "INR", p.amount) });
  }
  for (const r of all(`SELECT b.id,b.client_id,c.name client,b.amount,b.currency,b.expense_id FROM billable_expenses b
   JOIN clients c ON c.id=b.client_id WHERE b.invoice_id IS NULL`)) {
    bill.push({
      priority: 1,
      id: r.id,
      kind: "unbilled_charge",
      ...identity(r),
      expense_id: r.expense_id,
      ...amount(r.currency, r.amount),
    });
  }
  for (const s of all(
    `SELECT r.id,r.client_id,c.name client,r.name,r.next_date,r.currency,r.lines FROM recurring_invoices r
   JOIN clients c ON c.id=r.client_id WHERE r.active=1 AND r.next_date<=? AND (r.end_date IS NULL OR r.next_date<=r.end_date)`,
    through,
  )) {
    const row = { id: s.id, ...identity(s), title: s.name, date: s.next_date, priority: 0 };
    if (periods.has(JSON.stringify([s.id, s.next_date]))) {
      decide.push({ ...row, kind: "check_existing_period" });
      continue;
    }
    bill.push({
      ...row,
      kind: s.next_date <= today ? "recurring_draft_due" : "upcoming_billing",
      ...amount(
        s.currency,
        JSON.parse(s.lines).reduce((n, l) => n + l.amount, 0),
      ),
    });
  }
  for (const d of all(`SELECT d.id,d.created,
   json_extract(d.draft,'$.vendor') vendor,json_extract(d.draft,'$.date') day,
   json_extract(d.draft,'$.amount') amount,json_extract(d.draft,'$.currency') currency
   FROM documents d WHERE NOT EXISTS(SELECT 1 FROM expenses WHERE document_id=d.id)
   AND NOT EXISTS(SELECT 1 FROM imported_contracts WHERE document_id=d.id)
   AND json_extract(d.draft,'$.linked_expense') IS NULL AND json_extract(d.draft,'$.linked_contract') IS NULL AND json_extract(d.draft,'$.linked_invoice') IS NULL
   AND json_extract(d.draft,'$.linked_invoice_source') IS NULL AND coalesce(json_array_length(d.draft,'$.linked_invoices'),0)=0`)) {
    const missing = ["vendor", "day", "amount", "currency"]
      .filter((k) => !d[k])
      .map((k) => (k === "day" ? "date" : k));
    review.push({
      id: d.id,
      priority: 0,
      kind: missing.length ? "incomplete_document" : "check_document_matches",
      received_at: d.created,
      missing,
    });
  }
  for (const e of all(`SELECT e.id,e.date,e.vendor,e.amount,e.currency,e.paid,
  e.document_id IS NOT NULL OR EXISTS(SELECT 1 FROM documents d WHERE json_extract(d.draft,'$.linked_expense')=e.id) evidence
  FROM expenses e`)) {
    const row = { id: e.id, vendor: e.vendor, ...amount(e.currency, e.amount) };
    if (!e.evidence) review.push({ ...row, priority: 1, kind: "missing_evidence", date: e.date });
    if (!e.paid) commit.push({ ...row, priority: 1, kind: "open_bill", expense_date: e.date, due: null });
  }
  for (const s of all(
    "SELECT id,name,vendor,currency,amount,next_renewal FROM subscriptions WHERE active=1 AND next_renewal<=?",
    through,
  )) {
    commit.push({
      id: s.id,
      priority: 0,
      kind: "verify_renewal",
      vendor: s.vendor,
      title: s.name,
      date: s.next_renewal,
      timing: timing(s.next_renewal, today),
      ...amount(s.currency, s.amount),
    });
  }
  const gstThresholdMinor = 200_000_000n;
  const gstWarnMinor = 150_000_000n;
  const gstUrgentMinor = 170_000_000n;
  const fyProjectedMinor = fyIssuedMinor + fyDraftMinor;
  const gstBand = (v) =>
    v >= gstThresholdMinor
      ? "over_threshold"
      : v >= gstUrgentMinor
        ? "urgent"
        : v >= gstWarnMinor
          ? "approaching"
          : "ok";
  const gstStatus = gstBand(fyIssuedMinor);
  const gstProjectedStatus = gstBand(fyProjectedMinor);
  const gstThreshold = {
    financial_year: fyLabel,
    from: fyFrom,
    to: fyTo,
    currency: "INR",
    threshold_minor: gstThresholdMinor.toString(),
    warn_at_minor: gstWarnMinor.toString(),
    urgent_at_minor: gstUrgentMinor.toString(),
    issued_minor: fyIssuedMinor.toString(),
    draft_minor: fyDraftMinor.toString(),
    projected_minor: fyProjectedMinor.toString(),
    remaining_to_warn_minor: (fyIssuedMinor >= gstWarnMinor ? 0n : gstWarnMinor - fyIssuedMinor).toString(),
    remaining_to_urgent_minor: (fyIssuedMinor >= gstUrgentMinor ? 0n : gstUrgentMinor - fyIssuedMinor).toString(),
    remaining_to_threshold_minor: (fyIssuedMinor >= gstThresholdMinor
      ? 0n
      : gstThresholdMinor - fyIssuedMinor
    ).toString(),
    percent_of_threshold: Number((fyIssuedMinor * 10000n) / gstThresholdMinor) / 100,
    status: gstStatus,
    projected_status: gstProjectedStatus,
    note: "Tracks recorded INR invoice base amounts in this workspace only. Confirm aggregate turnover and GST applicability with your CA.",
  };
  if (gstStatus !== "ok" || gstProjectedStatus !== "ok") {
    decide.push({
      id: `gst-threshold-${fyLabel}`,
      priority: gstStatus === "over_threshold" ? 0 : gstStatus === "urgent" ? 0 : 1,
      kind: "review_gst_threshold",
      financial_year: fyLabel,
      currency: "INR",
      amount_minor: Number(fyIssuedMinor),
      status: gstStatus,
      projected_status: gstProjectedStatus,
      note: "Approaching or exceeding Indian ₹20L service GST registration threshold; review with CA.",
    });
  }
  const page = (items) => section(items, limit, offset);
  return {
    today,
    timezone: "Asia/Kolkata",
    through,
    offset,
    limit,
    guidance:
      "Current records only. All amounts are minor units. Open balances are unverified. Never add sections together. Verify payments and sent mail before reminders. No send or issue authority.",
    gst_threshold: gstThreshold,
    collect: {
      ...page(collect),
      open_minor: totals(collect),
      past_due_minor: totals(collect.filter((x) => x.days_overdue > 0)),
      due_today_minor: totals(collect.filter((x) => x.date === today)),
    },
    invoice: {
      ...page(bill),
      unbilled_charges_minor: totals(bill.filter((x) => x.kind === "unbilled_charge")),
    },
    expenses: page(review),
    commitments: {
      ...page(commit),
      open_bills_minor: totals(commit.filter((x) => x.kind === "open_bill")),
      upcoming_renewals_minor: totals(commit.filter((x) => x.timing === "today" || x.timing === "upcoming")),
    },
    decisions: page(decide),
  };
}

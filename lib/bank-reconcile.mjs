import { createHash } from "node:crypto";
import { sanitizeUntrustedText } from "./security.mjs";

/**
 * Deterministic composite hash for bank statement rows (CSV / OFX / QFX).
 * Ensures re-importing overlapping statements is idempotent while preserving
 * legitimate identical same-day transactions via a per-statement occurrence index.
 */
export function computeBankRowHash({
  format = "csv",
  date = "",
  direction = "debit",
  amount_minor = 0,
  description = "",
  reference = "",
  currency = "",
  occurrence = 0,
}) {
  const normDesc = String(description || "").trim().toLowerCase().replace(/\s+/g, " ");
  const normRef = String(reference || "").trim();
  const normCurr = String(currency || "").trim().toUpperCase();
  const payload =
    format === "ofx" && normRef
      ? ["ofx", normRef, date, direction, amount_minor]
      : normRef
        ? [format, date, direction, amount_minor, normCurr, normDesc, normRef]
        : [format, date, direction, amount_minor, normCurr, normDesc, "", occurrence];
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/**
 * Deterministic bank & UPI CSV reconciliation + transparent business/personal classifier.
 * Pure read-only helper: never modifies workspace records or auto-posts transactions.
 */

function parseCsvLine(line) {
  const fields = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function normalizeHeader(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

function toMinorUnits(raw) {
  if (raw === undefined || raw === null) return 0;
  const cleaned = String(raw).replace(/[₹$,\s]/g, "").trim();
  if (!cleaned || cleaned === "-" || cleaned === ".") return 0;
  const match = cleaned.match(/^(-)?(\d+)(?:\.(\d+))?$/);
  if (!match) return 0;
  const sign = match[1] ? -1 : 1;
  const whole = BigInt(match[2]);
  const fracStr = (match[3] || "").padEnd(2, "0").slice(0, 2);
  return sign * Number(whole * 100n + BigInt(fracStr));
}

function normalizeDate(raw) {
  const s = String(raw || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    const [, d, m, y] = dmy;
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  return s;
}

function dayDistance(a, b) {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return 9999;
  return Math.abs(Math.round((ta - tb) / 86_400_000));
}

function extractTimeHour(row) {
  const raw = String(row.time || row.timestamp || row.description || "");
  const m = raw.match(/\b(\d{1,2}):(\d{2})(?:\s*(AM|PM))?\b/i);
  if (!m) return null;
  let hour = Number(m[1]);
  const ampm = m[3]?.toUpperCase();
  if (ampm === "PM" && hour < 12) hour += 12;
  if (ampm === "AM" && hour === 12) hour = 0;
  if (hour < 0 || hour > 23) return null;
  return hour;
}

function dayOfWeek(isoDate) {
  const t = Date.parse(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(t)) return null;
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(t).getUTCDay()];
}

export function parseBankCsv(csvText) {
  const lines = String(csvText || "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    throw Error("CSV must include a header row and at least one transaction row.");
  }
  const headers = parseCsvLine(lines[0]).map(normalizeHeader);
  const idx = (...names) => headers.findIndex((h) => names.some((n) => h === n || h.includes(n)));

  const dateIdx = idx("date", "txn_date", "transaction_date", "value_date", "posting_date", "completed_date", "started_date");
  const timeIdx = idx("time", "timestamp");
  const descIdx = idx("narration", "description", "particulars", "merchant", "memo", "details", "bank_description", "payee", "counterparty");
  const refIdx = idx("utr", "chq_ref_no", "cheque_number", "reference", "ref", "txn_id", "transaction_id", "transferwise_id");
  const debitIdx = idx("debit", "withdrawal", "withdrawal_amt", "dr", "paid_out", "money_out");
  const creditIdx = idx("credit", "deposit", "deposit_amt", "cr", "paid_in", "money_in");
  const amountIdx = idx("amount", "total_amount", "signed_amount");
  const locationIdx = idx("location", "area", "neighborhood", "city");

  if (dateIdx < 0 || descIdx < 0 || (debitIdx < 0 && creditIdx < 0 && amountIdx < 0)) {
    throw Error(
      `Unsupported CSV headers (${headers.join(", ")}). Need date, description/narration, and debit/credit or amount.`,
    );
  }

  const occCounts = new Map();
  return lines.slice(1).map((line, i) => {
    const cols = parseCsvLine(line);
    const debit = debitIdx >= 0 ? Math.abs(toMinorUnits(cols[debitIdx])) : 0;
    const credit = creditIdx >= 0 ? Math.abs(toMinorUnits(cols[creditIdx])) : 0;
    let amountMinor = 0;
    let direction = "debit";
    if (debit > 0 || credit > 0) {
      if (credit > 0 && debit === 0) {
        amountMinor = credit;
        direction = "credit";
      } else {
        amountMinor = debit;
        direction = "debit";
      }
    } else if (amountIdx >= 0) {
      const signed = toMinorUnits(cols[amountIdx]);
      direction = signed < 0 ? "debit" : "credit";
      amountMinor = Math.abs(signed);
    }
    const rowDate = normalizeDate(cols[dateIdx]);
    const description = sanitizeUntrustedText(cols[descIdx] || "");
    const reference = refIdx >= 0 ? sanitizeUntrustedText(cols[refIdx] || null) : null;
    const occKey = `${rowDate}|${direction}|${amountMinor}|${String(description).trim().toLowerCase().replace(/\s+/g, " ")}`;
    const occurrence = reference ? 0 : occCounts.get(occKey) || 0;
    if (!reference) occCounts.set(occKey, occurrence + 1);
    const row_hash = computeBankRowHash({
      format: "csv",
      date: rowDate,
      direction,
      amount_minor: amountMinor,
      description,
      reference: reference || "",
      occurrence,
    });
    return {
      row_number: i + 2,
      row_hash,
      date: rowDate,
      time: timeIdx >= 0 ? sanitizeUntrustedText(cols[timeIdx] || null) : null,
      description,
      reference,
      location: locationIdx >= 0 ? sanitizeUntrustedText(cols[locationIdx] || null) : null,
      direction,
      amount_minor: amountMinor,
    };
  });
}

const DEFAULT_BUSINESS_MERCHANTS = [
  "aws",
  "google cloud",
  "google workspace",
  "cloudflare",
  "anthropic",
  "openai",
  "elevenlabs",
  "figma",
  "github",
  "notion",
  "vercel",
  "hostinger",
  "godaddy",
  "adobe",
  "zoom",
  "pandadoc",
  "zoho",
  "stripe",
];

const DEFAULT_TRANSPORT_KEYWORDS = ["uber", "ola", "rapido", "taxi", "cab", "metro"];
const DEFAULT_MEAL_KEYWORDS = ["restaurant", "cafe", "coffee", "starbucks", "lunch", "dinner", "bistro"];
const DEFAULT_PERSONAL_KEYWORDS = ["netflix", "spotify", "hotstar", "swiggy instamart", "blinkit", "zepto", "bigbasket", "pharmacy", "hospital"];

export function classifyTransaction(txn, rules = {}) {
  const text = `${txn.description} ${txn.location || ""}`.toLowerCase();
  const businessKeywords = [...DEFAULT_BUSINESS_MERCHANTS, ...(rules.business_keywords || []).map((k) => k.toLowerCase())];
  const personalKeywords = [...DEFAULT_PERSONAL_KEYWORDS, ...(rules.personal_keywords || []).map((k) => k.toLowerCase())];
  const neighborhoods = (rules.business_neighborhoods || []).map((n) => n.toLowerCase());
  const businessDays = new Set(rules.business_days || ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
  const startHour = rules.business_hour_start ?? 8;
  const endHour = rules.business_hour_end ?? 20;
  const lateStart = rules.late_night_start ?? 22;
  const lateEnd = rules.late_night_end ?? 6;

  const reasons = [];
  let score = 0;

  if (businessKeywords.some((k) => text.includes(k))) {
    score += 4;
    reasons.push("known business software/vendor keyword");
  }
  if (personalKeywords.some((k) => text.includes(k))) {
    score -= 4;
    reasons.push("common personal spending keyword");
  }

  const isTransport = DEFAULT_TRANSPORT_KEYWORDS.some((k) => text.includes(k));
  const isMeal = DEFAULT_MEAL_KEYWORDS.some((k) => text.includes(k));
  const inBizArea = neighborhoods.some((n) => text.includes(n));
  const dow = dayOfWeek(txn.date);
  const hour = extractTimeHour(txn);
  const isBizDay = dow ? businessDays.has(dow) : false;
  const isLateNight = hour !== null && (hour >= lateStart || hour < lateEnd);
  const isBizHour = hour !== null && hour >= startHour && hour < endHour;

  if (isTransport || isMeal) {
    if (inBizArea) {
      score += 2;
      reasons.push("business neighborhood match");
    }
    if (isBizDay && isBizHour) {
      score += 2;
      reasons.push(`business hours (${dow} ${String(hour).padStart(2, "0")}:00)`);
    } else if (isLateNight) {
      score -= 3;
      reasons.push(`late-night time (${String(hour).padStart(2, "0")}:00)`);
    } else if (dow === "Sun") {
      score -= 1;
      reasons.push("Sunday transaction");
    }
  }

  let suggestion = "review_needed";
  let confidence = "low";
  if (score >= 4) {
    suggestion = "likely_business";
    confidence = "high";
  } else if (score >= 2) {
    suggestion = "likely_business";
    confidence = "medium";
  } else if (score <= -3) {
    suggestion = "likely_personal";
    confidence = "high";
  } else if (score <= -1) {
    suggestion = "likely_personal";
    confidence = "medium";
  }

  return {
    suggestion,
    confidence,
    score,
    reasons: reasons.length ? reasons : ["insufficient context — confirm manually"],
    requires_human_confirmation: true,
  };
}

function expenseMatchBasis(expense, rowAmountMinor) {
  const checks = [
    { value: expense.base, basis: "inr_base" },
    { value: expense.amount, basis: "amount" },
    { value: expense.amount_minor, basis: "amount_minor" },
    { value: expense.total_minor, basis: "total_minor" },
    { value: expense.base_amount_minor, basis: "base_amount_minor" },
  ];
  for (const { value, basis } of checks) {
    if (value !== undefined && value !== null && Number(value) === rowAmountMinor && rowAmountMinor > 0) {
      return basis;
    }
  }
  return null;
}

function minDateDiff(rowDate, dates) {
  let best = 9999;
  for (const d of dates) {
    if (!d) continue;
    const diff = dayDistance(rowDate, d);
    if (diff < best) best = diff;
  }
  return best;
}

function invoiceMatchBasis(inv, rowAmountMinor, invoicePayments = []) {
  if (rowAmountMinor <= 0) return null;
  for (const p of invoicePayments) {
    const pBase = Number(p.base ?? 0);
    const pAmt = Number(p.amount ?? 0);
    if ((pBase > 0 && pBase === rowAmountMinor) || (pAmt > 0 && pAmt === rowAmountMinor)) {
      return { basis: "recorded_payment", payment: p };
    }
  }
  const grossCandidates = [inv.total, inv.base, inv.total_minor, inv.grand_total_minor, inv.amount_minor]
    .filter((v) => v !== undefined && v !== null)
    .map(Number)
    .filter((n) => n > 0);
  if (grossCandidates.includes(rowAmountMinor)) {
    return { basis: "invoice_total", payment: null };
  }
  const gross = Number(inv.total ?? inv.total_minor ?? inv.grand_total_minor ?? inv.amount_minor ?? 0);
  if (gross > 0) {
    const actualWithheld = Array.isArray(inv.withholdings)
      ? inv.withholdings.reduce((sum, w) => sum + Number(w.amount ?? 0), 0)
      : 0;
    if (actualWithheld > 0 && gross - actualWithheld === rowAmountMinor) {
      return { basis: "invoice_net_of_withholding", payment: null };
    }
    const estTds = Number(inv.tds_estimate ?? 0);
    if (estTds > 0 && gross - estTds === rowAmountMinor) {
      return { basis: "invoice_net_of_tds_estimate", payment: null };
    }
  }
  return null;
}

export function isOfxStatement(text) {
  const s = String(text || "");
  return /<OFX[\s>]/i.test(s) || /<STMTTRN>/i.test(s) || /^OFXHEADER:/im.test(s);
}

function ofxDateToIso(raw) {
  const m = String(raw || "").trim().match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
}

function readOfxTag(block, tag) {
  // Matches both XML (<TAG>value</TAG>) and SGML (<TAG>value\n)
  const re = new RegExp(`<${tag}>([^<\\r\\n]+)`, "i");
  const m = block.match(re);
  return m ? m[1].trim() : "";
}

/**
 * Deterministic parser for standard OFX / QFX bank & credit-card statements (v1 SGML & v2 XML).
 */
export function parseOfxStatement(text) {
  const raw = String(text || "");
  const blocks = raw.split(/<STMTTRN>/i).slice(1);
  const rows = [];
  const occCounts = new Map();
  blocks.forEach((chunk, idx) => {
    const endIdx = chunk.search(/<\/STMTTRN>/i);
    const body = endIdx >= 0 ? chunk.slice(0, endIdx) : chunk;
    const date = ofxDateToIso(readOfxTag(body, "DTPOSTED") || readOfxTag(body, "DTUSER"));
    const trnAmt = readOfxTag(body, "TRNAMT");
    const signedMinor = toMinorUnits(trnAmt);
    if (!date || signedMinor === 0) return;
    const name = readOfxTag(body, "NAME");
    const memo = readOfxTag(body, "MEMO");
    const fitid = readOfxTag(body, "FITID");
    const checknum = readOfxTag(body, "CHECKNUM");
    const descParts = [name, memo && memo !== name ? memo : ""].filter(Boolean);
    const description = sanitizeUntrustedText(descParts.join(" — ") || "OFX Transaction", 500);
    const reference = sanitizeUntrustedText(fitid || checknum || "", 160);
    const direction = signedMinor < 0 ? "debit" : "credit";
    const amount_minor = Math.abs(signedMinor);
    const occKey = `${date}|${direction}|${amount_minor}|${description.trim().toLowerCase().replace(/\s+/g, " ")}`;
    const occurrence = reference ? 0 : occCounts.get(occKey) || 0;
    if (!reference) occCounts.set(occKey, occurrence + 1);
    const row_hash = computeBankRowHash({
      format: "ofx",
      date,
      direction,
      amount_minor,
      description,
      reference,
      occurrence,
    });
    rows.push({
      row_number: idx + 1,
      row_hash,
      date,
      description,
      reference,
      direction,
      amount_minor,
      format: "ofx",
    });
  });
  return rows;
}

function matchLearnedVendor(description, vendorRules = []) {
  const hay = String(description || "").toLowerCase();
  if (!hay || !Array.isArray(vendorRules) || !vendorRules.length) return null;
  for (const rule of vendorRules) {
    const vendor = String(rule?.vendor || "").trim().toLowerCase();
    if (vendor.length >= 3 && hay.includes(vendor)) {
      return {
        vendor: rule.vendor,
        category: rule.category || "Other",
      };
    }
  }
  return null;
}

export function reconcileBankCsv({
  csvText,
  expenses = [],
  invoices = [],
  payments = [],
  existingBankRows = [],
  vendorRules = [],
  dateWindowDays = 5,
  rules = {},
}) {
  const detectedFormat = isOfxStatement(csvText) ? "ofx" : "csv";
  const parsedRows = detectedFormat === "ofx" ? parseOfxStatement(csvText) : parseBankCsv(csvText);
  const existingHashes = new Set((existingBankRows || []).map((r) => r?.hash).filter(Boolean));
  const seenHashes = new Set();
  const rows = [];
  let duplicateRowsInInput = 0;
  for (const r of parsedRows) {
    if (seenHashes.has(r.row_hash)) {
      duplicateRowsInInput++;
      continue;
    }
    seenHashes.add(r.row_hash);
    rows.push({ ...r, already_imported: existingHashes.has(r.row_hash) });
  }
  const usedExpenses = new Set();
  const usedInvoices = new Set();
  const paymentsByInvoice = new Map();
  for (const p of payments || []) {
    if (!p?.invoice_id) continue;
    const list = paymentsByInvoice.get(p.invoice_id) || [];
    list.push(p);
    paymentsByInvoice.set(p.invoice_id, list);
  }

  const items = rows.map((row) => {
    if (row.direction === "debit") {
      const candidates = expenses
        .filter((e) => !usedExpenses.has(e.id))
        .map((e) => {
          const matchBasis = expenseMatchBasis(e, row.amount_minor);
          const dateDiff = minDateDiff(row.date, [e.paid_date, e.date, e.expense_date]);
          return { record: e, matchBasis, dateDiff };
        })
        .filter((c) => c.matchBasis !== null && c.dateDiff <= dateWindowDays)
        .sort((a, b) => a.dateDiff - b.dateDiff);

      if (candidates.length === 1) {
        usedExpenses.add(candidates[0].record.id);
        return {
          ...row,
          status: "matched_expense",
          matched_record_id: candidates[0].record.id,
          match_basis: candidates[0].matchBasis,
          date_diff_days: candidates[0].dateDiff,
        };
      }
      if (candidates.length > 1) {
        return {
          ...row,
          status: "ambiguous_expense_match",
          candidate_ids: candidates.map((c) => c.record.id),
        };
      }
      const learned = matchLearnedVendor(row.description, vendorRules);
      const classification = classifyTransaction(row, rules);
      if (learned) {
        classification.suggestion = "likely_business";
        classification.learned_vendor = learned.vendor;
        classification.suggested_category = learned.category;
        classification.reasons = [
          `Matched learned vendor rule: "${learned.vendor}" → ${learned.category}`,
          ...(classification.reasons || []),
        ];
      }
      return {
        ...row,
        status: "unmatched_debit",
        classification,
      };
    }

    // Credit: match against active issued invoices (gross, net of TDS/withholding, or recorded payments)
    const invCandidates = invoices
      .filter((inv) => !usedInvoices.has(inv.id) && (!inv.status || inv.status === "issued"))
      .map((inv) => {
        const invPays = paymentsByInvoice.get(inv.id) || [];
        const matched = invoiceMatchBasis(inv, row.amount_minor, invPays);
        const dates = [
          matched?.payment?.date,
          inv.paid_date,
          inv.issue_date,
          inv.date,
          ...invPays.map((p) => p.date),
        ];
        const dateDiff = minDateDiff(row.date, dates);
        return { record: inv, matched, dateDiff };
      })
      .filter((c) => c.matched !== null && c.dateDiff <= Math.max(dateWindowDays, 30))
      .sort((a, b) => a.dateDiff - b.dateDiff);

    if (invCandidates.length === 1) {
      usedInvoices.add(invCandidates[0].record.id);
      return {
        ...row,
        status: "matched_invoice",
        matched_record_id: invCandidates[0].record.id,
        match_basis: invCandidates[0].matched.basis,
        ...(invCandidates[0].matched.payment ? { matched_payment_id: invCandidates[0].matched.payment.id } : {}),
        date_diff_days: invCandidates[0].dateDiff,
      };
    }
    if (invCandidates.length > 1) {
      return {
        ...row,
        status: "ambiguous_invoice_match",
        candidate_ids: invCandidates.map((c) => c.record.id),
      };
    }
    return {
      ...row,
      status: "unmatched_credit",
    };
  });

  const summary = {
    format: detectedFormat,
    total_rows: items.length,
    already_imported: items.filter((i) => i.already_imported).length,
    duplicate_rows_in_input: duplicateRowsInInput,
    matched_expenses: items.filter((i) => i.status === "matched_expense").length,
    matched_invoices: items.filter((i) => i.status === "matched_invoice").length,
    ambiguous_matches: items.filter(
      (i) => i.status === "ambiguous_expense_match" || i.status === "ambiguous_invoice_match",
    ).length,
    unmatched_debits: items.filter((i) => i.status === "unmatched_debit").length,
    unmatched_credits: items.filter((i) => i.status === "unmatched_credit").length,
    likely_business_unmatched: items.filter(
      (i) => i.status === "unmatched_debit" && i.classification?.suggestion === "likely_business",
    ).length,
    likely_personal_unmatched: items.filter(
      (i) => i.status === "unmatched_debit" && i.classification?.suggestion === "likely_personal",
    ).length,
    read_only: true,
    note: "No records were posted. Review unmatched items before recording expenses or payments.",
  };

  return { summary, items };
}

export const reconcileBankStatement = reconcileBankCsv;

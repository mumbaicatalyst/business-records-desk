import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function fixture() {
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "centre-test-"));
  const { api, financialActionCentre } = await import("../server.mjs?test=" + crypto.randomUUID());
  const call = (path, b) => api("POST", "/api/" + path, b);
  await call("settings", { business: "Synthetic Studio" });
  const { id: client_id } = await call("clients", {
    name: "Synthetic Client",
    email: "secret@example.test",
    pan: "SECRET-ID",
  });
  const today = financialActionCentre().today;
  const day = (n) => new Date(Date.parse(today) + 86400000 * n).toISOString().slice(0, 10);
  const base = {
    client_id,
    date: day(-30),
    due: day(-3),
    currency: "INR",
    lines: [{ description: "Synthetic", amount: "100" }],
  };
  const issue = async (fields = {}) => {
    const { id } = await call("invoice-drafts", { ...base, ...fields });
    const { approval } = await call("invoice-review", { id });
    await call("invoice-issue", { id, approval });
    return id;
  };
  return {
    call,
    client_id,
    day,
    base,
    issue,
    centre: financialActionCentre,
    state: () => api("GET", "/api/state"),
  };
}

test("open ledger balances use actual settlements, age in India, split currencies and report exceptions separately", async () => {
  const { call, day, issue, centre, state } = await fixture();
  const partial = await issue();
  await call("payments", { invoice_id: partial, date: day(-2), amount: "40" });
  await call("invoice-withholding", { invoice_id: partial, date: day(-1), amount: "10", section: "Test" });
  const paid = await issue();
  await call("payments", { invoice_id: paid, date: day(-1), amount: "100" });
  const usd = await issue({
    currency: "USD",
    rate: "83",
    rateDate: day(-30),
    rateSource: "fixture",
    due: day(0),
  });
  const cancelled = await issue();
  await call("invoice-cancel", { id: cancelled, date: day(0), reason: "test" });
  const correcting = await issue();
  await call("invoice-revision", { id: correcting, reason: "test" });
  const unrecorded = await issue(),
    future = await issue();
  await call("payments", { invoice_id: future, date: day(1), amount: "100" });
  const before = await state();
  const result = centre({ reported_paid: [unrecorded] });
  assert.deepEqual(result.collect.open_minor, { INR: "5000", USD: "10000" });
  assert.deepEqual(result.collect.past_due_minor, { INR: "5000" });
  assert.deepEqual(result.collect.due_today_minor, { USD: "10000" });
  assert.deepEqual(
    result.collect.items.map((x) => x.id),
    [partial, usd],
  );
  assert.equal(result.collect.items[0].days_overdue, 3);
  for (const reason of ["future_settlement", "correction_pending", "owner_reports_paid"])
    assert.ok(result.decisions.items.some((x) => x.reason === reason));
  assert.ok(result.decisions.items.some((x) => x.kind === "check_withholding_certificate"));
  assert.ok(result.decisions.items.some((x) => x.kind === "review_correction"));
  assert.equal(centre().collect.open_minor.INR, "15000");
  assert.equal(centre({ limit: 1, offset: 1, reported_paid: [unrecorded] }).collect.items[0].id, usd);
  assert.doesNotMatch(JSON.stringify(result), /SECRET-ID|secret@example|issued_pdf_path|snapshot/);
  assert.deepEqual(await state(), before);
});

test("only distinct signed unbilled milestones and unlinked charges are candidates", async () => {
  const { call, base, client_id, centre } = await fixture();
  const contract = {
    schema_version: "1.0",
    contract_id: "TEST",
    client: { name: "Synthetic Client" },
    milestones: [
      { billing_code: "A", name: "Billed", amount_inr: 100, invoiced: true },
      { billing_code: "B", name: "Kickoff", amount_inr: 100, due_trigger: "Confirm kickoff" },
      { billing_code: "C", name: "Drafted", amount_inr: 100 },
    ],
  };
  const archive = (name, signed) =>
    call("contracts/import", {
      title: name,
      filename: "test.pdf",
      data: Buffer.from("%PDF-" + name).toString("base64"),
      contract,
      client_id,
      signed,
    });
  const { id: contract_id } = await archive("Original", true);
  await archive("Unsigned", false);
  await call("invoice-drafts", { ...base, contract_id, plan_key: "C" });
  const bill = await call("expenses", {
    date: base.date,
    vendor: "Vendor",
    category: "Hosting",
    currency: "INR",
    amount: "30",
    allocations: [{ client_id, amount: "30" }],
  });
  const charge = await call("billable-expenses/create", {
    client_id,
    expense_id: bill.id,
    amount: "20",
    description: "Hosting",
  });
  const result = centre();
  assert.deepEqual(
    result.invoice.items.map((x) => x.kind),
    ["unbilled_charge", "confirm_milestone"],
  );
  assert.equal(result.invoice.items[1].plan_key, "B");
  assert.equal(result.invoice.items[1].date, undefined);
  assert.deepEqual(result.invoice.unbilled_charges_minor, { INR: "2000" });
  assert.deepEqual(result.commitments.open_bills_minor, { INR: "3000" });
  assert.equal(result.commitments.items[0].due, null);
  await call("billable-expenses/invoice", { id: charge.id, date: base.date, due: base.due });
  await archive("Other signed version", true);
  assert.equal(centre().invoice.count, 0);
  assert.equal(centre().decisions.items.filter((x) => x.kind === "review_contract_versions").length, 1);
});

test("horizon is inclusive, next renewals separate from open bills and recurring drafts", async () => {
  const { call, base, day, centre } = await fixture();
  for (const n of [-1, 0, 30, 31]) {
    await call("subscriptions/save", {
      vendor: "Vendor",
      name: "Service " + n,
      amount: "12.75",
      currency: "USD",
      frequency: "monthly",
      next_renewal: day(n),
    });
    await call("recurring-invoices", {
      ...base,
      name: "Plan " + n,
      frequency: "monthly",
      start_date: day(n),
      due_days: 10,
    });
  }
  const report = centre({ limit: 1 });
  assert.equal(report.through, day(30));
  assert.equal(report.invoice.count, 3);
  assert.equal(report.invoice.more, true);
  assert.equal(report.commitments.count, 3);
  assert.deepEqual(report.commitments.upcoming_renewals_minor, { USD: "2550" });
  assert.equal(centre({ days: 0 }).invoice.count, 2);
  assert.equal(centre({ days: 0 }).commitments.items[0].timing, "past");
  assert.equal(centre().collect.count, 0);
  assert.equal(centre().decisions.count, 0);
});

test("gst_threshold tracks Indian FY issued and draft totals and warns at 15L, 17L and 20L", async () => {
  const { call, issue, centre, base } = await fixture();
  const today = centre().today;
  const year = Number(today.slice(0, 4)), month = Number(today.slice(5, 7));
  const fyStart = month >= 4 ? year : year - 1;
  const inFy = `${fyStart}-06-15`;
  const priorFy = `${fyStart - 1}-06-15`;

  // Prior FY invoice must not count toward current FY threshold
  await issue({ date: priorFy, due: priorFy, lines: [{ description: "Old FY", amount: "1000000" }] });
  let r = centre();
  assert.equal(r.gst_threshold.status, "ok");
  assert.equal(r.gst_threshold.issued_minor, "0");

  // 15.5L issued => approaching warning in decisions
  await issue({ date: inFy, due: inFy, lines: [{ description: "Milestone A", amount: "1550000" }] });
  r = centre();
  assert.equal(r.gst_threshold.status, "approaching");
  assert.equal(r.gst_threshold.issued_minor, "155000000");
  assert.equal(r.gst_threshold.percent_of_threshold, 77.5);
  assert.ok(r.decisions.items.some((x) => x.kind === "review_gst_threshold"));

  // +2L draft => projected crosses 17L (urgent)
  await call("invoice-drafts", { ...base, date: inFy, due: inFy, lines: [{ description: "Draft B", amount: "200000" }] });
  r = centre();
  assert.equal(r.gst_threshold.status, "approaching");
  assert.equal(r.gst_threshold.projected_status, "urgent");

  // +5L issued => over 20L threshold
  await issue({ date: inFy, due: inFy, lines: [{ description: "Milestone C", amount: "500000" }] });
  r = centre();
  assert.equal(r.gst_threshold.status, "over_threshold");
  assert.equal(r.gst_threshold.remaining_to_threshold_minor, "0");
});

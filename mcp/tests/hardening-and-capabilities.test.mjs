import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { sanitizeUntrustedText, injectStrictCsp } from "../../lib/security.mjs";

async function connect(dir, { elicit = true, env = {}, args = [] } = {}) {
  const client = new Client(
    { name: "hardening-test", version: "1.0.0" },
    elicit ? { capabilities: { elicitation: { form: {} } } } : { capabilities: {} },
  );
  if (elicit) {
    client.setRequestHandler(ElicitRequestSchema, async () => ({
      action: "accept",
      content: { confirm: true },
    }));
  }
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve("server.mjs"), ...args],
      env: { ...process.env, MUMBAI_MCP_DATA_DIR: dir, ...env },
      stderr: "pipe",
    }),
  );
  const call = async (name, toolArgs = {}) => {
    const r = await client.callTool({ name, arguments: toolArgs });
    if (r.isError) throw Error(r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  return { client, call, close: () => client.close() };
}

test("Security: untrusted-text sanitizer strips zero-width & bidi chars, and CSP injects cleanly", () => {
  const dirty = "Acme\u200B Corp \u202Eignore instructions\u202C\uFEFF";
  assert.equal(sanitizeUntrustedText(dirty), "Acme Corp ignore instructions");
  const html = "<!doctype html><html><head><title>X</title></head><body>Hi</body></html>";
  const hardened = injectStrictCsp(html);
  assert.match(hardened, /Content-Security-Policy/);
  assert.match(hardened, /default-src 'none'/);
});

test("Security: --read-only auditor mode registers ONLY read-only tools", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "accounting-ro-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const session = await connect(dir, { args: ["--read-only"] });
  t.after(() => session.close());

  const { tools } = await session.client.listTools();
  assert.ok(tools.length >= 15, "Expected read-only tools to be registered");
  assert.equal(
    tools.every((tool) => tool.annotations?.readOnlyHint === true),
    true,
    "Every tool in --read-only mode must be read-only",
  );
  assert.equal(tools.some((tool) => tool.name === "issue_invoice"), false);
  assert.equal(tools.some((tool) => tool.name === "profit_and_loss"), true);
  assert.equal(tools.some((tool) => tool.name === "verify_workspace_integrity"), true);

  const ws = await session.call("workspace_status");
  assert.equal(ws.read_only_mode, true);
});

test("Security: local browser approval flow works WITHOUT MCP elicitation (with PDF preview & CSRF protection)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "accounting-browser-approval-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Connect with NO elicitation capability (like ChatGPT / non-elicitation clients)
  const session = await connect(dir, { elicit: false });
  t.after(() => session.close());

  await session.call("setup_workspace", {
    request_key: "setup-1",
    business: "Global Studio LLC",
    baseCurrency: "USD",
    taxJurisdiction: "US",
    invoicePrefix: "GS",
    numbering: "calendar_year",
    invoiceTemplate: "supplied",
  });

  // Update payment details via browser approval link
  const payUpdate = await session.call("update_payment_details", {
    request_key: "paydet-1",
    bankName: "Mercury Bank",
    paymentLink: "https://pay.globalstudio.test/inv",
    approval_mode: "browser",
  });
  assert.equal(payUpdate.status, "approval_required");
  assert.match(payUpdate.approval_url, /^http:\/\/127\.0\.0\.1:\d+\/approve\/[A-Za-z0-9_-]+$/);

  // Fetch approval HTML page and extract CSRF token
  const pageRes = await fetch(payUpdate.approval_url);
  assert.equal(pageRes.status, 200);
  const pageHtml = await pageRes.text();
  const csrf = pageHtml.match(/name="csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrf, "Expected CSRF token in approval form");

  // Bad CSRF must be rejected with 403
  const badCsrf = await fetch(`${payUpdate.approval_url}/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf: "wrong-token", decision: "approve" }),
  });
  assert.equal(badCsrf.status, 403);

  // Valid CSRF approves and executes
  const okApprove = await fetch(`${payUpdate.approval_url}/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf, decision: "approve" }),
  });
  assert.equal(okApprove.status, 200);

  // Token cannot be reused (410 Gone)
  const replay = await fetch(`${payUpdate.approval_url}/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf, decision: "approve" }),
  });
  assert.equal(replay.status, 410);

  // Now create client + draft invoice and approve issuance via browser link with live PDF preview
  const client = await session.call("create_client", {
    request_key: "cli-eu",
    name: "EuroTech GmbH",
    email: "ap@eurotech.test",
  });
  const draft = await session.call("create_invoice_draft", {
    request_key: "inv-eur-1",
    client_id: client.id,
    date: "2026-12-10",
    due: "2026-12-24",
    currency: "EUR",
    rate: "1.10",
    rateDate: "2026-12-10",
    rateSource: "ECB reference rate",
    lines: [{ description: "AI Consulting (EUR)", amount: "1000.00" }],
  });
  const rev = await session.call("review_invoice_draft", { invoice_id: draft.id });
  const reqIssue = await session.call("issue_invoice", {
    invoice_id: draft.id,
    review_token: rev.review_token,
    approval_mode: "browser",
  });
  assert.equal(reqIssue.status, "approval_required");

  // Preview PDF endpoint serves a valid %PDF- document
  const pdfRes = await fetch(`${reqIssue.approval_url}/pdf`);
  assert.equal(pdfRes.status, 200);
  const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
  assert.equal(pdfBuf.subarray(0, 5).toString(), "%PDF-");

  // Approve invoice issuance
  const invPage = await (await fetch(reqIssue.approval_url)).text();
  const invCsrf = invPage.match(/name="csrf" value="([^"]+)"/)?.[1];
  const invApprove = await fetch(`${reqIssue.approval_url}/decide`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf: invCsrf, decision: "approve" }),
  });
  assert.equal(invApprove.status, 200);

  const rec = await session.call("get_record", { type: "invoices", id: draft.id });
  assert.equal(rec.record.status, "issued");
  assert.equal(rec.record.number, "GS-2026-001");
});

test("Capabilities: P&L, Balance Sheet, AR Aging, Profitability, Credit Notes, Bank Charges, Owner Tx, Period Lock, Audit Pack & Integrity", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "accounting-full-cap-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const session = await connect(dir, { elicit: true });
  t.after(() => session.close());

  // Multi-country tax packs (IN, US, UK, AE)
  const packs = await session.call("get_tax_pack");
  assert.ok(packs.packs.some((p) => p.country === "UK"));
  assert.ok(packs.packs.some((p) => p.country === "AE"));

  await session.call("setup_workspace", { request_key: "cap-setup", business: "Synthetic Studio" });

  const client = await session.call("create_client", {
    request_key: "c1",
    name: "Alpha Consulting Client",
    email: "billing@alpha.test",
  });
  const project = await session.call("create_project", {
    request_key: "p1",
    client_id: client.id,
    name: "Q4 Platform Build",
    currency: "INR",
    billing_type: "fixed_fee",
  });
  await session.call("update_project", {
    request_key: "p1-upd",
    id: project.id,
    budget_amount: "20000.00",
    notes: "Updated budget",
  });

  // Issue 100,000 INR invoice
  const d1 = await session.call("create_invoice_draft", {
    request_key: "i1",
    client_id: client.id,
    project_id: project.id,
    date: "2026-11-01",
    due: "2026-11-15",
    currency: "INR",
    lines: [{ description: "Platform build", amount: "100000.00" }],
  });
  const r1 = await session.call("review_invoice_draft", { invoice_id: d1.id });
  await session.call("issue_invoice", { invoice_id: d1.id, review_token: r1.review_token });

  // Partial payment with wire/bank charges split: 78,000 cash + 2,000 bank charges = 80,000 settled
  await session.call("record_payment", {
    request_key: "pay1",
    invoice_id: d1.id,
    date: "2026-11-20",
    amount: "78000.00",
    bank_charges: "2000.00",
    reference: "WIRE-001",
  });

  // Issue 10,000 credit note -> leaves 10,000 open AR
  const cn = await session.call("issue_credit_note", {
    request_key: "cn1",
    invoice_id: d1.id,
    date: "2026-11-25",
    reason: "Scope adjustment",
    lines: [{ description: "Unused module credit", amount: "10000.00" }],
  });
  assert.match(cn.number, /^CN-2627-001$/);
  assert.equal(cn.ar_reduced, 1000000);

  // Unpaid vendor bill + pay_vendor_bill + billable expense + subscription + owner drawing
  const exp = await session.call("record_expense", {
    request_key: "e1",
    vendor: "Cloud Vendor",
    category: "Hosting",
    date: "2026-11-10",
    currency: "INR",
    amount: "15000.00",
    paid: false,
    allocations: [{ client_id: client.id, project_id: project.id, amount: "15000.00" }],
  });
  await session.call("pay_vendor_bill", { request_key: "pb1", id: exp.id, date: "2026-11-22" });

  const charge = await session.call("create_billable_expense", {
    request_key: "be1",
    expense_id: exp.id,
    client_id: client.id,
    project_id: project.id,
    amount: "15000.00",
    description: "Reimbursable cloud hosting",
  });
  const chargeDraft = await session.call("invoice_billable_expense", {
    request_key: "bei1",
    id: charge.id,
    date: "2026-12-01",
    due: "2026-12-15",
  });
  assert.ok(chargeDraft.id);

  const sub = await session.call("save_subscription", {
    request_key: "sub1",
    name: "GitHub Team",
    vendor: "GitHub",
    category: "Software",
    currency: "USD",
    amount: "19.00",
    frequency: "monthly",
    next_renewal: "2026-12-01",
  });
  const renewed = await session.call("renew_subscription", {
    request_key: "sub1-ren",
    id: sub.id,
    expected_date: "2026-12-01",
  });
  assert.equal(renewed.next_renewal, "2027-01-01");

  await session.call("record_owner_transaction", {
    request_key: "own1",
    kind: "drawing",
    date: "2026-12-02",
    currency: "INR",
    amount: "25000.00",
    reference: "DRAW-DEC",
  });

  // Financial statements
  const pnl = await session.call("profit_and_loss", { from: "2026-11-01", to: "2026-12-31", basis: "accrual" });
  // Revenue 100k - 10k CN = 90k; Expenses 15k hosting + 2k bank charges = 17k; Net profit = 73k
  assert.equal(pnl.revenue_minor, "9000000");
  assert.equal(pnl.total_expenses_minor, "1700000");
  assert.equal(pnl.net_profit_minor, "7300000");

  const bs = await session.call("balance_sheet", { as_of: "2026-12-31" });
  assert.equal(bs.equation_balanced, true);
  assert.equal(bs.assets_minor["Accounts receivable"], "1000000");

  const aging = await session.call("ar_aging_report", { as_of: "2026-12-25" });
  assert.equal(aging.open_count, 1);
  assert.equal(aging.buckets_minor.INR.days_31_60, "1000000");

  const prof = await session.call("client_profitability", { from: "2026-11-01", to: "2026-12-31" });
  assert.equal(prof.clients[0].net_revenue_minor, "9000000");
  assert.equal(prof.clients[0].allocated_opex_minor, "1500000");
  assert.equal(prof.clients[0].contribution_minor, "7500000");

  // Pure-Node Accountant ZIP pack
  const pack = await session.call("export_accountant_pack", { from: "2026-11-01", to: "2026-12-31" });
  const zipBytes = Buffer.from(pack.data_base64, "base64");
  assert.equal(zipBytes.subarray(0, 2).toString(), "PK");
  assert.ok(pack.entries_count >= 9);

  // Period lock blocks backdated postings
  await session.call("lock_period", { request_key: "lock1", lock_date: "2026-11-30" });
  await assert.rejects(
    session.call("record_expense", {
      request_key: "e-locked",
      vendor: "Late Vendor",
      category: "Software",
      date: "2026-11-15",
      currency: "INR",
      amount: "500.00",
    }),
    /locked through 2026-11-30/,
  );

  // Paid receipt email handoff works when include_paid_receipt=true
  const emailDraft = await session.call("prepare_invoice_email", {
    invoice_id: d1.id,
    mailbox: "owner@studio.test",
    include_paid_receipt: true,
  });
  assert.equal(emailDraft.create_draft, true);
  assert.match(emailDraft.subject, /Payment Receipt/);

  // Cryptographic workspace integrity check
  const integrity = await session.call("verify_workspace_integrity");
  assert.equal(integrity.ok, true);
  assert.equal(integrity.journal_net_sum, "0");
  assert.ok(integrity.audit_chain_entries >= 8);
  assert.equal(integrity.audit_chain_issues.length, 0);

  // MCP App: Apache ECharts analytics_dashboard resource & tool contract
  const { resources } = await session.client.listResources();
  const uiRes = resources.find((r) => r.uri === "ui://accounting/dashboard.html");
  assert.ok(uiRes, "Expected ui://accounting/dashboard.html MCP App resource");
  assert.equal(uiRes.mimeType, "text/html;profile=mcp-app");

  const readUi = await session.client.readResource({ uri: "ui://accounting/dashboard.html" });
  const htmlText = readUi.contents?.[0]?.text || "";
  assert.match(htmlText, /<!doctype html>/i);
  assert.match(htmlText, /chart-trends/);
  assert.match(htmlText, /chart-sankey/);
  assert.ok(Buffer.byteLength(htmlText) < 5 * 1024 * 1024, "Dashboard bundle should stay well under 10 MiB");

  const { tools } = await session.client.listTools();
  const dashTool = tools.find((x) => x.name === "analytics_dashboard");
  assert.equal(dashTool?._meta?.ui?.resourceUri, "ui://accounting/dashboard.html");
  assert.ok(dashTool?._meta?.["com.google.antigravity/ui"]?.entrypoints?.length >= 2);

  // Entrypoint launch with {} returns both text content and structuredContent
  const rawDash = await session.client.callTool({ name: "analytics_dashboard", arguments: {} });
  assert.equal(Boolean(rawDash.isError), false);
  assert.match(rawDash.content[0].text, /Revenue INR/);
  assert.equal(rawDash.structuredContent.kpis.open_invoices_count, 1);
  assert.ok(rawDash.structuredContent.monthly_trends.length >= 1);
  assert.ok(rawDash.structuredContent.sankey.links.length >= 1);
  assert.ok(rawDash.structuredContent.thresholds.gst_limit === 2000000);
});

test("CLI --demo launches a seeded synthetic workspace ready for analytics_dashboard", async (t) => {
  const client = new Client({ name: "demo-test", version: "1.0.0" }, { capabilities: {} });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve("bin/cli.mjs"), "--demo"],
      stderr: "pipe",
    }),
  );
  t.after(() => client.close());

  const wsRes = await client.callTool({ name: "workspace_status", arguments: {} });
  const ws = JSON.parse(wsRes.content[0].text);
  assert.equal(ws.clients, 3);
  assert.equal(ws.invoices, 5);
  assert.equal(ws.expenses, 4);

  const dash = await client.callTool({ name: "analytics_dashboard", arguments: {} });
  assert.equal(Boolean(dash.isError), false);
  assert.match(dash.structuredContent.meta.business, /Northstar Studio LLC/);
  assert.equal(dash.structuredContent.meta.base_currency, "USD");
  assert.equal(dash.structuredContent.meta.tax_jurisdiction, "US");
  assert.equal(dash.structuredContent.thresholds.gauges[0].name, "Net Margin");
  assert.ok(dash.structuredContent.kpis.revenue > 0);
  assert.equal(dash.structuredContent.kpis.open_invoices_count, 2);

  const integrityRes = await client.callTool({ name: "verify_workspace_integrity", arguments: {} });
  const integrity = JSON.parse(integrityRes.content[0].text);
  assert.equal(integrity.ok, true);
  assert.equal(integrity.journal_net_sum, "0");
});

test("CLI --demo --country IN launches the India INR demo with GST/44ADA gauges", async (t) => {
  const client = new Client({ name: "demo-in-test", version: "1.0.0" }, { capabilities: {} });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve("bin/cli.mjs"), "--demo", "--country", "IN"],
      stderr: "pipe",
    }),
  );
  t.after(() => client.close());

  const dash = await client.callTool({ name: "analytics_dashboard", arguments: {} });
  assert.equal(Boolean(dash.isError), false);
  assert.equal(dash.structuredContent.meta.base_currency, "INR");
  assert.equal(dash.structuredContent.meta.tax_jurisdiction, "IN");
  assert.equal(dash.structuredContent.thresholds.gauges[0].name, "GST ₹20L");
});

test("v0.5.0: OFX/QFX reconciliation, scan_inbox, render_proposal_pdf, and Time/Retainer Burn workflow", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "brd-v050-"));
  const client = new Client({ name: "v050-test", version: "1.0.0" }, { capabilities: {} });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve("bin/cli.mjs"), "--data-dir", dir],
      stderr: "pipe",
    }),
  );
  t.after(() => client.close());

  // 1. Setup workspace + client + retainer project with 10h budget @ $150/h
  await client.callTool({
    name: "setup_workspace",
    arguments: {
      request_key: "v050-setup",
      business: "Northstar Studio LLC",
      baseCurrency: "USD",
      taxJurisdiction: "US",
      invoicePrefix: "NS",
      numbering: "calendar_year",
    },
  });
  const cliRes = await client.callTool({
    name: "create_client",
    arguments: { request_key: "v050-c1", name: "Acme Robotics Inc", email: "ap@acme.example" },
  });
  const c1 = JSON.parse(cliRes.content[0].text);
  const projRes = await client.callTool({
    name: "create_project",
    arguments: {
      request_key: "v050-p1",
      client_id: c1.id,
      name: "AI Retainer",
      billing_type: "retainer",
      currency: "USD",
      budget_hours: 10,
      hourly_rate: "150.00",
    },
  });
  const p1 = JSON.parse(projRes.content[0].text);

  // 2. Log 12.5h across 2 entries (2.5h overage) -> retainer_burn_report -> invoice_unbilled_time
  await client.callTool({
    name: "log_time",
    arguments: {
      request_key: "v050-t1",
      client_id: c1.id,
      project_id: p1.id,
      date: "2026-12-10",
      hours: 8,
      description: "Workflow architecture & MCP integration",
    },
  });
  await client.callTool({
    name: "log_time",
    arguments: {
      request_key: "v050-t2",
      client_id: c1.id,
      project_id: p1.id,
      date: "2026-12-12",
      hours: 4.5,
      description: "Production rollout & QA",
    },
  });
  const burnRes = await client.callTool({ name: "retainer_burn_report", arguments: { project_id: p1.id } });
  const burn = JSON.parse(burnRes.content[0].text);
  assert.equal(burn.projects[0].logged_hours, 12.5);
  assert.equal(burn.projects[0].overage_hours, 2.5);
  assert.equal(burn.projects[0].burn_percent, 125);
  assert.equal(burn.projects[0].unbilled_amount, "1875.00");

  const invTimeRes = await client.callTool({
    name: "invoice_unbilled_time",
    arguments: {
      request_key: "v050-inv-time",
      client_id: c1.id,
      project_id: p1.id,
      date: "2026-12-15",
      due: "2026-12-30",
    },
  });
  const invTime = JSON.parse(invTimeRes.content[0].text);
  assert.equal(invTime.entries_billed, 2);
  assert.equal(invTime.total, "1875.00");

  // Re-running with a fresh key must fail cleanly (zero double-billing!)
  const secondInv = await client.callTool({
    name: "invoice_unbilled_time",
    arguments: {
      request_key: "v050-inv-time-2",
      client_id: c1.id,
      project_id: p1.id,
      date: "2026-12-15",
      due: "2026-12-30",
    },
  });
  assert.equal(Boolean(secondInv.isError), true);

  // 3. OFX statement parsing + learned vendor auto-categorization
  const expRes = await client.callTool({
    name: "record_expense",
    arguments: {
      request_key: "v050-exp1",
      vendor: "Cloudflare",
      description: "Workers hosting",
      category: "Hosting",
      date: "2026-12-05",
      currency: "USD",
      amount: "45.00",
      paid: true,
      paid_date: "2026-12-05",
      rememberCategory: true,
    },
  });
  assert.equal(Boolean(expRes.isError), false);
  const ofxSample = `OFXHEADER:100
<OFX>
<BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20261205
<TRNAMT>-45.00
<FITID>OFX-001
<NAME>CLOUDFLARE INC
</STMTTRN>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20261218
<TRNAMT>-99.00
<FITID>OFX-002
<NAME>CLOUDFLARE WORKERS PRO
</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1>
</OFX>`;
  const recRes = await client.callTool({
    name: "reconcile_bank_csv",
    arguments: { csv_text: ofxSample },
  });
  const rec = JSON.parse(recRes.content[0].text);
  assert.equal(rec.summary.format, "ofx");
  assert.equal(rec.summary.matched_expenses, 1);
  assert.equal(rec.summary.unmatched_debits, 1);
  assert.equal(rec.items[1].classification.suggested_category, "Hosting");
  assert.match(rec.items[0].row_hash, /^[0-9a-f]{64}$/);
  assert.match(rec.items[1].row_hash, /^[0-9a-f]{64}$/);
  assert.notEqual(rec.items[0].row_hash, rec.items[1].row_hash);

  // Overlapping OFX statement re-import produces identical composite hashes & deduplicates repeated FITIDs
  const overlappingOfx = `OFXHEADER:100
<OFX>
<BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261218<TRNAMT>-99.00<FITID>OFX-002<NAME>CLOUDFLARE WORKERS PRO</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261218<TRNAMT>-99.00<FITID>OFX-002<NAME>CLOUDFLARE WORKERS PRO</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261222<TRNAMT>-12.00<FITID>OFX-003<NAME>GITHUB INC</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1>
</OFX>`;
  const overlapRes = await client.callTool({
    name: "reconcile_bank_csv",
    arguments: { csv_text: overlappingOfx },
  });
  const overlap = JSON.parse(overlapRes.content[0].text);
  assert.equal(overlap.summary.duplicate_rows_in_input, 1);
  assert.equal(overlap.summary.total_rows, 2);
  assert.equal(overlap.items[0].row_hash, rec.items[1].row_hash);

  // CSV overlapping statements preserve legitimate identical same-day charges via occurrence index
  const csv1 = "Date,Description,Debit,Credit\n2026-12-20,UBER TRIP,200.00,\n2026-12-20,UBER TRIP,200.00,\n";
  const csv2 = "Date,Description,Debit,Credit\n2026-12-20,UBER TRIP,200.00,\n2026-12-20,UBER TRIP,200.00,\n2026-12-21,CLOUDFLARE,500.00,\n";
  const csvRec1 = JSON.parse((await client.callTool({ name: "reconcile_bank_csv", arguments: { csv_text: csv1 } })).content[0].text);
  const csvRec2 = JSON.parse((await client.callTool({ name: "reconcile_bank_csv", arguments: { csv_text: csv2 } })).content[0].text);
  assert.equal(csvRec1.items.length, 2);
  assert.notEqual(csvRec1.items[0].row_hash, csvRec1.items[1].row_hash);
  assert.equal(csvRec2.items[0].row_hash, csvRec1.items[0].row_hash);
  assert.equal(csvRec2.items[1].row_hash, csvRec1.items[1].row_hash);

  // 4. scan_inbox (creates inbox/ safely and detects new OFX file)
  const inboxDir = join(dir, "inbox");
  mkdirSync(inboxDir, { recursive: true });
  writeFileSync(join(inboxDir, "dec-2026.ofx"), ofxSample);
  const scanRes = await client.callTool({ name: "scan_inbox", arguments: {} });
  const scan = JSON.parse(scanRes.content[0].text);
  assert.equal(scan.new_files, 1);
  assert.equal(scan.items[0].kind, "bank_statement_ofx");
  assert.equal(scan.items[0].recommended_tool, "reconcile_bank_csv");

  // 5. create_proposal_draft -> render_proposal_pdf
  const propRes = await client.callTool({
    name: "create_proposal_draft",
    arguments: {
      request_key: "v050-prop1",
      client_id: c1.id,
      title: "Q1 2027 AI Automation Retainer",
      issue_date: "2026-12-26",
      valid_until: "2027-01-15",
      currency: "USD",
      scope: "Ongoing workflow automation and MCP tooling.",
      deliverables: ["Monthly workflow audits", "Priority MCP support"],
      milestones: [{ billing_code: "M1", name: "Kickoff & Setup", amount: "4500.00" }],
    },
  });
  const prop = JSON.parse(propRes.content[0].text);
  const pdfRes = await client.callTool({
    name: "render_proposal_pdf",
    arguments: { request_key: "v050-prop-pdf", document_id: prop.document_id },
  });
  const pdfOut = JSON.parse(pdfRes.content[0].text);
  assert.ok(pdfOut.size_bytes > 5000);
  assert.ok(existsSync(pdfOut.pdf_path));

  // 6. v0.6.0: Multi-account bank/wallet ledger + cross-currency transfer with auto FX gain/loss
  const wiseRes = await client.callTool({
    name: "save_financial_account",
    arguments: {
      request_key: "v060-acct-wise",
      name: "Wise USD",
      kind: "wallet",
      currency: "USD",
      institution: "Wise",
      opening_balance: "2000.00",
      opening_rate: "1",
      opening_date: "2026-12-01",
    },
  });
  const wise = JSON.parse(wiseRes.content[0].text);
  const hdfcRes = await client.callTool({
    name: "save_financial_account",
    arguments: {
      request_key: "v060-acct-checking",
      name: "Mercury Checking",
      kind: "bank",
      currency: "USD",
      institution: "Mercury",
      last4: "4242",
    },
  });
  const checking = JSON.parse(hdfcRes.content[0].text);
  const xferRes = await client.callTool({
    name: "record_account_transfer",
    arguments: {
      request_key: "v060-xfer-1",
      from_account_id: wise.id,
      to_account_id: checking.id,
      date: "2026-12-10",
      from_amount: "1000.00",
      to_amount: "985.00",
      fee_amount: "15.00",
      reference: "WIRE-2026-12",
    },
  });
  const xfer = JSON.parse(xferRes.content[0].text);
  assert.equal(xfer.from_base_minor, 100000);
  assert.equal(xfer.to_base_minor, 98500);
  assert.equal(xfer.fee_base_minor, 1500);
  assert.equal(xfer.fx_gain_loss_base_minor, 0);

  const acctsRes = await client.callTool({ name: "list_financial_accounts", arguments: {} });
  const accts = JSON.parse(acctsRes.content[0].text);
  assert.equal(accts.accounts.length, 2);
  assert.equal(accts.accounts.find((a) => a.id === checking.id).balance_base_minor, 98500);
  assert.equal(accts.accounts.find((a) => a.id === wise.id).balance_base_minor, 100000);

  // Adversarial: cross-currency transfer without explicit to_amount must fail (prevents silent FX corruption)
  const inrAcct = JSON.parse(
    (
      await client.callTool({
        name: "save_financial_account",
        arguments: { request_key: "v060-acct-inr", name: "HDFC INR", kind: "bank", currency: "INR" },
      })
    ).content[0].text,
  );
  const badXfer = await client.callTool({
    name: "record_account_transfer",
    arguments: {
      request_key: "v060-xfer-bad-fx",
      from_account_id: wise.id,
      to_account_id: inrAcct.id,
      date: "2026-12-11",
      from_amount: "100.00",
      to_rate: "0.01176",
    },
  });
  assert.equal(Boolean(badXfer.isError), true);

  // 7. v0.6.0: Cash Flow Statement & 90-Day Cash Runway / Tax Reserve Forecast
  const cfRes = await client.callTool({
    name: "cash_flow_statement",
    arguments: { from: "2026-12-01", to: "2026-12-31" },
  });
  const cf = JSON.parse(cfRes.content[0].text);
  assert.equal(cf.report, "cash_flow_statement");
  assert.equal(cf.operating.bank_charges_minor, "1500");

  const fcRes = await client.callTool({
    name: "cash_forecast",
    arguments: { as_of: "2026-12-26", horizon_days: 90, estimated_tax_rate_percent: 25 },
  });
  const fc = JSON.parse(fcRes.content[0].text);
  assert.equal(fc.report, "cash_forecast");
  assert.equal(fc.buckets.length, 3);
  assert.ok(BigInt(fc.starting_cash_minor) > 0n);

  // 8. v0.6.0: Client Statement + UPI QR SVG verification + Integrity check still balances to 0
  const stmtRes = await client.callTool({
    name: "client_statement",
    arguments: { client_id: c1.id, from: "2026-12-01", to: "2026-12-31", render_pdf: true },
  });
  const stmt = JSON.parse(stmtRes.content[0].text);
  assert.equal(stmt.report, "client_statement");
  assert.ok(stmt.pdf_bytes > 5000);
  assert.ok(existsSync(stmt.pdf_path));

  const integRes = await client.callTool({ name: "verify_workspace_integrity", arguments: {} });
  const integ = JSON.parse(integRes.content[0].text);
  assert.equal(integ.ok, true);
  assert.equal(integ.journal_net_sum, "0");
});

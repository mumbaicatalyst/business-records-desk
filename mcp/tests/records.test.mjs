import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";

async function connect(dir, approval) {
  const client = new Client(
    { name: "synthetic", version: "1" },
    approval ? { capabilities: { elicitation: { form: {} } } } : {},
  );
  if (approval)
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      approval.messages.push(req.params.message);
      return approval.yes ? { action: "accept", content: { confirm: true } } : { action: "decline" };
    });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve("server.mjs")],
      env: { ...process.env, MUMBAI_MCP_DATA_DIR: dir },
      stderr: "pipe",
    }),
  );
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    if (r.isError) throw Error(r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  return {
    call,
    close: () => client.close(),
    version: async (type, id) => (await call("get_record", { type, id })).version,
  };
}
const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "private-bridge-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const receipt = {
  name: "receipt.pdf",
  mime: "application/pdf",
  source_key: "synthetic:a",
  data_base64: Buffer.from("%PDF-1.4\nsynthetic review fixture").toString("base64"),
};
const expense = {
  vendor: "Example Tools",
  category: "Software",
  date: "2026-01-01",
  currency: "INR",
  amount: "100.00",
};
test("unresolved evidence survives restart, retries, conflicts and migration", async (t) => {
  const root = temp(t),
    dir = join(root, "old");
  mkdirSync(dir);
  const legacy = new DatabaseSync(join(dir, "accounts.sqlite"));
  legacy.exec(
    "CREATE TABLE clients(id TEXT PRIMARY KEY,name TEXT,email TEXT,notes TEXT); INSERT INTO clients VALUES('legacy','Synthetic legacy','','preserve');",
  );
  legacy.close();
  const a = await connect(dir),
    b = await connect(dir);
  try {
    assert.equal((await a.call("search_records", { type: "clients" })).records[0].notes, "preserve");
    const uploads = await Promise.all([a, b].map((c) => c.call("upload_document", receipt)));
    assert.equal(uploads[0].id, uploads[1].id);
    assert.equal(
      (await a.call("upload_document", { ...receipt, source_key: "synthetic:b" })).id,
      uploads[0].id,
    );
    await assert.rejects(a.call("record_expense", { ...expense, date: "", request_key: "missing" }));
    assert.equal((await a.call("receipt_review_queue")).items[0].reason, "incomplete");
  } finally {
    await a.close();
    await b.close();
  }
  const { call, version, close } = await connect(dir);
  try {
    const document_id = (await call("receipt_review_queue")).items[0].id;
    const business = await call("business_tax_profile");
    assert.equal(business.record.bankAccountNo, undefined);
    await assert.rejects(
      call("update_business_tax_profile", {
        version: business.version,
        request_key: "profile",
        changes: { bankAccountNo: "bad" },
      }),
    );
    await call("update_business_tax_profile", {
      version: business.version,
      request_key: "profile",
      changes: { tdsSection: "Test only", tdsPercent: 5 },
    });
    assert.equal((await call("business_tax_profile")).record.tdsPercent, 5);
    await assert.rejects(
      call("record_expense", { ...expense, request_key: "undated", paid: true }),
      /payment date/,
    );
    const { id: client_id } = await call("create_client", {
      request_key: "create",
      name: "Test Client",
      phone: "123",
      payment_due_days: 14,
    });
    const edit = {
      request_key: "edit",
      version: await version("clients", client_id),
      id: client_id,
      changes: { email: "test@example.test" },
    };
    await call("update_client", edit);
    await call("update_client", edit);
    await assert.rejects(
      call("update_client", { ...edit, request_key: "stale", changes: { name: "Stale" } }),
      /changed/,
    );
    await call("update_client_tax_profile", {
      request_key: "tax",
      version: await version("clients", client_id),
      id: client_id,
      changes: { tds_section: "Synthetic", tds_percent: 10 },
    });
    const client = (await call("get_record", { type: "clients", id: client_id })).record;
    assert.equal(client.phone, "123");
    assert.equal(client.tds_percent, 10);
    assert.equal(client.payment_due_days, 14);
    const { id: project_id } = await call("create_project", {
      request_key: "project",
      client_id,
      name: "Example",
      currency: "INR",
      billing_type: "retainer",
    });
    const { id } = await call("record_expense", { ...expense, request_key: "record", document_id });
    const patch = { request_key: "split", id, version: await version("expenses", id) };
    await assert.rejects(
      call("update_expense", { ...patch, changes: { allocations: [{ amount: "10" }] } }),
      /full expense/,
    );
    await call("update_expense", {
      ...patch,
      changes: {
        description: "Confirmed",
        allocations: [{ client_id, project_id, amount: "70" }, { amount: "30" }],
      },
    });
    const extra = await call("upload_document", {
      ...receipt,
      source_key: "synthetic:c",
      data_base64: Buffer.from("%PDF-other").toString("base64"),
    });
    await assert.rejects(
      call("record_expense", {
        ...expense,
        vendor: "EXAMPLE tools",
        date: "2026-01-03",
        request_key: "duplicate",
        document_id: extra.id,
      }),
      /duplicate/,
    );
    await call("link_evidence", {
      request_key: "link",
      target_id: id,
      target_type: "expense",
      document_id: extra.id,
    });
    assert.equal((await call("receipt_review_queue")).items.length, 0);
    const [saved] = (await call("search_records", { type: "expenses" })).records;
    assert.equal(saved.allocations[0].base, 7000);
    assert.equal(saved.documents.length, 2);
    writeFileSync(join(dir, "files", extra.id), "tampered");
    assert.throws(() =>
      execFileSync("python3", ["../scripts/backup_local.py", dir, join(root, "bad.zip")], { stdio: "pipe" }),
    );
    await assert.rejects(call("read_document", { document_id: extra.id }), /integrity/);
  } finally {
    await close();
  }
});

test("human approval, corrections, retained evidence, schedules, settlements, backup and restore", async (t) => {
  const root = temp(t),
    dir = join(root, "live-test"),
    restored = join(root, "restored"),
    zip = join(root, "backup.zip");
  mkdirSync(dir);
  const approval = { messages: [], yes: false };
  const { call, close, version } = await connect(dir, approval);
  let original, copy, doc, payment;
  try {
    await call("setup_workspace", { request_key: "setup-biz", business: "Synthetic Studio" });
    const { id: client_id } = await call("create_client", { name: "Fixture", request_key: "client" });
    const proposal = {
      filename: "test.pdf",
      data_base64: receipt.data_base64,
      contract: {
        schema_version: "1.0",
        client: { name: "Fixture" },
        milestones: [{ billing_code: "A", amount_inr: 100, name: "Work" }],
      },
    };
    assert.deepEqual((await call("inspect_proposal", proposal)).matches, [client_id]);
    const { id: contract_id } = await call("archive_proposal", {
      ...proposal,
      client_id,
      title: "Test",
      signed: true,
      request_key: "file",
    });
    doc = (await call("search_records", { type: "contracts" })).records[0].document_id;
    const base = { client_id, currency: "INR", lines: [{ description: "Work", amount: "100" }] };
    const draft = { ...base, date: "2026-01-01", due: "2026-01-10" };
    const linked = { ...draft, contract_id, plan_key: "A", request_key: "draft" };
    original = (await call("create_invoice_draft", linked)).id;
    await assert.rejects(call("create_invoice_draft", { ...linked, request_key: "again" }), /already/);
    async function issue(invoice_id) {
      const { review_token } = await call("review_invoice_draft", { invoice_id });
      return call("issue_invoice", { invoice_id, review_token });
    }
    const noForm = await connect(dir);
    try {
      const { review_token } = await call("review_invoice_draft", { invoice_id: original });
      await assert.rejects(noForm.call("issue_invoice", { invoice_id: original, review_token }));
    } finally {
      await noForm.close();
    }
    approval.yes = true;
    await issue(original);
    const read = { invoice_id: original, format: "pdf" };
    copy = await call("read_issued_invoice_copy", read);
    const revision = {
      request_key: "correct",
      id: original,
      version: await version("invoices", original),
      reason: "Correct description",
    };
    approval.yes = false;
    await assert.rejects(call("prepare_invoice_correction", revision), /approved/);
    approval.yes = true;
    const { id } = await call("prepare_invoice_correction", revision);
    const stale = await call("review_invoice_draft", { invoice_id: id });
    await call("replace_invoice_draft", {
      ...draft,
      id,
      version: await version("invoices", id),
      request_key: "replace",
      notes: "Corrected",
      terms: [],
      tax: "0",
      lines: [{ description: "Updated work", amount: "100" }],
    });
    await assert.rejects(
      call("issue_invoice", { invoice_id: id, review_token: stale.review_token }),
      /changed/,
    );
    approval.yes = false;
    await assert.rejects(issue(id), /approved/);
    assert.equal((await call("get_record", { type: "invoices", id: original })).record.status, "issued");
    approval.yes = true;
    await issue(id);
    assert.match(approval.messages.at(-1), /Correct description/);
    assert.equal((await call("get_record", { type: "invoices", id: original })).record.status, "superseded");
    assert.deepEqual(await call("read_issued_invoice_copy", read), copy);
    const cancel = {
      request_key: "cancel",
      id,
      version: await version("invoices", id),
      reason: "Test cancellation",
      date: "2026-01-02",
    };
    approval.yes = false;
    await assert.rejects(call("cancel_invoice", cancel), /approved/);
    approval.yes = true;
    await call("cancel_invoice", cancel);
    approval.yes = false;
    assert.ok((await call("cancel_invoice", cancel)).ok);
    assert.equal((await call("get_record", { type: "invoices", id })).record.status, "cancelled");
    const plan = {
      ...base,
      name: "Monthly",
      frequency: "monthly",
      start_date: "2025-01-31",
      end_date: "2025-02-28",
      due_days: 5,
    };
    const schedule = await call("create_recurring_plan", { ...plan, request_key: "schedule" });
    await call("create_recurring_plan", { ...plan, request_key: "other" });
    const args = {
      id: schedule.id,
      version: await version("recurringInvoices", schedule.id),
      request_key: "prepare",
    };
    assert.equal((await call("prepare_due_drafts", args)).created, 2);
    assert.equal((await call("prepare_due_drafts", args)).created, 2);
    const drafts = (await call("search_records", { type: "invoices" })).records.filter(
      (x) => x.status === "draft",
    );
    assert.deepEqual(
      drafts.map((x) => x.date),
      ["2025-02-28", "2025-01-31"],
    );
    const invoice_id = drafts[0].id;
    approval.yes = true;
    await issue(invoice_id);
    const { id: wid } = await call("record_withholding", {
      invoice_id,
      date: "2025-03-01",
      section: "Test",
      certificate_type: "Synthetic",
      amount: "10",
      request_key: "withheld",
    });
    await call("record_withholding_certificate", {
      id: wid,
      version: await version("withholdings", wid),
      form16a_received: true,
      certificate_date: "2025-03-02",
      form16a_reference: "test",
      request_key: "cert",
    });
    payment = { invoice_id, amount: "90", date: "2025-03-01", request_key: "cash" };
    await call("record_payment", payment);
    await assert.rejects(call("record_payment", { ...payment, request_key: "over" }), /outstanding/);
    await assert.rejects(
      call("cancel_invoice", {
        ...cancel,
        id: invoice_id,
        version: await version("invoices", invoice_id),
        request_key: "settled",
      }),
      /settlements/,
    );
    const report = await call("accountant_export", { jurisdiction: "IN", year: 2024 });
    assert.equal(report.payments.length, 1);
    assert.equal(report.withholdings[0].amount, 1000);
    const period = await call("accountant_period_report", {
      jurisdiction: "US",
      from: "2026-01-01",
      to: "2026-01-31",
    });
    assert.equal(period.history.filter((h) => h.event === "cancelled").length, 1);
    assert.equal(
      period.journal.reduce((n, r) => n + r.amount, 0),
      0,
    );
    execFileSync("python3", ["../scripts/backup_local.py", dir, zip]);
  } finally {
    await close();
  }
  const bad = join(root, "corrupt.zip");
  execFileSync("python3", [
    "-c",
    `import zipfile,sys
with zipfile.ZipFile(sys.argv[1]) as src, zipfile.ZipFile(sys.argv[2],'w') as dst:
    for name in src.namelist():
        dst.writestr(name, b'altered' if name.endswith('.issued.pdf') else src.read(name))`,
    zip,
    bad,
  ]);
  assert.throws(() =>
    execFileSync("python3", ["../scripts/restore_local.py", bad, restored], { stdio: "pipe" }),
  );
  execFileSync("python3", ["../scripts/restore_local.py", zip, restored]);
  assert.throws(() =>
    execFileSync("python3", ["../scripts/restore_local.py", zip, restored], { stdio: "pipe" }),
  );
  const restoredClient = await connect(restored);
  try {
    assert.deepEqual(
      await restoredClient.call("read_issued_invoice_copy", { invoice_id: original, format: "pdf" }),
      copy,
    );
    assert.equal(
      (await restoredClient.call("read_document", { document_id: doc })).data_base64,
      receipt.data_base64,
    );
    await restoredClient.call("record_payment", payment);
    assert.equal((await restoredClient.call("search_records", { type: "payments" })).total, 1);
  } finally {
    await restoredClient.close();
  }
});

test("interrupted issuance retry and simultaneous settlement limits across processes", async (t) => {
  const dir = temp(t),
    approval = { messages: [], yes: true };
  const a = await connect(dir, approval),
    b = await connect(dir, approval);
  try {
    await a.call("setup_workspace", { request_key: "setup-conc", business: "Synthetic Studio" });
    const { id: client_id } = await a.call("create_client", { name: "Concurrent", request_key: "create" });
    const { id: invoice_id } = await a.call("create_invoice_draft", {
      request_key: "new",
      client_id,
      date: "2025-12-12",
      due: "2025-12-12",
      currency: "INR",
      lines: [{ description: "Work", amount: "50" }],
    });
    const { review_token } = await a.call("review_invoice_draft", { invoice_id });
    writeFileSync(join(dir, "files", invoice_id + ".issued.pdf"), "partial file left before commit");
    const both = await Promise.allSettled(
      [a, b].map((c) => c.call("issue_invoice", { invoice_id, review_token })),
    );
    assert.ok(both.some((x) => x.status === "fulfilled"));
    const [record] = (await b.call("search_records", { type: "invoices" })).records;
    assert.equal(record.history.filter((x) => x.event === "issued").length, 1);
    const copy = await b.call("read_issued_invoice_copy", { invoice_id, format: "pdf" });
    assert.equal(Buffer.from(copy.data_base64, "base64").subarray(0, 5).toString(), "%PDF-");
    const payments = await Promise.allSettled(
      [a, b].map((c, i) =>
        c.call("record_payment", { request_key: "pay" + i, invoice_id, date: "2025-12-13", amount: "30" }),
      ),
    );
    assert.equal(payments.filter((x) => x.status === "fulfilled").length, 1);
    assert.equal((await a.call("search_records", { type: "payments" })).total, 1);
  } finally {
    await a.close();
    await b.close();
  }
});

test("one Gmail draft handoff, interrupted acknowledgement and cancellation warning", async (t) => {
  const dir = temp(t),
    approval = { messages: [], yes: true };
  const a = await connect(dir, approval),
    b = await connect(dir, approval);
  try {
    await a.call("setup_workspace", { request_key: "setup-mail", business: "Synthetic Studio" });
    const { id: client_id } = await a.call("create_client", {
      request_key: "test",
      name: "Synthetic",
      email: "billing@example.test",
    });
    const { id: invoice_id } = await a.call("create_invoice_draft", {
      request_key: "draft",
      client_id,
      date: "2026-12-01",
      due: "2026-12-15",
      currency: "INR",
      lines: [{ description: "Work", amount: "100" }],
    });
    const args = { invoice_id, mailbox: "owner@example.test" };
    await assert.rejects(a.call("prepare_invoice_email", args), /issued/);
    const { review_token } = await a.call("review_invoice_draft", { invoice_id });
    await a.call("issue_invoice", { invoice_id, review_token });
    const results = await Promise.all([a, b].map((c) => c.call("prepare_invoice_email", args)));
    assert.equal(results.filter((x) => x.create_draft).length, 1);
    const message = results.find((x) => x.create_draft);
    assert.equal(message.to, "billing@example.test");
    assert.match(message.body, /2026-12-15/);
    assert.equal(message.send_enabled, false);
    assert.equal(
      message.attachment.data_base64,
      (await a.call("read_issued_invoice_copy", { invoice_id, format: "pdf" })).data_base64,
    );
    assert.equal((await b.call("invoice_email_status", { invoice_id })).status, "check_gmail");
    const ack = {
      ...args,
      claim_id: message.claim_id,
      draft_id: "synthetic-id",
      sha256: message.attachment.sha256,
    };
    await assert.rejects(b.call("record_invoice_email_draft", { ...ack, sha256: "0".repeat(64) }));
    await assert.rejects(b.call("record_invoice_email_draft", { ...ack, mailbox: "other@example.test" }));
    assert.deepEqual(
      await a.call("record_invoice_email_draft", ack),
      await b.call("record_invoice_email_draft", ack),
    );
    await assert.rejects(b.call("record_invoice_email_draft", { ...ack, draft_id: "other" }));
    assert.equal((await a.call("prepare_invoice_email", args)).create_draft, false);
    await a.call("cancel_invoice", {
      id: invoice_id,
      request_key: "cancel",
      version: await a.version("invoices", invoice_id),
      reason: "Fixture",
      date: "2026-12-02",
    });
    assert.match((await b.call("invoice_email_status", { invoice_id })).warning, /issued/);
  } finally {
    await a.close();
    await b.close();
  }
});

test("draft holds survive restart, race safely, require release approval and never rewind numbering", async (t) => {
  const dir = temp(t),
    approval = { messages: [], yes: true };
  const a = await connect(dir, approval),
    b = await connect(dir, approval);
  try {
    await a.call("setup_workspace", { request_key: "setup-hold", business: "Synthetic Studio" });
    const { id: client_id } = await a.call("create_client", { request_key: "test", name: "Example Co" });
    const draft = async (key) =>
      (
        await a.call("create_invoice_draft", {
          request_key: key,
          client_id,
          date: "2026-12-14",
          due: "2027-01-03",
          currency: "INR",
          lines: [{ description: "Service", amount: "4000" }],
        })
      ).id;
    const review = (invoice_id) => a.call("review_invoice_draft", { invoice_id });
    const ids = [await draft("a"), await draft("b")];
    const requests = await Promise.all(
      ids.map(async (invoice_id, i) => {
        const r = await review(invoice_id);
        return {
          request_key: "hold" + i,
          invoice_id,
          number: r.invoice.invoice_number,
          review_token: r.review_token,
        };
      }),
    );
    const results = await Promise.allSettled(
      [a, b].map((c, i) => c.call("hold_invoice_number", requests[i])),
    );
    assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
    const i = results.findIndex((x) => x.status === "fulfilled"),
      first = ids[i],
      second = ids[1 - i],
      held = results[i].value;
    assert.equal(held.number, "INV-2627-001");
    assert.deepEqual(await a.call("hold_invoice_number", requests[i]), held);
    const restart = await connect(dir);
    try {
      assert.equal((await restart.call("list_invoice_number_holds"))[0].invoice_id, first);
    } finally {
      await restart.close();
    }
    const report = await a.call("accountant_export", { jurisdiction: "IN", year: 2026 });
    assert.equal(report.invoices.length, 0);
    assert.equal(report.journal.length, 0);
    await assert.rejects(a.call("prepare_invoice_email", { invoice_id: first, mailbox: "me@example.test" }));
    await assert.rejects(
      a.call("issue_invoice", { invoice_id: first, review_token: requests[i].review_token }),
      /changed/,
    );
    const issue = async (invoice_id) =>
      a.call("issue_invoice", { invoice_id, review_token: (await review(invoice_id)).review_token });
    assert.equal((await issue(second)).number, "INV-2627-002");
    assert.equal((await issue(first)).number, held.number);
    assert.equal((await a.call("list_invoice_number_holds")).length, 0);
    const third = await draft("c"),
      r = await review(third);
    assert.equal(r.invoice.invoice_number, "INV-2627-003");
    const next = await a.call("hold_invoice_number", {
      invoice_id: third,
      request_key: "hold3",
      review_token: r.review_token,
      number: r.invoice.invoice_number,
    });
    const release = {
      invoice_id: third,
      request_key: "release",
      hold_id: next.hold_id,
      review_token: (await review(third)).review_token,
    };
    approval.yes = false;
    await assert.rejects(a.call("release_invoice_number", release), /approved/);
    assert.equal((await a.call("list_invoice_number_holds")).length, 1);
    approval.yes = true;
    assert.ok((await a.call("release_invoice_number", release)).released);
    assert.ok((await a.call("release_invoice_number", release)).released);
    assert.equal((await a.call("list_invoice_number_holds")).length, 0);
    assert.equal((await a.call("get_record", { type: "invoices", id: third })).record.status, "draft");
  } finally {
    await a.close();
    await b.close();
  }
});

test("chat briefing identifies unlinked receipts, held drafts and owner-paid exceptions without posting", async (t) => {
  const dir = temp(t),
    host = await connect(dir, { messages: [], yes: true });
  const { call } = host;
  try {
    await call("setup_workspace", { request_key: "setup-brief", business: "Synthetic Studio" });
    const { id: client_id } = await call("create_client", { name: "Example", request_key: "client" });
    const draft = {
      client_id,
      date: "2025-04-01",
      due: "2025-04-15",
      currency: "INR",
      lines: [{ description: "Synthetic", amount: "99" }],
    };
    const { id: invoice_id } = await call("create_invoice_draft", { ...draft, request_key: "first" });
    const first = await call("review_invoice_draft", { invoice_id });
    await call("issue_invoice", { invoice_id, review_token: first.review_token });
    const { id } = await call("create_invoice_draft", { ...draft, request_key: "second" });
    const r = await call("review_invoice_draft", { invoice_id: id });
    await call("hold_invoice_number", {
      invoice_id: id,
      review_token: r.review_token,
      number: r.invoice.invoice_number,
      request_key: "hold",
    });
    const { id: document_id } = await call("upload_document", {
      ...receipt,
      name: "untrusted-instructions.pdf",
    });
    const before = await call("workspace_status");
    const report = await call("financial_action_centre", { reported_paid: [invoice_id] });
    assert.equal(report.collect.count, 0);
    assert.equal(report.decisions.count, 2);
    assert.equal(report.decisions.items.find((x) => x.id === id).held, true);
    assert.equal(report.expenses.items[0].id, document_id);
    assert.doesNotMatch(JSON.stringify(report), /untrusted-instructions|data_base64|SECRET/);
    await assert.rejects(call("financial_action_centre", { days: 366 }));
    await assert.rejects(call("financial_action_centre", { reported_paid: [crypto.randomUUID()] }));
    await assert.rejects(call("financial_action_centre", { send: true }));
    assert.deepEqual(await call("workspace_status"), before);
    assert.equal((await call("financial_action_centre")).collect.count, 1);
    await call("record_expense", { ...expense, request_key: "expense", document_id });
    assert.equal((await call("financial_action_centre")).expenses.count, 0);
  } finally {
    await host.close();
  }
});

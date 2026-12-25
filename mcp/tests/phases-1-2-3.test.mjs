import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { renderPdf, pdfEngineStatus } from "../render-pdf.mjs";
import { encryptBuffer, decryptBuffer } from "../../scripts/encrypted-backup.mjs";
import { listTaxPacks, getTaxPack } from "../../lib/tax-packs.mjs";
import { reconcileBankCsv } from "../../lib/bank-reconcile.mjs";

test("Phase 1: headless Chrome renders valid PDF without Electron", async () => {
  const status = pdfEngineStatus();
  assert.equal(status.chrome_available, true, "Expected local Google Chrome / Chromium binary");
  const prev = process.env.MUMBAI_PDF_ENGINE;
  process.env.MUMBAI_PDF_ENGINE = "chrome";
  try {
    const html = "<!doctype html><html><body><h1>INV-SYNTH-001</h1><p>Total: INR 10,000.00</p></body></html>";
    const pdfBase64 = await renderPdf(html);
    const pdf = Buffer.from(pdfBase64, "base64");
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    assert.ok(pdf.subarray(-2048).includes(Buffer.from("%%EOF")));
    assert.ok(pdf.length > 1000);
  } finally {
    if (prev === undefined) delete process.env.MUMBAI_PDF_ENGINE;
    else process.env.MUMBAI_PDF_ENGINE = prev;
  }
});

test("Phase 2: AES-256-GCM encrypted backup round-trips and rejects wrong passphrase", () => {
  const payload = Buffer.from("synthetic-accounting-backup-payload-2026");
  const encrypted = encryptBuffer(payload, "correct-horse-battery-staple");
  assert.notEqual(encrypted.toString("utf8"), payload.toString("utf8"));
  const decrypted = decryptBuffer(encrypted, "correct-horse-battery-staple");
  assert.deepEqual(decrypted, payload);
  assert.throws(() => decryptBuffer(encrypted, "wrong-passphrase-1234"));
});

test("Phase 3a: versioned tax packs load cleanly for IN and US", () => {
  const packs = listTaxPacks();
  assert.ok(packs.some((p) => p.id === "in-fy2026-27"));
  assert.ok(packs.some((p) => p.id === "us-2026"));

  const inPack = getTaxPack("IN");
  assert.equal(inPack.currency, "INR");
  assert.equal(inPack.owner_ca_confirmation_required, true);
  assert.equal(inPack.default_business_hours.timezone, "Asia/Kolkata");

  const usPack = getTaxPack("US");
  assert.equal(usPack.currency, "USD");
  assert.equal(usPack.owner_ca_confirmation_required, true);
});

test("Phase 3b: bank/UPI CSV reconciliation matches records and classifies Mumbai heuristics", () => {
  const csv = [
    "Date,Time,Narration,Location,Debit,Credit,Reference",
    "2026-12-21,10:15,AWS India Services,,2500.00,,UTR101",
    "2026-12-21,11:30,Uber India ride,Lower Parel,450.00,,UTR102",
    "2026-12-21,23:30,Uber India ride,Bandra,620.00,,UTR103",
    "2026-12-21,14:00,Cloudflare subscription,,1200.00,,UTR104",
    "2026-12-22,19:00,Blinkit groceries,,890.00,,UTR105",
    "2026-12-22,16:00,NEFT Client Retainer,,,50000.00,NEFT201",
  ].join("\n");

  const result = reconcileBankCsv({
    csvText: csv,
    expenses: [{ id: "exp-aws", date: "2026-12-21", amount_minor: 250000 }],
    invoices: [{ id: "inv-001", issue_date: "2026-12-20", total_minor: 5000000 }],
    dateWindowDays: 5,
  });

  assert.equal(result.summary.read_only, true);
  assert.equal(result.summary.matched_expenses, 1);
  assert.equal(result.summary.matched_invoices, 1);
  assert.equal(result.summary.unmatched_debits, 4);

  const byRef = Object.fromEntries(result.items.map((i) => [i.reference, i]));
  assert.equal(byRef.UTR101.status, "matched_expense");
  assert.equal(byRef.NEFT201.status, "matched_invoice");
  assert.equal(byRef.UTR102.classification.suggestion, "likely_business");
  assert.equal(byRef.UTR103.classification.suggestion, "likely_personal");
  assert.equal(byRef.UTR104.classification.suggestion, "likely_business");
  assert.equal(byRef.UTR104.classification.confidence, "high");
  assert.equal(byRef.UTR105.classification.suggestion, "likely_personal");
});

test("Phase 2 CLI: encrypted-backup.mjs runs cleanly from paths with spaces", () => {
  const dir = mkdtempSync(join(tmpdir(), "accounting backup cli "));
  try {
    const src = join(dir, "sample.zip");
    const enc = join(dir, "sample.zip.enc");
    const dec = join(dir, "sample-dec.zip");
    writeFileSync(src, Buffer.from("synthetic-zip-bytes-2026"));
    const scriptPath = resolve("..", "scripts", "encrypted-backup.mjs");
    const env = { ...process.env, MUMBAI_BACKUP_PASSPHRASE: "correct-horse-battery-staple" };
    execFileSync(process.execPath, [scriptPath, "encrypt", src, enc], { env });
    assert.equal(existsSync(enc), true, "Expected encrypted output file to be created");
    execFileSync(process.execPath, [scriptPath, "decrypt", enc, dec], { env });
    assert.equal(existsSync(dec), true, "Expected decrypted output file to be created");
    assert.deepEqual(readFileSync(dec), readFileSync(src));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 3c: reconcile_bank_csv via MCP matches real SQLite expenses, INR base of USD spend, and TDS-netted invoices", async () => {
  const dir = mkdtempSync(join(tmpdir(), "accounting-mcp-recon-"));
  let client;
  try {
    client = new Client({ name: "recon-e2e", version: "1.0.0" }, { capabilities: { elicitation: { form: {} } } });
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: "accept", content: { confirm: true } }));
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
      assert(!r.isError, `${name} failed: ${JSON.stringify(r)}`);
      return JSON.parse(r.content[0].text);
    };

    await call("setup_workspace", { request_key: "recon-setup", business: "Synthetic Studio" });
    const customer = await call("create_client", {
      request_key: "recon-cli-1",
      name: "Recon Synthetic Pvt Ltd",
      email: "ap@recon.test",
      tds_section: "194J",
      tds_percent: 10,
    });
    const inv1 = await call("create_invoice_draft", {
      request_key: "recon-inv-1",
      client_id: customer.id,
      date: "2026-12-10",
      due: "2026-12-20",
      currency: "INR",
      lines: [{ description: "Advisory retainer", amount: "50000.00" }],
    });
    const rev1 = await call("review_invoice_draft", { invoice_id: inv1.id });
    await call("issue_invoice", { invoice_id: inv1.id, review_token: rev1.review_token });

    // Unissued draft should NOT be matched by bank credits
    await call("create_invoice_draft", {
      request_key: "recon-inv-draft",
      client_id: customer.id,
      date: "2026-12-10",
      due: "2026-12-20",
      currency: "INR",
      lines: [{ description: "Draft only", amount: "12345.00" }],
    });

    const expInr = await call("record_expense", {
      request_key: "recon-exp-inr",
      vendor: "AWS India",
      category: "Hosting",
      date: "2026-12-14",
      currency: "INR",
      amount: "2500.00",
      paid: true,
      paid_date: "2026-12-14",
    });
    const expUsd = await call("record_expense", {
      request_key: "recon-exp-usd",
      vendor: "Cloudflare",
      category: "Hosting",
      date: "2026-12-15",
      currency: "USD",
      amount: "20.00",
      rate: "85.00",
      rateDate: "2026-12-15",
      rateSource: "Card statement",
      paid: true,
      paid_date: "2026-12-15",
    });

    const csv = [
      "Date,Time,Narration,Location,Debit,Credit,Reference",
      "2026-12-14,10:15,AWS India Services,,2500.00,,UTR-AWS",
      "2026-12-15,12:00,Cloudflare INR Card,,1700.00,,UTR-CF",
      "2026-12-15,16:00,NEFT Recon Synthetic Net of 10% TDS,,,45000.00,NEFT-TDS",
      "2026-12-15,17:00,Random Draft Amount,,,12345.00,NEFT-DRAFT",
    ].join("\n");

    const recon = await call("reconcile_bank_csv", { csv_text: csv, date_window_days: 5 });
    assert.equal(recon.summary.matched_expenses, 2);
    assert.equal(recon.summary.matched_invoices, 1);
    assert.equal(recon.summary.unmatched_credits, 1);

    const byRef = Object.fromEntries(recon.items.map((i) => [i.reference, i]));
    assert.equal(byRef["UTR-AWS"].matched_record_id, expInr.id);
    assert.equal(byRef["UTR-CF"].matched_record_id, expUsd.id);
    assert.equal(byRef["UTR-CF"].match_basis, "inr_base");
    assert.equal(byRef["NEFT-TDS"].matched_record_id, inv1.id);
    assert.equal(byRef["NEFT-TDS"].match_basis, "invoice_net_of_tds_estimate");
    assert.equal(byRef["NEFT-DRAFT"].status, "unmatched_credit");
  } finally {
    if (client) await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

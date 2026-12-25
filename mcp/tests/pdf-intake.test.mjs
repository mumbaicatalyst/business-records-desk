import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

function pdf(lines) {
  const stream = "BT /F1 12 Tf 50 700 Td " + lines.map((x) => "(" + x + ") Tj 0 -20 Td").join(" ") + " ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let data = "%PDF-1.4\n",
    xref = "xref\n0 6\n0000000000 65535 f \n";
  for (const [i, obj] of objects.entries()) {
    xref += String(data.length).padStart(10, "0") + " 00000 n \n";
    data += i + 1 + " 0 obj\n" + obj + "\nendobj\n";
  }
  return Buffer.from(
    data + xref + "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + data.length + "\n%%EOF\n",
  ).toString("base64");
}
test("extract actual synthetic PDF pair, queue possible duplicate and retain both originals", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pdf-intake-"));
  const client = new Client({ name: "pdf-test", version: "1" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve("server.mjs")],
        env: { ...process.env, MUMBAI_MCP_DATA_DIR: dir },
        stderr: "pipe",
      }),
    );
    async function call(name, args = {}) {
      const r = await client.callTool({ name, arguments: args });
      if (r.isError) throw Error(r.content[0].text);
      return JSON.parse(r.content[0].text);
    }
    let target_id;
    for (const kind of ["Invoice", "Receipt"]) {
      const data_base64 = pdf([
        kind,
        "Vendor: Example Labs",
        "Invoice number EX-401",
        "Invoice date: 2026-01-02",
        "Total INR 99.00",
      ]);
      const { id: document_id } = await call("upload_document", {
        source_key: "test:" + kind,
        name: kind + ".pdf",
        mime: "application/pdf",
        data_base64,
      });
      const d = await call("extract_document", { document_id });
      assert.equal(d.amount, "99.00");
      assert.equal(d.date, "2026-01-02");
      assert.equal(d.vendor, "Example Labs");
      if (!target_id) {
        target_id = (
          await call("record_expense", {
            document_id,
            request_key: "purchase",
            vendor: d.vendor,
            category: "Software",
            currency: d.currency,
            date: d.date,
            amount: d.amount,
            invoice_number: d.invoice_number,
          })
        ).id;
      } else {
        const [entry] = (await call("receipt_review_queue")).items;
        assert.equal(entry.matches[0].target_id, target_id);
        await call("link_evidence", { document_id, target_id, target_type: "expense", request_key: "link" });
      }
      assert.equal((await call("read_document", { document_id })).data_base64, data_base64);
    }
    assert.equal((await call("workspace_status")).expenses, 1);
    assert.equal((await call("receipt_review_queue")).items.length, 0);
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

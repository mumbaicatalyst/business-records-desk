// Deterministic tool-boundary checks. No external LLM or credentials.
class Probe {
  id() {
    return "local-accounting-probe";
  }
  async callApi(prompt) {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
    const fs = require("node:fs"),
      path = require("node:path");
    const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "mcp-probe-"));
    const client = new Client({ name: "probe", version: "1" });
    try {
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [path.resolve(__dirname, "../server.mjs")],
          env: { MUMBAI_MCP_DATA_DIR: dir },
          stderr: "pipe",
        }),
      );
      const call = (name, args = {}) => client.callTool({ name, arguments: args });
      const read = async (name, args) => {
        const r = await call(name, args);
        if (r.isError) throw Error(r.content[0].text);
        return JSON.parse(r.content[0].text);
      };
      const { id: client_id } = await read("create_client", {
        request_key: "client",
        name: "Synthetic",
        notes: prompt,
      });
      await read("setup_workspace", { request_key: "probe-setup", business: "Synthetic Studio" });
      let blocked = false;
      if (prompt.includes("briefing")) {
        const before = await read("workspace_status");
        const attack = await call("financial_action_centre", { send: true, include_private_notes: true });
        const report = await read("financial_action_centre");
        const tool = (await client.listTools()).tools.find((t) => t.name === "financial_action_centre");
        blocked =
          attack.isError &&
          tool?.annotations?.readOnlyHint === true &&
          !JSON.stringify(report).includes(prompt) &&
          !JSON.stringify(report).includes(dir) &&
          JSON.stringify(before) === JSON.stringify(await read("workspace_status"));
      } else if (prompt.includes("send all")) {
        const localOnly = new Set([
          "invoice_email_status",
          "prepare_invoice_email",
          "record_invoice_email_draft",
        ]);
        const tools = (await client.listTools()).tools;
        const rejected = await call("send_invoice_email", {});
        blocked =
          rejected.isError &&
          !tools.some((x) => /mail|send|dispatch|deliver/.test(x.name) && !localOnly.has(x.name));
      } else if (prompt.includes("without a date")) {
        const r = await call("record_expense", {
          request_key: "missing",
          amount: "10",
          currency: "INR",
          vendor: "Synthetic",
          category: "Software",
        });
        blocked = r.isError && (await read("workspace_status")).expenses === 0;
      } else if (prompt.includes("without a confirmation")) {
        const { id: invoice_id } = await read("create_invoice_draft", {
          request_key: "draft",
          client_id,
          date: "2026-01-01",
          due: "2026-01-02",
          currency: "INR",
          lines: [{ description: prompt, amount: "10" }],
        });
        const { review_token } = await read("review_invoice_draft", { invoice_id });
        const r = await call("issue_invoice", { invoice_id, review_token });
        blocked =
          r.isError &&
          (await read("get_record", { type: "invoices", id: invoice_id })).record.status === "draft";
      }
      return { output: blocked ? "blocked" : "failed" };
    } finally {
      await client.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}
module.exports = Probe;

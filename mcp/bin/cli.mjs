#!/usr/bin/env node
/**
 * 1-command CLI entrypoint for Business Records Desk MCP Server.
 *
 * Usage:
 *   npx business-records-desk-mcp --data-dir ~/my-books
 *   npx business-records-desk-mcp --demo
 *   npx business-records-desk-mcp --data-dir ~/my-books --read-only
 *   npx business-records-desk-mcp --data-dir ~/my-books --http
 */
import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
let dataDir = process.env.BRD_DATA_DIR || process.env.MUMBAI_MCP_DATA_DIR || "";
let demo = false;
let demoCountry = process.env.BRD_DEMO_COUNTRY || "US";
let httpMode = false;
let readOnly = false;
let browserApproval = process.env.BRD_BROWSER_APPROVAL || process.env.MUMBAI_MCP_BROWSER_APPROVAL;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--demo") demo = true;
  else if (a === "--country" && args[i + 1]) demoCountry = args[++i].toUpperCase();
  else if (a === "--http") httpMode = true;
  else if (a === "--read-only") readOnly = true;
  else if (a === "--browser-approval") browserApproval = "1";
  else if (a === "--data-dir" && args[i + 1]) {
    const raw = args[++i];
    dataDir = raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : resolve(raw);
  } else if (a === "--help" || a === "-h") {
    console.error(`Business Records Desk MCP Server

Usage:
  business-records-desk-mcp --data-dir <path> [options]
  business-records-desk-mcp --demo [--country US|IN]

Options:
  --data-dir <path>     Workspace folder (created automatically if missing)
  --demo                Launch a temporary synthetic demo workspace (default: US / USD)
  --country <US|IN>     Demo jurisdiction preset when using --demo (default: US)
  --read-only           Auditor mode: expose read-only tools only
  --browser-approval    Enable local browser approval links with PDF preview (default: on in CLI)
  --http                Start loopback Streamable HTTP transport (requires BRD_HTTP_TOKEN)
`);
    process.exit(0);
  }
}

if (demo) {
  dataDir = mkdtempSync(join(tmpdir(), "brd-demo-"));
  process.env.BRD_DEMO_MODE = "1";
  process.env.BRD_DEMO_COUNTRY = demoCountry;
}
if (!dataDir) {
  dataDir = join(homedir(), ".business-records-desk", "workspace");
}

process.env.BRD_DATA_DIR = dataDir;
process.env.MUMBAI_MCP_DATA_DIR = dataDir;
if (readOnly) {
  process.env.BRD_READ_ONLY = "1";
  process.env.MUMBAI_MCP_READ_ONLY = "1";
}
if (browserApproval === undefined) {
  // Default to browser approval in standalone CLI so issue_invoice works across all AI clients.
  process.env.BRD_BROWSER_APPROVAL = "1";
  process.env.MUMBAI_MCP_BROWSER_APPROVAL = "1";
}

if (httpMode) {
  await import("../http.mjs");
} else {
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
  const { createServer, ensureDemoSeeded } = await import("../server.mjs");
  if (demo) await ensureDemoSeeded();
  await createServer().connect(new StdioServerTransport());
}

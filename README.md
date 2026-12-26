# Business Records Desk

[![npm version](https://img.shields.io/npm/v/business-records-desk-mcp.svg)](https://www.npmjs.com/package/business-records-desk-mcp)
[![Tests & Security](https://github.com/mumbaicatalyst/business-records-desk/actions/workflows/tests.yml/badge.svg)](https://github.com/mumbaicatalyst/business-records-desk/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-teal.svg)](LICENSE)

**Stop paying for bloated accounting SaaS. Turn Claude, Antigravity, Gemini CLI, Cursor, or ChatGPT into your private, deterministic, double-entry accounting workspace—with interactive Apache ECharts analytics.**

![Business Records Desk 18-second walkthrough with synthetic demo data](docs/screenshots/demo-hero.gif)

Business Records Desk is a local-first accounting ledger and **Model Context Protocol (MCP)** server backed by SQLite, fixed-precision `BigInt` math, and an interactive **MCP App** analytics dashboard. Pair it with the Gmail, Google Drive, and Calendar plugins you already use in your AI client, or run the optional Electron desktop UI on the exact same SQLite database.

- **AI is the interface, deterministic code is the ledger:** The AI drafts proposals, prepares invoices, reconciles bank CSVs, and answers financial questions—while deterministic Node + SQLite code enforces balanced double-entry journals, monotonic invoice numbering, and cryptographic integrity.
- **Zero lock-in, $0/month, 100% local:** Your books live in one folder (`accounts.sqlite` + original PDFs). No cloud account required.
- **Human-in-the-loop by design:** No AI can silently issue an invoice, cancel a bill, change your bank/UPI details, or send an email. Every high-risk action requires direct human approval via MCP form elicitation or a local browser approval page.

### How It Fits Into Your Existing Client Projects

You don't need to switch to a separate accounting app or manually type invoice fields. If you already manage your client work, notes, emails, and files inside **Claude Desktop, Antigravity, Gemini, Cursor, or ChatGPT** (alongside Gmail, Google Drive, or Calendar plugins), connect Business Records Desk once—then just ask inside any client project:

- *"Draft a proposal for Acme Robotics based on our last two project notes, then mark it signed once I confirm."*
- *"Create and review the Phase 2 milestone invoice for Acme Robotics and give me the approval link."*
- *"Record the $4,500 wire payment we received today, or show me who still owes me money."*

Everything runs **natively inside your desktop AI app** (including the embedded Apache ECharts analytics dashboard via MCP Apps)—with **no separate web app or cloud portal**. Only high-risk writes (like issuing an invoice) open a single-use local `127.0.0.1` confirmation window with an A4 PDF preview so you can visually verify and click Approve. *(An optional Electron desktop viewer is also included if you ever want to browse your SQLite books directly.)*

---

## Interactive Analytics Dashboard (MCP App + Apache ECharts)

Ask your AI *"Open my accounting analytics dashboard"* (or launch **Accounting Analytics** from the side pane / sidebar) to render live, offline interactive charts directly inside your chat workspace:

![Interactive Apache ECharts Analytics Dashboard with synthetic demo data](docs/screenshots/analytics-dashboard.png)

- **6 live charts:** Monthly Revenue vs. OPEX & Net Profit, Money-Flow Sankey (Clients → Revenue → OPEX / Profit), Client Profitability, Expense Breakdown, Receivables Aging, and **Jurisdiction-Aware Health & Threshold Gauges** (US: Net Margin & Collections; India: GST ₹20L & 44ADA ₹75L; UK/UAE: VAT registration thresholds).
- **Interactive controls:** Switch **Month / Quarter / YTD / Last FY** and **Accrual vs. Cash** live on SQLite, click any overdue invoice row or client bar to drill down / draft a reminder in chat, and click **Print / PDF** for a clean board-ready report.

### Out-of-Band Human Approval (Works in Every AI Client)

When you ask your AI to issue an invoice, cancel an invoice, issue a credit note, lock a period, or change bank/UPI details, the server opens a private single-use loopback approval page (`127.0.0.1`) with CSRF protection and a 5-minute TTL—so even a prompt-injected model cannot approve its own action:

![Local loopback browser approval page for invoice issuance](docs/screenshots/browser-approval.png)

---

## Quick Start (30 Seconds via `npx`)

Requires **Node.js 24+** — no `git clone`, no build step, no cloud account.

### Option 1: Try the Live Demo First (Fictional Sample Data)

Launch a pre-seeded synthetic **US LLC (`Northstar Studio LLC · USD`)** workspace with clients, multi-currency invoices, expenses, and interactive ECharts analytics — or pass `--country IN` for the **India (`INR` · GST/TDS)** demo:

```bash
# Default US demo (USD, calendar year)
npx -y business-records-desk-mcp --demo

# India demo (INR, FY Apr–Mar, TDS & GST thresholds)
npx -y business-records-desk-mcp --demo --country IN
```

### Option 2: Connect to Claude Desktop, Antigravity, Gemini CLI, or Cursor

Paste this into your MCP client configuration (choose any folder for your books—it is created automatically on first run):

```json
{
  "mcpServers": {
    "accounting": {
      "command": "npx",
      "args": ["-y", "business-records-desk-mcp", "--data-dir", "~/accounting-books"]
    }
  }
}
```

> **Want to try demo data inside your AI client first?** Replace `"--data-dir", "~/accounting-books"` with `"--demo"`.
>
> **Auditor / Read-Only Mode:** Add `"--read-only"` to `args` to omit every mutating tool from the MCP schema—ideal for daily Q&A or letting an accountant query your books safely.

<details>
<summary>Where do I paste this JSON? (Exact config file paths by AI client)</summary>

| AI Client | Config File Path |
|---|---|
| **Claude Desktop (macOS)** | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| **Claude Desktop (Windows)** | `%APPDATA%\Claude\claude_desktop_config.json` |
| **Google Antigravity / Gemini CLI** | `~/.gemini/settings.json` (or Antigravity → MCP Servers → Edit config) |
| **Cursor** | `~/.cursor/mcp.json` |
| **Claude Code (CLI)** | Run `claude mcp add accounting -- npx -y business-records-desk-mcp --data-dir ~/accounting-books` |

Restart your AI client after saving, then ask: *"Open my accounting analytics dashboard"* or *"Set up my workspace."*

</details>

<details>
<summary>Or run from source (git clone)</summary>

```bash
git clone https://github.com/mumbaicatalyst/business-records-desk.git
cd business-records-desk
npm ci && npm ci --prefix mcp && npm run build:ui --prefix mcp
node mcp/bin/cli.mjs --demo
```

</details>

### Client Compatibility

| AI Client | Connection Mode | Setup Effort | Notes |
|---|---|---|---|
| **Google Antigravity** | Local `stdio` + Native MCP App | Instant | Renders the ECharts dashboard inline, in the side pane, or full-page sidebar. |
| **Claude Desktop / Claude Code** | Local `stdio` | Instant | Uses local browser approval links automatically for `issue_invoice`. |
| **Gemini CLI / Cursor / Windsurf** | Local `stdio` | Instant | Full toolset + local browser approval links. |
| **ChatGPT Web / Mobile (Developer Mode)** | Self-hosted HTTPS Streamable HTTP | ~10 min | See [Remote & ChatGPT Setup](docs/REMOTE_CHATGPT_SETUP.md). |
| **Consumer Gemini Web (`gemini.google.com`)** | Not yet supported by Google | — | Use Antigravity or Gemini CLI instead. |

---

## What You Can Ask Your AI (Prompt Cookbook)

1. **First-run setup (no UI needed):** *"Set up my workspace: Acme Studio, US LLC, base currency USD, invoice prefix ACM."*
2. **Monday morning CEO pulse:** *"Open my accounting analytics dashboard and tell me what needs my attention over the next 30 days."*
3. **Proposals & milestones:** *"Create a draft USD proposal for Harbor Logistics with 2 milestones ($2,000 kickoff, $2,000 launch), then mark it signed once I confirm."*
4. **Invoices & collections:** *"Draft an invoice for Acme Robotics for ₹50,000, review it, and give me the approval link to issue it."*
5. **Multi-currency & wire fees:** *"Record payment of $1,975 plus $25 bank wire charges against invoice INV-2627-002 at rate 84.80."*
6. **Bank & UPI statement reconciliation (`CSV` / `OFX` / `QFX`) + `inbox/`:** *"Scan my inbox folder for new receipts and bank statements, reconcile my December OFX statement (idempotent across overlapping exports), and apply my learned vendor categories."*
7. **Proposal PDFs, Client Statements & Collections:** *"Render a branded A4 PDF of the Q1 proposal for Acme Robotics, generate their Statement of Account PDF, and prepare gentle payment reminders for any overdue invoices."*
8. **Multi-account transfers & Cash Runway:** *"Record my \$1,000 transfer from Wise USD to Mercury Checking (\$15 wire fee), then show my Q4 Cash Flow Statement and 90-day Cash Runway with a 25% tax reserve."*
9. **Financial statements:** *"Give me my accrual and cash Profit & Loss, Balance Sheet, Cash Flow Statement, AR Aging, and Client Profitability for Q3."*
10. **Tax year-end & CA handoff:** *"Export my Accountant ZIP Pack for FY 2026-27 and lock the accounting period through 2026-03-31."*
11. **Cryptographic integrity check:** *"Verify workspace integrity—check that my journal balances to zero, all PDFs match their SHA-256 hashes, and the audit chain is unbroken."*

---

## Core Capabilities

- **Double-entry SQLite ledger:** Fixed-precision integer minor units (`BigInt`), balanced journal enforcement, 8 supported ISO-4217 currencies (`INR`, `USD`, `EUR`, `GBP`, `AED`, `CAD`, `AUD`, `SGD`), and historical FX evidence.
- **Full business lifecycle via MCP (73+ tools):** Clients, projects, multi-currency proposal drafts, **branded A4 proposal PDFs (`render_proposal_pdf`)**, signing, **time logging & retainer burn tracking (`log_time`, `retainer_burn_report`, `invoice_unbilled_time`)**, **workspace `inbox/` scanner (`scan_inbox`)**, **idempotent CSV + OFX/QFX bank reconciliation** (composite `FITID` / same-day occurrence hashing + learned vendor rules), **offline UPI QR SVGs on INR invoices**, **Client Statements of Account (`client_statement`)**, **dunning / payment reminders (`prepare_payment_reminder`, `record_payment_reminder`)**, **multi-account bank/card/wallet ledger & inter-account transfers (`save_financial_account`, `list_financial_accounts`, `record_account_transfer` with automatic realized FX gain/loss)**, invoice drafts/holds/issuance/corrections/cancellations, numbered credit notes, partial payments + wire-fee splits, TDS/withholding + certificate tracking, expenses & client/project allocations, billable expenses, vendor bills, subscriptions, fixed assets & depreciation, owner drawings/reimbursements, and recurring billing plans.
- **Deterministic financial statements & forecasting:** Server-computed Profit & Loss (accrual & cash), Balance Sheet (`Assets = Liabilities + Equity`), **Cash Flow Statement (Operating / Investing / Financing)**, **30/60/90-day Cash Runway & Tax Reserve Forecast (`cash_forecast`)**, AR Aging buckets, Client & Project Profitability, and a pure-Node **Accountant ZIP Pack** (CSVs, JSONs, and cleanly renamed linked PDFs).
- **Pluggable country tax packs (`tax-packs/`):** Ships with **United States (`us-2026`)**, **India (`in-fy2026-27`)**, **United Kingdom (`uk-2026-27`)**, and **UAE (`ae-2026`)** — with Canada, Australia, Singapore, Germany, and 12+ more markets on our [Country Tax Packs Roadmap & Contributing Guide](CONTRIBUTING.md).
- **Clear scope boundary:** Business Records Desk is a **deterministic double-entry bookkeeping and CPA/CA-ready records engine** — not a payroll processor (W-2/PF) or direct IRS/GST e-filing portal. It keeps your books balanced, audit-hashed, and ready for 1-click CPA/CA handoff.
- **Headless Chrome PDF engine:** Deterministic A4 invoice PDF generation without requiring Electron.
- **Optional Desktop App:** Launch `npm run desktop` to inspect the exact same workspace visually in Electron.

---

## Security & Trust Model

```mermaid
flowchart LR
  LLM["AI Chat Client\n(Untrusted Input & Prompts)"] -- "MCP stdio / HTTPS" --> MCP["Business Records Desk MCP\n(Deterministic Validation & Ledger)"]
  MCP -- "Read reports, draft, reconcile" --> DB["Local SQLite + Original Files\n(0o700 / 0o600 + Hash-Chained Audit)"]
  MCP -- "High-risk write\n(issue, cancel, lock, bank change)" --> Gate["Human Approval Gate\n(127.0.0.1 CSRF + 5-min TTL)"]
  Owner["Workspace Owner"] -- "Reviews & Clicks Approve" --> Gate
  Gate -- "Posts Balanced Journal + PDF" --> DB
```

- **Prompt-injection & DNS-rebinding resilience:** Invisible zero-width and Unicode bidi-override characters are stripped from extracted documents and CSVs; rendered HTML injects strict `Content-Security-Policy`; every local HTTP listener (approval gate, desktop server, and Streamable HTTP transport) strictly pins `Host` against `127.0.0.1:<port>` / `localhost:<port>` and rejects cross-origin / `Sec-Fetch-Site: cross-site` probes; high-risk writes cannot execute without out-of-band human approval.
- **Tamper-evident audit chain:** Every audit entry is SHA-256 hash-chained (`prev_hash` → `entry_hash`) and verifiable via `verify_workspace_integrity`.
- **Encrypted portable backups:** Use `scripts/encrypted-backup.mjs` (AES-256-GCM + `scrypt`) before storing backups off-device.

See [SECURITY.md](SECURITY.md) for the full threat model and vulnerability reporting instructions.

---

## Optional Desktop UI Screenshots

<details>
<summary>View Electron Desktop App screenshots (Overview, Invoices, Reports)</summary>

![Overview with example revenue, expenses and items needing attention](docs/screenshots/overview.png)
![Invoice list showing a draft and a partially paid invoice](docs/screenshots/invoices.png)
![Reports showing financial summaries and accountant export options](docs/screenshots/reports.png)

</details>

---

## Development & Testing

Requires **Node.js 24+** (and optionally Python 3.9+ for local PDF/OCR extraction and legacy backup scripts):

```bash
npm ci
npm ci --prefix mcp
npm run build:ui --prefix mcp   # Rebuilds the offline Apache ECharts MCP App bundle
npm test                        # Core ledger, invoicing, action centre & desktop tests
python3 -m unittest discover -s tests -p 'test_*.py'
npm test --prefix mcp           # MCP server, analytics, browser approval & integrity tests
```

## Contributing & License

- **Add a Country Tax Pack:** Copy any file in `tax-packs/` (e.g., `tax-packs/uk-2026-27.json`) and open a PR for your country (Canada, Australia, Germany, Singapore, etc.).
- See [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), and [LICENSE](LICENSE) (MIT).
- Confirm tax treatment and statutory filings with a qualified accountant or tax adviser.

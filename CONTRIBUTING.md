# Contributing to Business Records Desk

Thank you for your interest in contributing! Business Records Desk is built to give freelancers, studios, and small businesses a private, local-first, deterministic accounting ledger directly inside their desktop AI tools (**Claude Desktop, Antigravity, Gemini CLI, Cursor, and ChatGPT**).

---

## Country Tax Packs Roadmap (Top 20 Markets)

Core double-entry bookkeeping (balanced SQLite journals, Cash & Accrual P&L, Balance Sheet, AR Aging, Client Profitability, multi-currency FX, bank CSV reconciliation, and 1-click CPA/CA ZIP Packs) is **universal**. Country-specific reminders, fiscal year boundaries, expense hints, and registration threshold gauges live cleanly inside `tax-packs/`.

> **Scope reminder:** Tax packs provide structured bookkeeping checklists, fiscal-year defaults, and threshold alerts so your books stay CPA/CA-ready. They do **not** replace licensed tax advice, payroll processors, or direct government e-filing.

### Supported Today (4)
| Country | Pack File | Fiscal Year | Currency | Key Built-In Support |
|---|---|---|---|---|
| **United States** | `tax-packs/us-2026.json` | Jan – Dec | `USD` | Schedule C / LLC expense hints, W-9 / W-8BEN / 1099-NEC reminders, default `--demo` |
| **India** | `tax-packs/in-fy2026-27.json` | Apr – Mar | `INR` | GST ₹20L & Section 44ADA ₹75L gauges, TDS (194J/194C) + Form 16A tracking, `--demo --country IN` |
| **United Kingdom** | `tax-packs/uk-2026-27.json` | Apr – Apr | `GBP` | UK VAT £90k threshold gauge, Making Tax Digital & Self-Assessment reminders |
| **United Arab Emirates** | `tax-packs/ae-2026.json` | Jan – Dec | `AED` | UAE VAT AED 375k threshold gauge, Corporate Tax & Free Zone reminders |

### Next Up — In Planning (4)
| Country | Target Code | Currency | Focus Areas |
|---|---|---|---|
| **Canada** | `ca-2026` | `CAD` | GST/HST $30k small-supplier threshold, T2125 expense hints |
| **Australia** | `au-2026-27` | `AUD` | Jul–Jun FY, GST A$75k threshold, BAS quarterly reminders |
| **Singapore** | `sg-2026` | `SGD` | GST S$1M threshold, IRAS Form B / Form C-S reminders |
| **Germany** | `de-2026` | `EUR` | Kleinunternehmer threshold, USt-VA & GoBD record-retention notes |

### Community Contributions Welcome (12)
We welcome pull requests from founders, developers, and accountants in these markets (or any other country!):

| Country | Suggested ID | Currency | Key Local Bookkeeping Thresholds / Notes |
|---|---|---|---|
| **France** | `fr-2026` | `EUR` | Micro-entreprise / TVA thresholds, URSSAF & FEC export notes |
| **Netherlands** | `nl-2026` | `EUR` | KOR (kleineondernemersregeling) €20k BTW threshold, quarterly BTW |
| **Ireland** | `ie-2026` | `EUR` | VAT services threshold (€40k) & Revenue ROS reminders |
| **Spain** | `es-2026` | `EUR` | Autónomo IVA & IRPF quarterly Modelo 303 / 130 checklists |
| **Sweden** | `se-2026` | `SEK` | Moms thresholds, F-skatt & BAS chart-of-accounts notes |
| **Switzerland** | `ch-2026` | `CHF` | MWST/TVA CHF 100k threshold & AHV/AVS reminders |
| **Japan** | `jp-2026` | `JPY` | Qualified Invoice System (Tekikaku Seikyusho) & ¥10M consumption tax |
| **Brazil** | `br-2026` | `BRL` | MEI / Simples Nacional revenue brackets & Nota Fiscal reminders |
| **Mexico** | `mx-2026` | `MXN` | RESICO / CFDI invoice linkage & SAT monthly declarations |
| **South Africa** | `za-2026-27` | `ZAR` | Mar–Feb tax year, SARS VAT R1M threshold & provisional tax |
| **Saudi Arabia** | `sa-2026` | `SAR` | ZATCA VAT SAR 375k threshold & e-invoicing readiness notes |
| **New Zealand** | `nz-2026-27` | `NZD` | Apr–Mar tax year, IRD GST NZ$60k threshold |

---

## How to Add a New Country Tax Pack (10 Minutes)

1. **Copy an existing template:**
   ```bash
   cp tax-packs/us-2026.json tax-packs/<cc>-<year>.json
   ```
2. **Fill in verified, conservative metadata:**
   - `id`, `country` (ISO 3166-1 alpha-2), `currency` (ISO 4217), `tax_year`, `period_start`, `period_end`, `version`.
   - Keep `"review_status": "template-verify-with-ca"` and `"owner_ca_confirmation_required": true`.
   - Add concise, practical `reminders` (registration thresholds, contractor forms, receipt retention) and `expense_classification_hints` (`opex_examples`, `capex_examples`).
3. **(Optional) Add currency or threshold gauge support:**
   - If the currency is not yet in `SUPPORTED_CURRENCIES` in `lib/money.mjs`, add it there and in `mcp/ui/dashboard.js`.
   - If your country has a clear statutory registration threshold (e.g., VAT/GST), you can add a jurisdiction branch in `lib/analytics.mjs` so Chart #6 displays it automatically.
4. **Run the full test suite:**
   ```bash
   npm ci && npm ci --prefix mcp
   npm run build:ui --prefix mcp
   npm test && npm test --prefix mcp
   ```

---

## Development & Security Standards

Before opening a pull request, please verify:
- **Deterministic money math:** Always use integer minor units (`BigInt`) — never floating-point arithmetic for ledger totals.
- **Zero silent writes:** Any new high-risk or irreversible MCP tool (issuing, canceling, locking, changing bank/payment details) must go through `requireHumanApproval(...)`.
- **No personal or client data:** Never commit real invoices, receipts, `.sqlite` files, `.env` files, or real business identifiers. Use fictional test fixtures only.
- **Tests pass cleanly:** Both `npm test` (core app) and `npm test --prefix mcp` (MCP server, security, and CLI tests) must pass with zero failures.

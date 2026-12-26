# Security Policy & Threat Model

Business Records Desk is a **local-first, single-user accounting engine and MCP server**. Records and backups contain sensitive financial information—always enable full-disk encryption (FileVault / BitLocker / LUKS) and encrypt off-device backups.

## Reporting a Vulnerability

Please report suspected vulnerabilities privately to **mumbaicatalyst@gmail.com**. Avoid posting sensitive details, credentials, or private financial records in public GitHub issues.

---

## MCP & AI Trust Boundaries

- **Trusted Computing Base:** The deterministic Node.js + SQLite double-entry ledger, local OS user session, and out-of-band human approval (MCP form elicitation or loopback browser approval page).
- **Untrusted:** Connected LLMs (subject to indirect prompt injection), incoming emails, uploaded PDFs/images, bank CSV files, and client proposal HTML.

## Security Controls Implemented

1. **Out-of-Band Human Approval (`mcp/approval-server.mjs`):**
   High-risk mutations (`issue_invoice`, `cancel_invoice`, `prepare_invoice_correction`, `import_issued_invoice`, `issue_credit_note`, `update_payment_details`, and `lock_period`) require explicit human confirmation via MCP form elicitation or a single-use loopback browser approval page (`127.0.0.1:0`, strict `Host` and `Origin` validation, separate CSRF token, 5-minute TTL, bounded pending queue).
2. **Read-Only / Auditor Mode (`--read-only` / `BRD_READ_ONLY=1`):**
   Omits all write tools from the MCP tool registry so daily Q&A or accountant reviews have zero mutation surface. Even PDF-capable read tools (`client_statement` with `render_pdf: true`) return in-memory base64 PDFs with zero disk writes in read-only mode.
3. **Untrusted-Data Sanitization & XSS Defense (`lib/security.mjs`, `mcp/ui/dashboard.js`):**
   Strips zero-width and Unicode bidi-override characters (`U+200B`–`U+200F`, `U+202A`–`U+202E`, `U+2060`–`U+206F`, `U+FEFF`) from extracted documents, proposal inspections, and bank CSV rows; HTML-escapes all dynamic fields in the ECharts MCP App UI.
4. **Strict Rendering CSP (`mcp/render-pdf.mjs`, `lib/proposal-draft.mjs`):**
   Injects `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;` into every rendered invoice and proposal HTML document; headless Chrome executes with `--disable-javascript` and `--host-resolver-rules=MAP * ~NOTFOUND`.
5. **Tamper-Evident Audit Chain & Integrity Verifier (`verify_workspace_integrity`):**
   Every audit log entry is SHA-256 hash-chained (`prev_hash` → `entry_hash`). `verify_workspace_integrity` verifies:
   - Double-entry journal nets to exact `0` (overall and per-source).
   - Every stored document and issued PDF/JSON exists and matches its SHA-256 digest.
   - The audit hash chain is unbroken.
   - Workspace directory (`0o700`) and SQLite/stored files (`0o600`) have restricted permissions.
6. **Period Lock (`lock_period`):**
   Prevents backdated journal postings on or before `periodLockDate`.
7. **HTTP Transport & DNS-Rebinding Hardening (`mcp/http.mjs`, `server.mjs`, `mcp/approval-server.mjs`):**
   Loopback-only binding (`127.0.0.1`), strict `Host` header allowlist (`127.0.0.1:<port>` / `localhost:<port>`, plus opt-in `BRD_ALLOWED_HOSTS` / `BRD_RESOURCE_URL` for reverse-proxy setups) checked before discovery or auth to prevent DNS rebinding, `Sec-Fetch-Site: cross-site` and browser `Origin` rejection, constant-time bearer auth, bounded per-IP rate limiting (HTTP `429`), security response headers, and optional RFC 9728 `/.well-known/oauth-protected-resource` discovery.
8. **Idempotent Bank Statement Hashing (`lib/bank-reconcile.mjs`, `server.mjs`):**
   OFX/QFX rows are fingerprinted with a composite SHA-256 hash keyed on `FITID` + date + direction + minor amount; CSV rows (and OFX rows without `FITID`) hash normalized date/direction/amount/description/reference plus a per-statement same-day occurrence index so overlapping statement exports stay idempotent without dropping legitimate identical same-day charges.
9. **Authenticated Off-Device Backups (`scripts/encrypted-backup.mjs`):**
   AES-256-GCM encryption with `scrypt` key derivation for portable backup archives.

## Known Limits

- SQLite files on disk are **not encrypted at rest** by the application; rely on OS full-disk encryption and `scripts/encrypted-backup.mjs` for off-device copies.
- The local HTTP transport (`mcp/http.mjs`) must never be exposed directly to the public internet—always place HTTPS + OAuth 2.1 authentication in front of it.
- Unsigned desktop preview binaries are not notarized yet.

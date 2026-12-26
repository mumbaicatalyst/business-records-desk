/**
 * On-demand local loopback human-approval server (127.0.0.1:0).
 * Provides out-of-band browser approval (with optional inline PDF preview)
 * for MCP clients that do not support MCP form elicitation.
 *
 * Security invariants:
 * - Strictly binds to 127.0.0.1 on an ephemeral port.
 * - Rejects non-loopback Host headers and cross-origin Origin headers.
 * - Single-use 32-byte random approval token + separate CSRF token + 5-min TTL.
 * - Strict CSP, Cache-Control: no-store, X-Frame-Options: DENY.
 */
import http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const esc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function renderHumanSummary(summary) {
  if (!summary || typeof summary !== "object") {
    return `<p style="color:#57534E;">${esc(summary)}</p>`;
  }
  const inv = summary.invoice || summary;
  const rows = [];
  const add = (label, val) => {
    if (val !== undefined && val !== null && String(val).trim() !== "") {
      rows.push([label, String(val)]);
    }
  };
  add("Invoice Number", inv.invoice_number || summary.invoice_number || summary.number);
  add("Client", inv.customer?.name || summary.client || summary.client_name);
  const curr = inv.currency || summary.currency || "";
  const amt = inv.total ?? summary.total ?? summary.amount;
  if (amt !== undefined && amt !== null) {
    const sym = { USD: "$", INR: "₹", EUR: "€", GBP: "£", AED: "AED " }[curr] || (curr ? `${curr} ` : "");
    const num = Number(amt);
    add("Total Amount", Number.isFinite(num) ? `${sym}${num.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${curr}`.trim() : `${curr} ${amt}`.trim());
  }
  add("Issue Date", inv.issue_date || summary.issue_date || summary.date);
  add("Payment Due", inv.due_date || summary.due_date || summary.due);
  add("From", inv.vendor?.brand || summary.vendor || summary.business);
  if (summary.description || summary.line_description) {
    add("Description", summary.description || summary.line_description);
  }
  if (summary.reason) add("Reason", summary.reason);
  if (summary.lock_date) add("Lock Period Through", summary.lock_date);

  const cards = rows.length
    ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:16px;">${rows
        .map(
          ([k, v]) =>
            `<div style="background:#FAF9F5;border:1px solid #E5E0D6;border-radius:8px;padding:12px 14px;"><div style="font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:#57534E;margin-bottom:4px;">${esc(k)}</div><div style="font-size:15px;font-weight:600;color:#141413;">${esc(v)}</div></div>`,
        )
        .join("")}</div>`
    : "";

  const rawDetails = `<details style="margin-top:12px;"><summary style="cursor:pointer;font-size:12px;color:#57534E;user-select:none;">View technical audit payload (JSON)</summary><pre style="margin-top:8px;background:#FAF9F5;border:1px solid #DDD8CE;padding:12px 14px;border-radius:8px;overflow:auto;max-height:220px;font-size:11.5px;line-height:1.45;color:#141413;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${esc(JSON.stringify(summary, null, 2))}</pre></details>`;
  return cards + rawDetails;
}

export class LocalApprovalManager {
  constructor({ ttlMs = DEFAULT_TTL_MS } = {}) {
    this.ttlMs = ttlMs;
    this.pending = new Map();
    this.server = null;
    this.port = null;
  }

  async ensureStarted() {
    if (this.server && this.port) return this.port;
    this.server = http.createServer((req, res) => this.#handle(req, res));
    this.server.requestTimeout = 30_000;
    this.server.headersTimeout = 10_000;
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        this.port = this.server.address().port;
        this.server.unref();
        resolve();
      });
    });
    return this.port;
  }

  #sweepExpired() {
    const now = Date.now();
    for (const [token, item] of this.pending.entries()) {
      if (item.expiresAt <= now) {
        this.pending.delete(token);
      }
    }
  }

  async createApproval({ title, summary, pdfBase64 = null, execute }) {
    this.#sweepExpired();
    if (this.pending.size >= 32) {
      const oldestKey = this.pending.keys().next().value;
      if (oldestKey) this.pending.delete(oldestKey);
    }
    const port = await this.ensureStarted();
    const token = randomBytes(32).toString("base64url");
    const csrf = randomBytes(24).toString("base64url");
    const expiresAt = Date.now() + this.ttlMs;
    const entry = {
      token,
      csrf,
      title,
      summary,
      pdfBase64,
      execute,
      expiresAt,
      status: "pending",
      result: null,
      error: null,
    };
    this.pending.set(token, entry);
    const baseUrl = process.env.MUMBAI_MCP_PUBLIC_APPROVAL_URL?.replace(/\/+$/, "") || `http://127.0.0.1:${port}`;
    return {
      status: "approval_required",
      approval_id: token.slice(0, 16),
      approval_url: `${baseUrl}/approve/${token}`,
      expires_at: new Date(expiresAt).toISOString(),
      title,
      summary,
      next_step:
        "Open approval_url in your browser to visually review and click Approve or Reject. The AI cannot click this link for you.",
    };
  }

  getStatus(token) {
    this.#sweepExpired();
    const entry = this.pending.get(token);
    if (!entry) return null;
    return { status: entry.status, result: entry.result, error: entry.error };
  }

  async close() {
    if (!this.server) return;
    await new Promise((resolve) => this.server.close(() => resolve()));
    this.server = null;
    this.port = null;
    this.pending.clear();
  }

  async #handle(req, res) {
    const baseHeaders = {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; frame-src 'self' blob: data:; object-src 'self' data:; form-action 'self';",
    };

    const host = String(req.headers.host || "").trim().toLowerCase();
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) {
      res.writeHead(403, { ...baseHeaders, "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Invalid Host header.");
    }
    if (req.headers.origin && req.headers.origin !== `http://${host}`) {
      res.writeHead(403, { ...baseHeaders, "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Cross-origin requests are not allowed.");
    }

    this.#sweepExpired();
    const url = new URL(req.url || "/", `http://${host}`);
    const match = url.pathname.match(/^\/approve\/([A-Za-z0-9_-]{20,80})(?:\/(pdf|decide))?$/);
    if (!match) {
      res.writeHead(404, { ...baseHeaders, "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Approval link not found or expired.");
    }
    const [, token, sub] = match;
    const entry = this.pending.get(token);
    if (!entry) {
      res.writeHead(410, { ...baseHeaders, "Content-Type": "text/html; charset=utf-8" });
      return res.end("<!doctype html><html><body><h2>Approval link expired or already used.</h2></body></html>");
    }

    if (req.method === "GET" && sub === "pdf") {
      if (!entry.pdfBase64) {
        res.writeHead(404, { ...baseHeaders, "Content-Type": "text/plain" });
        return res.end("No PDF preview available.");
      }
      const bytes = Buffer.from(entry.pdfBase64, "base64");
      res.writeHead(200, {
        ...baseHeaders,
        "Content-Type": "application/pdf",
        "Content-Length": bytes.length,
        "X-Frame-Options": "SAMEORIGIN",
      });
      return res.end(bytes);
    }

    if (req.method === "GET" && !sub) {
      const pdfEmbed = entry.pdfBase64
        ? `<section style="margin-top:16px;"><h3 style="font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:#57534E;margin:0 0 8px;">Invoice PDF Preview (A4)</h3><iframe src="/approve/${esc(token)}/pdf" style="width:100%;height:340px;border:1px solid #DDD8CE;border-radius:8px;background:#FFFFFF;"></iframe></section>`
        : "";
      const body =
        entry.status !== "pending"
          ? `<p><strong>Status:</strong> ${esc(entry.status)}</p>${renderHumanSummary(entry.result || entry.error)}`
          : `${renderHumanSummary(entry.summary)}
             ${pdfEmbed}
             <form method="POST" action="/approve/${esc(token)}/decide" style="margin-top:20px;display:flex;gap:12px;align-items:center;">
               <input type="hidden" name="csrf" value="${esc(entry.csrf)}">
               <button type="submit" name="decision" value="approve" style="background:#15803D;color:#FFFFFF;border:0;padding:11px 22px;border-radius:7px;font-weight:600;font-size:14px;cursor:pointer;">Approve &amp; Execute</button>
               <button type="submit" name="decision" value="reject" style="background:#FFFFFF;color:#B91C1C;border:1px solid #FCA5A5;padding:10px 18px;border-radius:7px;font-weight:600;font-size:14px;cursor:pointer;">Reject</button>
             </form>`;
      res.writeHead(200, { ...baseHeaders, "Content-Type": "text/html; charset=utf-8" });
      return res.end(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(entry.title)}</title></head><body style="margin:0;padding:36px 16px;background:#F5F2EB;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text',sans-serif;color:#141413;"><main style="max-width:860px;margin:0 auto;background:#FFFFFF;border:1px solid #DDD8CE;border-radius:12px;padding:28px 32px;box-shadow:0 12px 32px rgba(20,20,19,0.06);"><div style="font-size:11px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#57534E;margin-bottom:6px;">Local 127.0.0.1 Approval Gate · Single-Use Token</div><h2 style="margin:0 0 8px;font-size:24px;letter-spacing:-0.02em;">${esc(entry.title)}</h2><p style="margin:0 0 18px;color:#57534E;font-size:13.5px;">Review every detail carefully before approving. Expires at ${esc(new Date(entry.expiresAt).toISOString())}.</p>${body}</main></body></html>`,
      );
    }

    if (req.method === "POST" && sub === "decide") {
      if (entry.status !== "pending") {
        res.writeHead(409, { ...baseHeaders, "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "Approval token already consumed.", status: entry.status }));
      }
      let raw = "";
      for await (const chunk of req) {
        raw += chunk.toString("utf8");
        if (raw.length > 16_384) {
          res.writeHead(413, { ...baseHeaders, "Content-Type": "text/plain" });
          return res.end("Payload too large.");
        }
      }
      const params = new URLSearchParams(raw);
      if (!safeEqual(params.get("csrf"), entry.csrf)) {
        res.writeHead(403, { ...baseHeaders, "Content-Type": "text/plain" });
        return res.end("Invalid CSRF token.");
      }
      const decision = params.get("decision");
      if (decision === "reject") {
        entry.status = "rejected";
        this.pending.delete(token);
        res.writeHead(200, { ...baseHeaders, "Content-Type": "text/html; charset=utf-8" });
        return res.end("<!doctype html><html><body><h2>Action rejected. No changes were made.</h2></body></html>");
      }
      if (decision !== "approve") {
        res.writeHead(400, { ...baseHeaders, "Content-Type": "text/plain" });
        return res.end("Invalid decision.");
      }
      try {
        entry.status = "executing";
        entry.result = await entry.execute();
        entry.status = "approved";
        this.pending.delete(token);
        res.writeHead(200, { ...baseHeaders, "Content-Type": "text/html; charset=utf-8" });
        return res.end(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Approved &amp; Completed</title></head><body style="margin:0;padding:36px 16px;background:#F5F2EB;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text',sans-serif;color:#141413;"><main style="max-width:760px;margin:0 auto;background:#FFFFFF;border:1px solid #DDD8CE;border-radius:12px;padding:28px 32px;box-shadow:0 12px 32px rgba(20,20,19,0.06);"><div style="display:inline-block;padding:4px 10px;border-radius:999px;background:#E6F4EA;color:#15803D;font-size:12px;font-weight:600;margin-bottom:10px;">✓ Verified &amp; Posted to SQLite Ledger</div><h2 style="margin:0 0 8px;font-size:24px;">Approved &amp; Completed</h2><p style="margin:0 0 18px;color:#57534E;font-size:14px;">Your action has been recorded with a SHA-256 audit entry. You can close this tab and return to your AI chat.</p>${renderHumanSummary(entry.result)}</main></body></html>`,
        );
      } catch (err) {
        entry.status = "failed";
        entry.error = String(err?.message || "Operation failed.");
        this.pending.delete(token);
        res.writeHead(400, { ...baseHeaders, "Content-Type": "text/html; charset=utf-8" });
        return res.end(
          `<!doctype html><html><body style="font-family:-apple-system,sans-serif;max-width:720px;margin:32px auto;"><h2>Execution failed</h2><pre>${esc(entry.error)}</pre></body></html>`,
        );
      }
    }

    res.writeHead(405, { ...baseHeaders, "Content-Type": "text/plain" });
    return res.end("Method not allowed.");
  }
}

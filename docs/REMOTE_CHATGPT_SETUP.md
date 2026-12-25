# Remote & ChatGPT Setup Guide (Self-Hosted)

Local AI clients (**Claude Desktop, Antigravity, Gemini CLI, Cursor**) connect directly over local `stdio` with zero server hosting.

If you want to connect **ChatGPT Web/Mobile (Developer Mode)** or **Claude Web** from your phone when your laptop is asleep, you need an always-on private HTTPS endpoint in front of `mcp/http.mjs`.

## Security Rules

- **Never expose port `4319` directly to the internet.** `mcp/http.mjs` binds strictly to `127.0.0.1:4319`.
- **Always front it with HTTPS + OAuth 2.1** (e.g., Cloudflare Tunnel + Cloudflare Access, or Caddy + an OAuth 2.1 proxy).
- **One isolated workspace per business.** Never share a single `BRD_DATA_DIR` across multiple businesses.
- **Encrypt off-device backups** with `scripts/encrypted-backup.mjs` (AES-256-GCM).

## 1. Start the Loopback Streamable HTTP Server

Generate a strong 32+ byte bearer token and launch `mcp/http.mjs`:

```bash
export BRD_DATA_DIR="/var/lib/business-records-desk/data"
export BRD_HTTP_TOKEN="$(openssl rand -base64 36)"
export BRD_HTTP_PORT="4319"
export BRD_BROWSER_APPROVAL="1"
# Optional: enable RFC 9728 OAuth 2.1 metadata discovery
export BRD_OAUTH_ISSUER="https://auth.yourdomain.com"
export BRD_RESOURCE_URL="https://books.yourdomain.com"

node mcp/http.mjs
```

Verify unauthenticated requests are rejected with `401 Unauthorized`:

```bash
curl -i -X POST http://127.0.0.1:4319/mcp
```

## 2. Place HTTPS + OAuth 2.1 in Front

ChatGPT Custom Connectors (Developer Mode) require:
1. Public HTTPS endpoint ending in `/mcp` (Streamable HTTP).
2. **OAuth 2.1** with PKCE (`S256`), RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource`), and RFC 8707 Resource Indicators.

Once your reverse proxy / OAuth gateway validates the user's OAuth token and forwards authenticated requests to `http://127.0.0.1:4319/mcp` with the internal `Authorization: Bearer $BRD_HTTP_TOKEN` header:
1. Enable **Developer Mode** in ChatGPT Settings.
2. Add your connector URL: `https://books.yourdomain.com/mcp`.
3. Complete the OAuth sign-in flow.

## 3. Human Approval Remotely

Stateless HTTP cannot use interactive MCP form elicitation. With `BRD_BROWSER_APPROVAL=1` (and `MUMBAI_MCP_PUBLIC_APPROVAL_URL` routed through your authenticated HTTPS gateway), high-risk actions (`issue_invoice`, `cancel_invoice`, `lock_period`, `update_payment_details`) return a 5-minute single-use approval link so you can inspect the invoice PDF and tap **Approve** in your browser.

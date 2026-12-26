# Business Records Desk MCP Server

Model Context Protocol (MCP) server and interactive **Apache ECharts MCP App** for Business Records Desk.

## Quick Run (`npx`)

```bash
# Try a pre-seeded synthetic demo workspace
npx -y business-records-desk-mcp --demo

# Run against your own persistent local folder (auto-created if missing)
npx -y business-records-desk-mcp --data-dir ~/accounting-books

# Read-only auditor mode (omits all mutating tools)
npx -y business-records-desk-mcp --data-dir ~/accounting-books --read-only
```

## Environment Variables

| Variable | Purpose | Default |
|---|---|---|
| `BRD_DATA_DIR` | Absolute path to workspace directory | `~/.business-records-desk/workspace` (via CLI) |
| `BRD_READ_ONLY` | Set to `1` to register read-only tools only | `0` |
| `BRD_BROWSER_APPROVAL` | Set to `1` to use local browser approval links with PDF preview | `1` in CLI, `0` in direct `server.mjs` |
| `BRD_HTTP_TOKEN` | 32+ byte secret for `http.mjs` loopback Streamable HTTP | Required for `http.mjs` |
| `BRD_HTTP_PORT` | Loopback port for `http.mjs` | `4319` |
| `BRD_ALLOWED_HOSTS` | Comma-separated extra `Host` headers allowed behind a reverse proxy | Loopback only (`127.0.0.1:<port>`, `localhost:<port>`) |
| `BRD_RATE_LIMIT` | Max requests per IP per minute on `http.mjs` | `120` |

## Rebuilding the ECharts Dashboard Bundle

```bash
npm run build:ui
npm test
```

See [AGENT.md](AGENT.md) for AI operator instructions and [../SECURITY.md](../SECURITY.md) for the security threat model.

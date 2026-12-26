import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const token = process.env.BRD_HTTP_TOKEN || process.env.MUMBAI_MCP_HTTP_TOKEN;
if (!token || Buffer.byteLength(token) < 32)
  throw Error("Set a strong BRD_HTTP_TOKEN (or MUMBAI_MCP_HTTP_TOKEN) of at least 32 bytes.");
const port = Number(process.env.BRD_HTTP_PORT || process.env.MUMBAI_MCP_HTTP_PORT || 4319);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid MCP port.");
const rateLimitMax = Number(process.env.BRD_RATE_LIMIT || process.env.MUMBAI_MCP_RATE_LIMIT || 120);
const oauthIssuer = (process.env.BRD_OAUTH_ISSUER || process.env.MUMBAI_MCP_OAUTH_ISSUER)?.replace(/\/+$/, "") || "";
const resourceUrl = (process.env.BRD_RESOURCE_URL || process.env.MUMBAI_MCP_RESOURCE_URL)?.replace(/\/+$/, "") || "";
const extraAllowedHosts = String(process.env.BRD_ALLOWED_HOSTS || process.env.MUMBAI_MCP_ALLOWED_HOSTS || "")
  .split(",")
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);
const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, ...extraAllowedHosts]);
if (resourceUrl) {
  try {
    allowedHosts.add(new URL(resourceUrl).host.toLowerCase());
  } catch {}
}

const { createServer } = await import("./server.mjs");
const expected = Buffer.from(token);
const rateBuckets = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  const windowMs = 60_000;
  if (rateBuckets.size > 1000) {
    for (const [k, b] of rateBuckets.entries()) {
      if (b.resetAt <= now) rateBuckets.delete(k);
    }
  }
  let bucket = rateBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(ip, bucket);
  }
  bucket.count++;
  return bucket.count <= rateLimitMax;
}

const secHeaders = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

const listener = http.createServer(async (req, res) => {
  const reject = (status, message, extra = {}) => {
    res.writeHead(status, { ...secHeaders, "Content-Type": "application/json", ...extra });
    res.end(JSON.stringify({ error: message }));
  };

  const host = String(req.headers.host || "").trim().toLowerCase();
  if (!host || !allowedHosts.has(host)) return reject(403, "Invalid Host header.");

  if (req.headers.origin) return reject(403, "Browser origins are not accepted.");
  if (req.headers["sec-fetch-site"] === "cross-site") return reject(403, "Cross-site requests are not accepted.");

  const ip = req.socket?.remoteAddress || "unknown";
  if (!checkRateLimit(ip)) {
    return reject(429, "Rate limit exceeded.", { "Retry-After": "60" });
  }

  // RFC 9728 Protected Resource Metadata discovery for OAuth 2.1 proxies / ChatGPT remote connectors
  if (req.method === "GET" && req.url === "/.well-known/oauth-protected-resource") {
    if (!oauthIssuer || !resourceUrl) {
      return reject(404, "OAuth 2.1 metadata is not configured.");
    }
    res.writeHead(200, { ...secHeaders, "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        resource: resourceUrl,
        authorization_servers: [oauthIssuer],
        bearer_methods_supported: ["header"],
        scopes_supported: ["accounting:read", "accounting:write"],
      }),
    );
  }

  const authorization = req.headers.authorization || "";
  const wwwAuth =
    oauthIssuer && resourceUrl
      ? { "WWW-Authenticate": `Bearer resource_metadata="${resourceUrl}/.well-known/oauth-protected-resource"` }
      : {};
  if (!authorization.startsWith("Bearer ")) return reject(401, "Unauthorized", wwwAuth);
  const supplied = Buffer.from(authorization.slice(7));
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return reject(401, "Unauthorized", wwwAuth);
  }

  if (req.method !== "POST" || req.url !== "/mcp") return reject(404, "Not found");
  try {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 15 * 1024 * 1024) return reject(413, "Request too large");
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    const mcp = createServer();
    res.on("close", () => {
      transport.close().catch(() => {});
      mcp.close().catch(() => {});
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch {
    if (!res.headersSent) reject(400, "Invalid request");
  }
});
listener.requestTimeout = 120000;
listener.headersTimeout = 10000;
listener.listen(port, "127.0.0.1", () => console.error(`Accounting MCP listening on 127.0.0.1:${port}`));

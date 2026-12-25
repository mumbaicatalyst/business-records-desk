import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { injectStrictCsp } from "../lib/security.mjs";

const require = createRequire(import.meta.url);
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const RENDER_TIMEOUT_MS = 60_000;

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

export function findChromeBinary() {
  for (const candidate of CHROME_CANDIDATES) {
    if (typeof candidate === "string" && existsSync(candidate)) return candidate;
  }
  return null;
}

function validatePdfBuffer(pdf) {
  if (pdf.length > MAX_PDF_BYTES) {
    throw Error("Invoice PDF exceeds 10 MB.");
  }
  if (
    pdf.subarray(0, 5).toString() !== "%PDF-" ||
    !pdf.subarray(-2048).includes(Buffer.from("%%EOF"))
  ) {
    throw Error(`Invoice PDF renderer returned an incomplete file (${pdf.length} bytes).`);
  }
  return pdf;
}

function renderWithChrome(html, chromePath) {
  const workDir = mkdtempSync(join(tmpdir(), "accounting-chrome-pdf-"));
  const profileDir = join(workDir, "profile");
  const htmlPath = join(workDir, "invoice.html");
  const pdfPath = join(workDir, "invoice.pdf");
  writeFileSync(htmlPath, html, "utf8");

  return new Promise((resolve, reject) => {
    const args = [
      "--headless=new",
      "--disable-gpu",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-sync",
      "--disable-default-apps",
      "--disable-component-update",
      "--disable-translate",
      "--metrics-recording-only",
      "--no-first-run",
      "--no-default-browser-check",
      "--mute-audio",
      "--disable-javascript",
      "--host-resolver-rules=MAP * ~NOTFOUND",
      "--no-pdf-header-footer",
      `--user-data-dir=${profileDir}`,
      `--print-to-pdf=${pdfPath}`,
      `file://${htmlPath}`,
    ];
    const child = spawn(chromePath, args, { stdio: ["ignore", "pipe", "pipe"] });
    const stderrChunks = [];
    let stderrSize = 0;
    let settled = false;

    const cleanup = () => {
      try {
        rmSync(workDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup of our own isolated temp dir.
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      reject(err);
    };

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(Error("Invoice PDF rendering timed out (Chrome)."));
    }, RENDER_TIMEOUT_MS);

    child.stderr.on("data", (chunk) => {
      if (stderrSize >= 1024) return;
      const slice = chunk.subarray(0, 1024 - stderrSize);
      stderrChunks.push(slice);
      stderrSize += slice.length;
    });

    child.on("error", (error) => fail(error));
    child.on("close", (code, signal) => {
      if (settled) return;
      clearTimeout(timer);
      try {
        if (code !== 0 || !existsSync(pdfPath)) {
          const detail = Buffer.concat(stderrChunks)
            .toString("utf8")
            .replace(/[\r\n\t]+/g, " ")
            .trim()
            .slice(0, 240);
          return fail(
            Error(
              `Invoice PDF rendering failed (chrome exit=${code ?? "null"}, signal=${signal ?? "none"})${detail ? ": " + detail : "."}`,
            ),
          );
        }
        const pdf = validatePdfBuffer(readFileSync(pdfPath));
        settled = true;
        cleanup();
        resolve(pdf.toString("base64"));
      } catch (err) {
        fail(err);
      }
    });
  });
}

function renderWithElectron(html) {
  const electron = require("electron");
  if (typeof electron !== "string" || !existsSync(electron)) {
    throw Error("Neither Chrome/Chromium nor Electron is available to render invoice PDFs.");
  }
  return new Promise((resolve, reject) => {
    const child = spawn(electron, [fileURLToPath(new URL("./print-pdf.cjs", import.meta.url))], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const chunks = [];
    const stderrChunks = [];
    let size = 0;
    let stderrSize = 0;
    let failed = false;
    const timer = setTimeout(() => {
      failed = true;
      child.kill();
      reject(Error("Invoice PDF rendering timed out."));
    }, RENDER_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_PDF_BYTES) {
        failed = true;
        child.kill();
        reject(Error("Invoice PDF exceeds 10 MB."));
      } else chunks.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      if (stderrSize >= 1024) return;
      const slice = chunk.subarray(0, 1024 - stderrSize);
      stderrChunks.push(slice);
      stderrSize += slice.length;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      if (!failed) reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (failed) return;
      if (code !== 0) {
        const detail = Buffer.concat(stderrChunks)
          .toString("utf8")
          .replace(/[\r\n\t]+/g, " ")
          .trim()
          .slice(0, 240);
        return reject(
          Error(
            `Invoice PDF rendering failed (exit=${code ?? "null"}, signal=${signal ?? "none"})${detail ? ": " + detail : "."}`,
          ),
        );
      }
      try {
        resolve(validatePdfBuffer(Buffer.concat(chunks)).toString("base64"));
      } catch (err) {
        reject(err);
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(html);
  });
}

export async function renderPdf(html) {
  if (typeof html !== "string" || !html.length) {
    throw Error("Invoice HTML is empty.");
  }
  if (html.length > 2_000_000) {
    throw Error("Invoice HTML exceeds 2 MB limit.");
  }
  const safeHtml = injectStrictCsp(html);
  const engine = (process.env.MUMBAI_PDF_ENGINE || "auto").toLowerCase();
  if (engine === "electron") return renderWithElectron(safeHtml);
  const chromePath = findChromeBinary();
  if (chromePath) return renderWithChrome(safeHtml, chromePath);
  if (engine === "chrome") {
    throw Error("MUMBAI_PDF_ENGINE=chrome requested, but no Chrome/Chromium binary was found.");
  }
  return renderWithElectron(safeHtml);
}

export function pdfEngineStatus() {
  const chromePath = findChromeBinary();
  return {
    configured: (process.env.MUMBAI_PDF_ENGINE || "auto").toLowerCase(),
    chrome_available: Boolean(chromePath),
    chrome_path: chromePath,
    electron_fallback: true,
  };
}

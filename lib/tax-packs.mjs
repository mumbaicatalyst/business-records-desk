import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PACK_DIR = fileURLToPath(new URL("../tax-packs", import.meta.url));

export function listTaxPacks() {
  if (!existsSync(PACK_DIR)) return [];
  return readdirSync(PACK_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => {
      const pack = JSON.parse(readFileSync(join(PACK_DIR, f), "utf8"));
      return {
        id: pack.id,
        country: pack.country,
        currency: pack.currency,
        tax_year: pack.tax_year,
        period_start: pack.period_start,
        period_end: pack.period_end,
        version: pack.version,
        review_status: pack.review_status,
      };
    });
}

export function getTaxPack(idOrCountry) {
  if (!existsSync(PACK_DIR)) throw Error("Tax packs directory is missing.");
  const target = String(idOrCountry || "").trim().toLowerCase();
  const files = readdirSync(PACK_DIR).filter((f) => f.endsWith(".json")).sort();
  for (const f of files) {
    const pack = JSON.parse(readFileSync(join(PACK_DIR, f), "utf8"));
    if (
      String(pack.id).toLowerCase() === target ||
      String(pack.country).toLowerCase() === target
    ) {
      return pack;
    }
  }
  throw Error(`Tax pack not found for "${idOrCountry}". Available: ${files.map((f) => f.replace(/\.json$/, "")).join(", ")}`);
}

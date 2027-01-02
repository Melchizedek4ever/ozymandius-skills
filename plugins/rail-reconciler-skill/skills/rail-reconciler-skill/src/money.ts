// Exact amounts. Everything is a whole number of 10^-12 units, so nothing is ever rounded.
import { createHash } from "node:crypto";

/** A problem with the input or the command. The message is safe to show. */
export class ReconcileError extends Error { constructor(readonly code: string, message: string) { super(message); } }
export const sha256 = (v: string | Uint8Array): string => createHash("sha256").update(v).digest("hex");

const PLACES = 12, NONE = new Set("BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF".split(" ")), THREE = new Set("BHD IQD JOD KWD LYD OMR TND".split(" "));
/** Decimal places of a currency. Codes that are not three letters, such as USDC, may have up to 12. */
export const placesOf = (currency: string, own: Record<string, number> = {}): number => Object.hasOwn(own, currency) ? own[currency]! : NONE.has(currency) ? 0 : THREE.has(currency) ? 3 : currency.length === 3 ? 2 : PLACES;

/** Reads a printed amount, or returns null if it has more than one reading or anything unexpected in it. */
export function parseAmount(raw: string, decimal: "." | ","): bigint | null {
  let t = raw.replace(/[\u00a0\u202f]/g, " ").replace(/\u2212/g, "-").trim(), negative = false;
  const signs = [/^\((.*)\)$/, /^-(.*)$/, /^(.*)-$/].map((re) => re.exec(t)).filter((m) => m !== null);
  if (signs.length > 1) return null;
  if (signs[0]) { negative = true; t = signs[0][1]!.trim(); } else t = t.replace(/^\+/, "");
  const m = (decimal === "." ? /^(\d+|\d{1,3}(?:([ ,'])\d{3})(?:\2\d{3})*)(?:\.(\d+))?$/ : /^(\d+|\d{1,3}(?:([ .'])\d{3})(?:\2\d{3})*)(?:,(\d+))?$/).exec(t);
  if (!m) return null;
  const whole = m[1]!.replace(/\D/g, ""), part = (m[3] ?? "").replace(/0+$/, "");
  if (whole.length > 24 || part.length > PLACES) return null;
  const n = BigInt(whole + part.padEnd(PLACES, "0")); return negative ? -n : n;
}
export const fits = (n: bigint, places: number): boolean => n % 10n ** BigInt(PLACES - places) === 0n;
/** Plain decimal text with at least `places` digits after the point (2 for long codes). */
export function show(n: bigint, places: number): string {
  const min = places === PLACES ? 2 : places, t = (n < 0n ? -n : n).toString().padStart(PLACES + 1, "0"), part = t.slice(-PLACES).replace(/0+$/, "").padEnd(min, "0");
  return `${n < 0n ? "-" : ""}${t.slice(0, -PLACES)}${part ? `.${part}` : ""}`;
}

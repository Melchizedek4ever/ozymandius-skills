/** Exact decimal arithmetic on BigInt. No monetary value is ever added as a float. */
export interface Decimal {
  units: bigint;
  scale: number;
}

const DECIMAL = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?$/;

export function parseDecimal(text: string): Decimal | null {
  const m = DECIMAL.exec(text);
  if (!m) return null;
  const fraction = m[3] ?? "";
  const units = BigInt(`${m[2]}${fraction}`);
  return { units: m[1] === "-" ? -units : units, scale: fraction.length };
}

/**
 * Accepts a decimal string or a number. A number is read by its shortest decimal form, so
 * 0.1 + 0.2 shows up as 0.30000000000000004 and fails the scale check instead of being rounded.
 */
export function toDecimal(value: unknown): Decimal | null {
  if (typeof value === "string") return parseDecimal(value);
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return parseDecimal(String(value));
}

/** Doubles hold 15 significant digits reliably; beyond that, rounding may already have happened. */
export function isUnsafeMoneyNumber(value: number): boolean {
  return value.toString().replace(/e.*$/, "").replace(/[-.]/g, "").replace(/^0+/, "").replace(/0+$/, "").length > 15
    || Math.abs(value) > Number.MAX_SAFE_INTEGER;
}

function rescale(d: Decimal, scale: number): bigint {
  return d.units * 10n ** BigInt(scale - d.scale);
}

export function add(a: Decimal, b: Decimal): Decimal {
  const scale = Math.max(a.scale, b.scale);
  return { units: rescale(a, scale) + rescale(b, scale), scale };
}

export function negate(d: Decimal): Decimal {
  return { units: -d.units, scale: d.scale };
}

export function withinTolerance(a: Decimal, b: Decimal, tolerance: Decimal): boolean {
  const diff = add(a, negate(b));
  const abs = diff.units < 0n ? negate(diff) : diff;
  return add(abs, negate(tolerance)).units <= 0n;
}

/** ISO 4217 codes by number of minor-unit digits. */
const MINOR_UNITS: Readonly<Record<number, string>> = {
  0: "BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF",
  2: "AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CNY COP CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL HTG HUF IDR ILS INR IRR JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD UYU UZS VED VES WST XCD XCG YER ZAR ZMW ZWG",
  3: "BHD IQD JOD KWD LYD OMR TND",
  4: "CLF UYW",
};

const SCALE_BY_CURRENCY: ReadonlyMap<string, number> = new Map(
  Object.entries(MINOR_UNITS).flatMap(([scale, codes]) => codes.split(" ").map((c) => [c, Number(scale)] as const)),
);

export function currencyScale(code: unknown): number | undefined {
  return typeof code === "string" ? SCALE_BY_CURRENCY.get(code) : undefined;
}

// Every shape that crosses a boundary. Unknown fields are refused, so a typing mistake cannot switch a check off.
import { z } from "zod";

export const ENGINE = "rail-reconciler-skill/1.0.0";
const id = z.string().max(60).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "may hold letters, digits, - and _");
const label = z.string().trim().min(1).max(300), hash = z.string().regex(/^[0-9a-f]{64}$/, "must be a SHA-256 in lower case");
const code = z.string().regex(/^[A-Z][A-Z0-9]{2,9}$/, "must be a code such as EUR or USDC"), day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const decimal = z.string().regex(/^-?\d{1,24}(\.\d{1,12})?$/, "must be a plain decimal as text");
const file = z.object({ path: z.string().min(1).max(400), sha256: hash.optional() }).strict();
const values = z.array(z.string().max(200));

const sourceSchema = file.extend({
  name: label, rail: z.enum(["ledger", "bank", "card_processor", "ach", "sepa", "wire", "instant", "stablecoin", "other"]),
  delimiter: z.enum([",", ";", "\t", "|"]), header_row: z.number().int().min(1).max(100).default(1),
  decimal: z.enum([".", ","]), date_format: z.enum(["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY", "DD.MM.YYYY"]),
  columns: z.object({
    /** Null if the export has no id. Then a row that was exported twice cannot be told from two payments. */
    id: label.nullable(), date: label,
    /** One signed column, or one for money out and one for money in. */
    amount: z.union([label, z.object({ out: label, in: label }).strict()]),
    /** Only used to explain a difference. */
    fee: label.optional(),
  }).strict(),
  currency: z.union([z.object({ fixed: code }).strict(), z.object({ column: label }).strict()]),
  /** The reference both sides share. With `starts_with` it is the one word in the cell that starts so. */
  reference: z.object({ column: label, starts_with: z.string().min(2).max(40).optional() }).strict().nullable(),
  /** True if this file shows money in as negative. */
  flip_sign: z.boolean(),
  /** What each value of a status or type column means. A value that is not listed stops the run. */
  states: z.array(z.object({ column: label, count: values.min(1), pending: values.default([]), leave_out: values.default([]) }).strict()).default([]),
  /** Printed balances by currency. They prove that no row is missing. Null if the source has none. */
  balances: z.record(code, z.object({ opening: decimal, closing: decimal }).strict()).nullable(),
}).strict();
export type Source = z.infer<typeof sourceSchema>;

export const configSchema = z.object({
  schema: z.literal("rail-reconciler/config@1.0.0"), run_id: id, as_of: z.string().datetime({ offset: true }), left: sourceSchema, right: sourceSchema,
  /** Pairs with the same amount, close dates and no reference to go by. `suggest` leaves them open. */
  same_amount: z.object({ days: z.number().int().min(0).max(31), use: z.enum(["suggest", "accept"]) }).strict(),
  /** Matches a named person decided on. */
  confirmed: z.array(z.object({ left: z.array(label).min(1), right: z.array(label).min(1), by: label, reason: label }).strict()).default([]),
  /** open-items.json of the run before. */
  previous: file.nullable(),
  /** Decimal places, where a currency or token differs from the usual. */
  precision: z.record(code, z.number().int().min(0).max(12)).default({}),
}).strict();
export type Config = z.infer<typeof configSchema>;

const openEntry = z.object({ id: label, date: day, currency: code, amount: decimal, fee: decimal.nullable(), reference: z.string().nullable(), pending: z.boolean() }).strict();
export const openSchema = z.object({ schema: z.literal("rail-reconciler/open-items@1.0.0"), run_id: id, left: z.object({ name: label, entries: z.array(openEntry) }).strict(), right: z.object({ name: label, entries: z.array(openEntry) }).strict() }).strict();
export type OpenItems = z.infer<typeof openSchema>;

const side = z.object({ source: z.string(), ref: z.string(), amount: decimal }).strict();
/** The receipt that dealroom-packet-skill reads. */
export const receiptSchema = z.object({
  schema: z.literal("dealroom-packet/reconciliation@1.0.0"), made_by: z.string(), as_of: z.string(), status: z.enum(["RECONCILED", "VARIANCE", "INCOMPLETE"]),
  lines: z.array(z.object({ id, currency: z.string().regex(/^[A-Z]{3}$/), left: side.nullable(), right: side.nullable(), variance: decimal.nullable(), note: z.string().min(1).max(500).nullable() }).strict()).min(1),
}).strict();
export type Receipt = z.infer<typeof receiptSchema>;

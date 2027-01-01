import { randomUUID } from "node:crypto";
import { appendFileSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, cloneStrictJson, sha256, type JsonValue } from "./json.js";
import type { Receipt, RejectedEnvelope } from "./schemas.js";

/**
 * `claim` must be atomic: of two concurrent calls with one key, exactly one gets null.
 * The other gets the stored receipt. In Redis, use SET key value NX.
 */
export interface ReceiptStore {
  claim(key: string, receipt: Receipt): Receipt | null | Promise<Receipt | null>;
  /** Frees a key so a step that failed after PASS can be retried. */
  release(key: string): void | Promise<void>;
}

export interface DeadLetterSink {
  send(envelope: RejectedEnvelope): void | Promise<void>;
}

export class MemoryReceiptStore implements ReceiptStore {
  readonly #receipts = new Map<string, Receipt>();
  claim(key: string, receipt: Receipt): Receipt | null {
    const existing = this.#receipts.get(key);
    if (existing) return existing;
    this.#receipts.set(key, receipt);
    return null;
  }
  release(key: string): void {
    this.#receipts.delete(key);
  }
}

/** One file per key. link() fails if the target exists, which makes the claim atomic across processes. */
export class FileReceiptStore implements ReceiptStore {
  constructor(private readonly directory: string) {
    mkdirSync(directory, { recursive: true });
  }
  #file(key: string): string {
    return join(this.directory, `${sha256(key)}.json`);
  }
  claim(key: string, receipt: Receipt): Receipt | null {
    const temporary = join(this.directory, `.${randomUUID()}.tmp`);
    writeFileSync(temporary, JSON.stringify(receipt), { flag: "wx", mode: 0o600 });
    try {
      linkSync(temporary, this.#file(key));
      return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      return JSON.parse(readFileSync(this.#file(key), "utf8")) as Receipt;
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  release(key: string): void {
    rmSync(this.#file(key), { force: true });
  }
}

/** Appends one sanitized envelope per line. The raw payload is never written. */
export class FileDeadLetterSink implements DeadLetterSink {
  constructor(private readonly file: string) {}
  send(envelope: RejectedEnvelope): void {
    appendFileSync(this.file, `${JSON.stringify(envelope)}\n`, { mode: 0o600 });
  }
}

export function createReceipt(fields: Omit<Receipt, "receipt_id">): Receipt {
  return { receipt_id: sha256(canonicalJson(fields as unknown as JsonValue)), ...fields };
}

/**
 * True if `payload` is exactly what the guard forwarded under this receipt.
 * Detects accidental change, not forgery: receipts are hashed, not signed.
 */
export function verifyReceipt(receipt: Receipt, payload: unknown): boolean {
  try {
    const { receipt_id, ...fields } = receipt;
    return createReceipt(fields).receipt_id === receipt_id && sha256(canonicalJson(cloneStrictJson(payload))) === receipt.output_sha256;
  } catch {
    return false;
  }
}

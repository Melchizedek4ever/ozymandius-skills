// Where records live. A store only needs three operations; both writes must be atomic compare-and-set.
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { LedgerRecord } from './schemas.js';

export interface LedgerStore {
  /** The latest record, never a stale copy: read from the primary, not from a replica. Null only when there is none. */
  get(key: string): Promise<unknown>;
  /** True only if no record existed and this one was stored. */
  insert(record: LedgerRecord): Promise<boolean>;
  /** True only if the stored version was `expected` and this record replaced it. */
  replace(record: LedgerRecord, expected: number): Promise<boolean>;
}

/** For tests. One process, gone after a restart. */
export class MemoryStore implements LedgerStore {
  private rows = new Map<string, string>();
  async get(key: string): Promise<unknown> { const r = this.rows.get(key); return r === undefined ? null : JSON.parse(r); }
  async insert(r: LedgerRecord): Promise<boolean> { if (this.rows.has(r.key)) return false; this.rows.set(r.key, JSON.stringify(r)); return true; }
  async replace(r: LedgerRecord, expected: number): Promise<boolean> { const old = this.rows.get(r.key); if (old === undefined || (JSON.parse(old) as LedgerRecord).version !== expected) return false; this.rows.set(r.key, JSON.stringify(r)); return true; }
}

/** A folder on one computer's own disk, safe between processes. Every version is a new file, and creating a file that exists fails. Not for network drives. */
export class FileStore implements LedgerStore {
  constructor(private readonly dir: string, options: { create?: boolean } = {}) {
    const mark = join(dir, 'ledger.json');
    if (options.create) { mkdirSync(dir, { recursive: true, mode: 0o700 }); if (readdirSync(dir).length) throw new Error('LEDGER_FOLDER_NOT_EMPTY'); this.write(mark, '{"format":1}'); }
    if (!existsSync(mark)) throw new Error('LEDGER_NOT_FOUND'); // a mistyped path must not look like an empty ledger
    if ((JSON.parse(readFileSync(mark, 'utf8')) as { format?: unknown }).format !== 1) throw new Error('LEDGER_FORMAT_UNKNOWN');
  }
  private write(path: string, text: string): boolean {
    const tmp = join(this.dir, `.tmp-${randomUUID()}`), sync = (p: string, mode: string, body?: string): void => { const fd = openSync(p, mode, 0o600); try { if (body !== undefined) writeSync(fd, body); fsyncSync(fd); } finally { closeSync(fd); } };
    try { sync(tmp, 'wx', text); try { linkSync(tmp, path); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false; throw e; } if (process.platform !== 'win32') for (const d of new Set([join(path, '..'), this.dir])) sync(d, 'r'); return true; }
    finally { rmSync(tmp, { force: true }); }
  }
  private file = (key: string, version: number): string => join(this.dir, key, `${String(version).padStart(10, '0')}.json`);
  async get(key: string): Promise<unknown> {
    let names: string[]; try { names = readdirSync(join(this.dir, key)); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT' && existsSync(join(this.dir, 'ledger.json'))) return null; throw e; }
    const last = names.filter(n => /^\d{10}\.json$/.test(n)).sort().at(-1); if (!last) return null;
    const r = JSON.parse(readFileSync(join(this.dir, key, last), 'utf8')) as LedgerRecord; if (r.version !== Number(last.slice(0, 10))) throw new Error('LEDGER_RECORD_INVALID'); return r;
  }
  async insert(r: LedgerRecord): Promise<boolean> { if (r.version !== 1) throw new Error('first version must be 1'); mkdirSync(join(this.dir, r.key), { recursive: true, mode: 0o700 }); return this.write(this.file(r.key, 1), JSON.stringify(r)); }
  async replace(r: LedgerRecord, expected: number): Promise<boolean> { if (r.version !== expected + 1) throw new Error('version must grow by 1'); return existsSync(this.file(r.key, expected)) && this.write(this.file(r.key, r.version), JSON.stringify(r)); }
}

export const SQL_TABLE = 'CREATE TABLE IF NOT EXISTS idempotency_ledger (key TEXT PRIMARY KEY, version BIGINT NOT NULL, record TEXT NOT NULL)';
/** Matches a `pg` Pool. */
export interface PostgresLike { query(sql: string, params: unknown[]): Promise<{ rows: unknown[]; rowCount?: number | null }> }
export function postgresStore(db: PostgresLike): LedgerStore {
  return {
    async get(key) { const { rows } = await db.query('SELECT record FROM idempotency_ledger WHERE key = $1', [key]); return rows.length ? JSON.parse((rows[0] as { record: string }).record) : null; },
    async insert(r) { return (await db.query('INSERT INTO idempotency_ledger (key, version, record) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING RETURNING key', [r.key, r.version, JSON.stringify(r)])).rows.length === 1; },
    async replace(r, expected) { return (await db.query('UPDATE idempotency_ledger SET version = $1, record = $2 WHERE key = $3 AND version = $4 RETURNING key', [r.version, JSON.stringify(r), r.key, expected])).rows.length === 1; },
  };
}
/** Matches `node:sqlite` (Node 22.13 or later) and `better-sqlite3`. Set a busy timeout on the database. */
export interface SqliteLike { prepare(sql: string): { get(...params: (string | number)[]): unknown; run(...params: (string | number)[]): { changes: number | bigint } } }
export function sqliteStore(db: SqliteLike): LedgerStore {
  return {
    async get(key) { const row = db.prepare('SELECT record FROM idempotency_ledger WHERE key = ?').get(key) as { record: string } | undefined; return row ? JSON.parse(row.record) : null; },
    async insert(r) { return Number(db.prepare('INSERT INTO idempotency_ledger (key, version, record) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING').run(r.key, r.version, JSON.stringify(r)).changes) === 1; },
    async replace(r, expected) { return Number(db.prepare('UPDATE idempotency_ledger SET version = ?, record = ? WHERE key = ? AND version = ?').run(r.version, JSON.stringify(r), r.key, expected).changes) === 1; },
  };
}
/** Wrap your client: ioredis is `eval(script, keys.length, ...keys, ...args)`, node-redis is `eval(script, { keys, arguments: args })`. */
export interface RedisLike { get(key: string): Promise<string | null>; eval(script: string, keys: string[], args: string[]): Promise<unknown> }
export function redisStore(db: RedisLike, prefix = 'idempotency:'): LedgerStore { // records never expire here: a forgotten key is a repeated action
  return {
    async get(key) { const v = await db.get(prefix + key); if (v === null) return null; if (typeof v !== 'string') throw new Error('unexpected reply'); return JSON.parse(v.slice(v.indexOf('|') + 1)); },
    async insert(r) { return Number(await db.eval("if redis.call('SET', KEYS[1], ARGV[1], 'NX') then return 1 end return 0", [prefix + r.key], [`${r.version}|${JSON.stringify(r)}`])) === 1; },
    async replace(r, expected) { return Number(await db.eval("local v = redis.call('GET', KEYS[1]) if v and string.sub(v, 1, #ARGV[1]) == ARGV[1] then redis.call('SET', KEYS[1], ARGV[2]) return 1 end return 0", [prefix + r.key], [`${expected}|`, `${r.version}|${JSON.stringify(r)}`])) === 1; },
  };
}

#!/usr/bin/env node
// Works on a ledger folder (FileStore). The command line never runs the action itself.
// Exit codes: 0 go on, 3 REPLAY (already done, do not run), 2 HOLD_FOR_HUMAN_REVIEW, 1 CONFLICT_DENIED, wrong usage or any error.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { type AcquireOptions, FileStore, type Json, Ledger, type LedgerResult, type Lease, type ProfileInput, type WriteResult } from './ledger.js';

const HELP = `idempotency-ledger-check --proposal <file> --ledger <folder> [--profile <file>] [--json]
    say what would happen; changes nothing and is not permission to run
idempotency-ledger-check init    --ledger <new folder>
idempotency-ledger-check acquire --proposal <file> --ledger <folder> [--profile <file>] [--json]
    exit code 0 means: run the action once, now, before the lease ends
idempotency-ledger-check commit  --ledger <folder> --lease <file> --receipt <file> [--json]
idempotency-ledger-check fail    --ledger <folder> --lease <file> --as retryable|terminal|unknown [--json]
    retryable and terminal both promise that nothing happened; if unsure, use unknown
idempotency-ledger-check resolve --ledger <folder> --key <key> --as completed|retry|terminal --by <name> [--receipt <file>]
    for a person who has checked the service; asks in the terminal`;
class Usage extends Error {}
const readJson = (path: string, what: string): Json => { let t: string; try { t = readFileSync(path, 'utf8'); } catch { throw new Usage(`cannot read the ${what} file`); } try { return JSON.parse(t) as Json; } catch { throw new Usage(`the ${what} file is not valid JSON`); } };
const need = (v: string | undefined, name: string): string => { if (!v) throw new Usage(`--${name} is required; see --help`); return v; };
const EXIT = { EXECUTE: 0, REPLAY: 3, HOLD_FOR_HUMAN_REVIEW: 2, CONFLICT_DENIED: 1 } as const;

async function main(argv: string[]): Promise<number> {
  const s = { type: 'string' } as const, b = { type: 'boolean' } as const; let parsed;
  try { parsed = parseArgs({ args: argv, allowPositionals: true, options: { proposal: s, ledger: s, profile: s, lease: s, receipt: s, as: s, key: s, by: s, json: b, help: b } }); } catch { throw new Usage('unknown or incomplete option; see --help'); }
  const { values: v, positionals } = parsed, command = positionals[0] ?? 'check';
  if (v.help) { console.log(HELP); return 0; }
  if (positionals.length > 1 || !['check', 'init', 'acquire', 'commit', 'fail', 'resolve'].includes(command)) throw new Usage('unknown command; see --help');
  const path = need(v.ledger, 'ledger'), show = (o: object, line: string): void => console.log(v.json ? JSON.stringify(o, null, 2) : line);
  if (command === 'init') { try { new FileStore(path, { create: true }); } catch { throw new Usage('cannot create a ledger there; the folder must be new or empty'); } show({ status: 'CREATED' }, 'CREATED'); return 0; }
  let store: FileStore; try { store = new FileStore(path); } catch (e) {
    const code = e instanceof Error && /^LEDGER_[A-Z_]+$/.test(e.message) ? e.message : 'STORAGE_ERROR'; show({ status: 'HOLD_FOR_HUMAN_REVIEW', reasons: [code] }, `HOLD_FOR_HUMAN_REVIEW: ${code}`); return 2; }
  const ledger = new Ledger({ store });
  if (command === 'check' || command === 'acquire') {
    const request = readJson(need(v.proposal, 'proposal'), 'proposal'), options: AcquireOptions = v.profile ? { profile: readJson(v.profile, 'profile') as unknown as ProfileInput } : {};
    const r: LedgerResult = command === 'check' ? await ledger.peek(request, options) : await ledger.checkOrAcquire(request, options);
    show(command === 'check' ? { ...r, acquired: false } : { ...r, acquired: r.lease !== null }, `${r.status}: ${[...r.reasons, ...('would' in r ? [`would ${String(r.would)}`] : [])].join(', ')}`);
    return EXIT[r.status];
  }
  const done = (w: WriteResult): number => { show({ status: w.ok ? 'SAVED' : 'HOLD_FOR_HUMAN_REVIEW', reasons: w.reason ? [w.reason] : [], state: w.record?.state ?? null }, w.ok ? `SAVED: ${w.record!.state}` : `HOLD_FOR_HUMAN_REVIEW: ${w.reason}`); return w.ok ? 0 : 2; };
  if (command === 'commit' || command === 'fail') {
    const raw = readJson(need(v.lease, 'lease'), 'lease'), lease = (raw && typeof raw === 'object' && !Array.isArray(raw) && 'lease' in raw ? raw['lease'] : raw) as unknown as Lease; // the whole acquire output works too
    if (command === 'commit') return done(await ledger.commitResult(lease, readJson(need(v.receipt, 'receipt'), 'receipt')));
    const as = need(v.as, 'as').toUpperCase(); if (as !== 'RETRYABLE' && as !== 'TERMINAL' && as !== 'UNKNOWN') throw new Usage('--as must be retryable, terminal or unknown');
    return done(await ledger.releaseOrFail(lease, as));
  }
  const key = need(v.key, 'key'), by = need(v.by, 'by'), as = need(v.as, 'as'); if (!/^[0-9a-f]{64}$/.test(key)) throw new Usage('--key must be the 64-character key');
  if (as !== 'completed' && as !== 'retry' && as !== 'terminal') throw new Usage('--as must be completed, retry or terminal');
  const receipt = as === 'completed' ? readJson(need(v.receipt, 'receipt'), 'receipt') : null;
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Usage('resolve needs a person at a terminal');
  console.log(JSON.stringify(await store.get(key), null, 2));
  const io = createInterface({ input: process.stdin, output: process.stdout }), word = as.toUpperCase(), answer = (await io.question(`Checked in the service itself? Type ${word} to save: `)).trim(); io.close();
  if (answer !== word) { console.log('Nothing saved.'); return 1; }
  return done(await ledger.resolveByHand(key, as === 'completed' ? { as: 'COMPLETED', receipt } : { as: as === 'retry' ? 'RETRY' : 'TERMINAL' }, by));
}
const args = process.argv.slice(2);
main(args).then(c => { process.exitCode = c; }, e => {
  const usage = e instanceof Usage, message = usage ? e.message : 'stopped by an internal error';
  if (args.includes('--json')) console.log(JSON.stringify({ status: 'HOLD_FOR_HUMAN_REVIEW', reasons: [usage ? 'USAGE_ERROR' : 'INTERNAL_ERROR'], message }, null, 2)); else console.error(`error: ${message}`);
  process.exitCode = 1;
});

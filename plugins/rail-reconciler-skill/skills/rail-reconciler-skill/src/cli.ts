#!/usr/bin/env node
import { parseArgs } from "node:util";
import { ReconcileError } from "./money.js";
import { reconcile, verify, write } from "./reconcile.js";

const HELP = `Reconcile two payment records:
  rail-reconciler-skill --config <settings.json> --out <new folder> [--json]
Do a finished run again and compare:
  rail-reconciler-skill verify --config <settings.json> --out <folder> [--json]
Exit codes: 0 reconciled or verified, 2 open differences, 1 incomplete, blocked, failed or wrong use.`;
const str = { type: "string" } as const, yes = { type: "boolean" } as const;

async function main(argv: string[]): Promise<number> {
  const again = argv[0] === "verify", usage = (why: string): never => { throw new ReconcileError("USAGE", `${why}\n${HELP}`); };
  let v; try { v = parseArgs({ args: again ? argv.slice(1) : argv, strict: true, options: { config: str, out: str, json: yes, help: yes } }).values; } catch (e) { return usage((e as Error).message); }
  if (v.help) { process.stdout.write(`${HELP}\n`); return 0; }
  const config = v.config ?? usage("--config is needed."), out = v.out ?? usage("--out is needed."), say = (o: unknown, lines: string[]): void => { process.stdout.write(v.json ? `${JSON.stringify(o, null, 2)}\n` : `${lines.join("\n")}\n`); };
  if (again) { const r = await verify(config, out); say(r, [r.status, ...r.problems.map((p) => `${p.code}: ${p.subject}`)]); return r.status === "VERIFIED" ? 0 : 1; }
  const run = await reconcile(config), r = run.result; await write(run, out); const open = r.lines.filter((l) => l.state !== "MATCHED");
  // The screen gets the open lines. Everything is in result.json.
  say({ status: r.status, run_id: r.run_id, out, receipt: run.receipt !== null, matched_lines: r.lines.length - open.length, open_lines: open.length, first_open_lines: open.slice(0, 50), totals: r.totals, balances: r.balances, notes: r.notes },
    [`${r.status} ${r.run_id}`, `${r.lines.length - open.length} lines matched, ${open.length} open.`, ...open.slice(0, 50).map((l) => `${l.state} ${l.id} ${l.currency} ${l.variance ?? [...l.left, ...l.right].map((e) => `${e.id} ${e.amount}`).join()}${l.hints.length ? ` (${l.hints.join(" ")})` : ""}`), ...r.notes.map((n) => `Note: ${n}`), `Written to ${out}`]);
  return r.status === "RECONCILED" ? 0 : r.status === "VARIANCE" ? 2 : 1;
}
main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e: unknown) => {
  const code = e instanceof ReconcileError ? e.code : "INTERNAL_ERROR", message = e instanceof ReconcileError ? e.message : "The command failed. Check the paths you named.";
  if (process.argv.includes("--json")) process.stdout.write(`${JSON.stringify({ status: "RECONCILIATION_BLOCKED", error: { code, message } }, null, 2)}\n`); else process.stderr.write(`RECONCILIATION_BLOCKED ${code}: ${message}\n`);
  process.exitCode = 1;
});

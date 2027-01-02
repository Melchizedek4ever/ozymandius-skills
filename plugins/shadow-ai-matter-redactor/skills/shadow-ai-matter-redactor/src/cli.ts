#!/usr/bin/env node
import { createPrivateKey } from "node:crypto";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { type Channel, CHANNELS, generateApproverKeys, type Json, MatterRedactor, type Outbound, overrideRequestSchema, signOverride } from "./redactor.js";

const HELP = `Redact a prompt or document before it leaves:
  shadow-ai-matter-redactor --input <file> [--policy <file>] [--channel llm_api|outreach] [--mode tokenize|strip]
      [--run-id <id>] [--override <file>] [--request-out <new file>] [--audit <log file>] [--out <new file>] [--json]
  Without --policy it uses matter-policy.json next to the input.
Put real values back, on this computer only:
  shadow-ai-matter-redactor rehydrate --input <original> --expect <output_sha256> --reply <file> --out <new file> [--policy <file>]
For approvers, on their own computer:
  shadow-ai-matter-redactor keygen --key <new private key file>
  shadow-ai-matter-redactor sign --request <file> --key <file> --approver <id> --hours <n> --reason <text> --out <new file>
Exit codes: 0 CLEAR or TOKENIZED, 1 BLOCKED, error or wrong use, 2 rehydrated with tokens left over.`;
class Usage extends Error {}
const str = { type: "string" } as const, yes = { type: "boolean" } as const;

/** JSON.parse keeps the last of two equal keys and rounds long numbers. Both would hide something, so both are refused. */
function strictJson(text: string): Json {
  const value = JSON.parse(text) as Json, open: (Set<string> | null)[] = [], t = [...text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]:]/g)].map((m) => m[0]);
  t.forEach((x, i) => { if (x === "{") open.push(new Set()); else if (x === "[") open.push(null); else if (x === "}" || x === "]") open.pop(); else if (x !== ":" && t[i + 1] === ":") { const k = JSON.parse(x) as string, s = open.at(-1); if (s?.has(k)) throw new Usage("The JSON repeats a key."); s?.add(k); } });
  if (/[-\d.eE+]{17,}/.test(text.replace(/"(?:[^"\\]|\\.)*"/g, '""'))) throw new Usage("The JSON holds a number that would be rounded. Write it as text."); return value;
}
async function outbound(path: string): Promise<Outbound> {
  const bytes = new Uint8Array(await readFile(path)); if (!/\.(?:txt|md|csv|json)$/i.test(path)) return { payload: null, attachments: [{ name: basename(path), bytes }] };
  let text: string; try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return { payload: null, attachments: [{ name: "input.bin", bytes }] }; }
  if (text.includes("\0") || text.startsWith("%PDF")) return { payload: null, attachments: [{ name: "input.bin", bytes }] };
  return { payload: /\.json$/i.test(path) ? strictJson(text) : text };
}
const json = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, "utf8")) as unknown;

async function main(argv: string[]): Promise<number> {
  const command = ["rehydrate", "keygen", "sign"].find((c) => c === argv[0]);
  let v; try { v = parseArgs({ args: command ? argv.slice(1) : argv, strict: true, options: { input: str, policy: str, channel: str, mode: str, "run-id": str, override: str, "request-out": str, audit: str, out: str, reply: str, expect: str, key: str, request: str, approver: str, hours: str, reason: str, json: yes, help: yes } }).values; } catch { throw new Usage(HELP); }
  if (v.help) { process.stdout.write(`${HELP}\n`); return 0; }
  const need = (x: string | undefined, n: string): string => { if (x === undefined) throw new Usage(`--${n} is needed.\n${HELP}`); return x; }, print = (o: unknown): void => { process.stdout.write(`${JSON.stringify(o, null, 2)}\n`); };
  if (command === "keygen") { const k = generateApproverKeys(); await writeFile(need(v.key, "key"), k.privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600, flag: "wx" }); print({ public_key: k.public_key }); return 0; }
  if (command === "sign") { const q = overrideRequestSchema.parse(await json(need(v.request, "request"))); if (need(v.reason, "reason").trim().length < 3) throw new Usage("--reason needs at least 3 characters."); if (!(Number(v.hours) > 0 && Number(v.hours) <= q.max_hours)) throw new Usage(`--hours must be above 0 and at most ${q.max_hours}.`); const o = signOverride(q, { approver_id: need(v.approver, "approver"), privateKey: createPrivateKey(await readFile(need(v.key, "key"))), hours: Number(need(v.hours, "hours")), reason: need(v.reason, "reason") }); await writeFile(need(v.out, "out"), `${JSON.stringify(o, null, 2)}\n`, { flag: "wx" }); print({ signed: true, allows: o.claims.allows, expires_at: o.claims.expires_at }); return 0; }
  const input = need(v.input, "input"); let policy: unknown = null; try { policy = await json(v.policy ?? join(dirname(input), "matter-policy.json")); } catch (e) { if (v.policy || !(e instanceof Error && "code" in e && e.code === "ENOENT")) policy = {}; }
  if (v.channel !== undefined && !CHANNELS.includes(v.channel as Channel)) throw new Usage("--channel is llm_api or outreach."); if (v.mode !== undefined && v.mode !== "tokenize" && v.mode !== "strip") throw new Usage("--mode is tokenize or strip.");
  const red = new MatterRedactor({ policy, ...(v["run-id"] ? { run_id: v["run-id"] } : {}) });
  try {
    if (command === "rehydrate") {
      // No map is ever saved. The same input and policy give the same tokens, so the map is made again in memory.
      const expect = need(v.expect, "expect"), out = need(v.out, "out"), a = await red.redact(await outbound(input)); if (a.risk_level === "BLOCKED" || a.receipt.output_sha256 !== expect) throw new Usage("This input and policy do not lead to the payload you sent. Nothing was written.");
      const r = red.rehydrate(await readFile(need(v.reply, "reply"), "utf8")); await writeFile(out, r.text, { flag: "wx", mode: 0o600 }); print({ restored: r.restored, unknown_tokens: r.unknown_tokens.length, altered_tokens: r.altered_tokens, complete: r.complete }); return r.complete ? 0 : 2;
    }
    const r = await red.redact({ ...(await outbound(input)), channel: (v.channel ?? "llm_api") as Channel, ...(v.mode ? { mode: v.mode as "tokenize" | "strip" } : {}), ...(v.override ? { override: await json(v.override) } : {}) });
    if (v["request-out"] && r.override_request) await writeFile(v["request-out"], `${JSON.stringify(r.override_request, null, 2)}\n`, { flag: "wx" });
    if (v.audit) await appendFile(v.audit, `${JSON.stringify(r.receipt)}\n`, { mode: 0o600 });
    if (v.out && r.risk_level !== "BLOCKED") await writeFile(v.out, typeof r.sanitized_payload === "string" ? r.sanitized_payload : `${JSON.stringify(r.sanitized_payload, null, 2)}\n`, { flag: "wx" });
    if (v.json) print(r); else process.stdout.write(`${r.risk_level}\n${Object.entries(r.entity_counts).map(([k, n]) => `${k}: ${n}`).join("\n")}\n${r.reasons.map((x) => `Blocked by ${x.code} (${x.count})`).join("\n")}\n`);
    return r.risk_level === "BLOCKED" ? 1 : 0;
  } finally { red.close(); }
}
main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e: unknown) => {
  // Only our own messages are shown. Others could quote the input.
  const message = e instanceof Usage ? e.message : "The command failed. Check the files and paths you named."; if (process.argv.includes("--json")) process.stdout.write(`${JSON.stringify({ risk_level: "BLOCKED", sanitized_payload: null, error: message }, null, 2)}\n`); else process.stderr.write(`${message}\n`); process.exitCode = 1;
});

#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { CHANNELS, registryHash, type Result, verifyOutbound } from "./verifier.js";

const HELP = `Check a draft before it is sent:
  outbound-claim-verifier --draft <file> --registry <file> [--channel ${CHANNELS.join("|")}] [--pin <sha256>] [--receipt <new file>] [--json]
  A .json draft holds its own channel, subject and recipients. Any other file is read as the text, as cold_email if --channel is left out.
Print the hash of a registry, for --pin:
  outbound-claim-verifier pin --registry <file>
Exit codes: 0 APPROVED, 2 NEEDS_CITATION_REWRITE, 1 BLOCKED, error or wrong use.`;
class Usage extends Error {}
const str = { type: "string" } as const, yes = { type: "boolean" } as const;
/** JSON.parse keeps the last of two equal keys without a word. That could hide a claim, so it is refused. */
function strictJson(text: string): unknown {
  const value = JSON.parse(text) as unknown, open: (Set<string> | null)[] = [], t = [...text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]:]/g)].map((m) => m[0]);
  t.forEach((x, i) => { if (x === "{") open.push(new Set()); else if (x === "[") open.push(null); else if (x === "}" || x === "]") open.pop(); else if (x !== ":" && t[i + 1] === ":") { const k = JSON.parse(x) as string, s = open.at(-1); if (s?.has(k)) throw new Error("repeated key"); s?.add(k); } }); return value;
}
async function read(path: string): Promise<string> { return new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path)); }

async function main(argv: string[]): Promise<number> {
  const pinning = argv[0] === "pin"; let v; try { v = parseArgs({ args: pinning ? argv.slice(1) : argv, strict: true, options: { draft: str, registry: str, channel: str, pin: str, receipt: str, json: yes, help: yes } }).values; } catch { throw new Usage(HELP); }
  if (v.help) { process.stdout.write(`${HELP}\n`); return 0; }
  if (pinning) { if (!v.registry) throw new Usage("--registry is needed."); let h; try { h = registryHash(strictJson(await read(v.registry))); } catch { throw new Usage("The registry cannot be read or does not fit."); } process.stdout.write(`${h}\n`); return 0; }
  if (!v.draft) throw new Usage(`--draft is needed.\n${HELP}`); if (v.channel !== undefined && !(CHANNELS as readonly string[]).includes(v.channel)) throw new Usage(`--channel is one of ${CHANNELS.join(", ")}.`); if (v.pin !== undefined && !/^[0-9a-f]{64}$/.test(v.pin)) throw new Usage("--pin is a SHA-256.");
  let text: string; try { text = await read(v.draft); } catch { throw new Usage("The draft cannot be read as UTF-8 text."); } const isJson = /\.json$/i.test(v.draft); if (isJson && v.channel) throw new Usage("A .json draft names its own channel.");
  let draft: unknown; if (isJson) try { draft = strictJson(text); } catch { draft = null; } else draft = { schema: "outbound-claims/draft@1.0.0", channel: v.channel ?? "cold_email", body: text.replace(/^\uFEFF/, "") };
  // No file means no evidence. A file that does not parse is not the same as none.
  let registry: unknown = null; if (v.registry) { let raw: string | null = null; try { raw = await read(v.registry); } catch (e) { if (!(e instanceof Error && "code" in e && e.code === "ENOENT")) registry = {}; } if (raw !== null) try { registry = strictJson(raw); } catch { registry = {}; } }
  const r = await verifyOutbound(draft, { registry, ...(v.pin ? { pin: v.pin } : {}) }); if (v.receipt) await writeFile(v.receipt, `${JSON.stringify(r.receipt, null, 2)}\n`, { flag: "wx" });
  process.stdout.write(v.json ? `${JSON.stringify(r, null, 2)}\n` : plain(r)); return r.disposition === "APPROVED" ? 0 : r.disposition === "NEEDS_CITATION_REWRITE" ? 2 : 1;
}
const plain = (r: Result): string => [r.disposition, ...r.issues.map((i) => `BLOCKED BY ${i.code}${i.span ? ` at ${i.span.part} ${i.span.start}-${i.span.end}` : ""}${i.detail ? `: ${i.detail}` : ""}`), ...r.claims.filter((c) => c.status !== "GROUNDED").map((c) => `${c.status} ${c.reason} at ${c.span.part} ${c.span.start}-${c.span.end}: ${c.text === null ? "(not shown)" : JSON.stringify(c.text)}\n  ${c.suggested_rewrite ? `Use: ${c.suggested_rewrite} [${c.rewrite_evidence_id}]` : "No approved sentence. Take it out, or get evidence."}`), `${r.receipt.claims.grounded} grounded, ${r.receipt.claims.unverified} unverified, ${r.receipt.claims.forbidden} forbidden`, ""].join("\n");
main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e: unknown) => {
  const message = e instanceof Usage ? e.message : "The command failed. Check the files and paths you named."; if (process.argv.includes("--json")) process.stdout.write(`${JSON.stringify({ disposition: "BLOCKED", error: message }, null, 2)}\n`); else process.stderr.write(`${message}\n`); process.exitCode = 1;
});

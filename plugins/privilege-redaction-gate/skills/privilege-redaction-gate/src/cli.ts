#!/usr/bin/env node
// Exit codes: 0 PASS, 2 HOLD_FOR_HUMAN_REVIEW, 1 FAIL or wrong usage. Messages never repeat document text or file names.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ModeSchema, PrivilegeGate, RulesSchema, Vault, type NerHook, type OcrHook } from './redact.js';

const HELP = `privilege-redaction-gate --input <file|-> [--mode strict|balanced] [--json-receipt] [--out <file>]
    [--rules rules.json] [--vault map.vault] [--ner-cmd "<local command>"] [--ocr-text <file>] [--review-out <file>]
privilege-redaction-gate rehydrate --input <reply|-> --vault map.vault [--out <file>]

--json-receipt   print the receipt on stdout; the redacted text then goes only to --out
--vault          encrypted token map, needed to restore values later (set PRG_VAULT_PASSPHRASE, 12+ characters)
--ner-cmd        local program: text on stdin, JSON [{"text","type","confidence"}] on stdout
--ocr-text       text a person or local OCR tool read from every picture in the file
--review-out     words a person should check. Holds real names: never give this file to an AI`;
class Usage extends Error {}
const read = (p: string, what: string): Buffer => { try { return readFileSync(p === '-' ? 0 : p); } catch { throw new Usage(`cannot read the ${what} file`); } };
const save = (p: string, data: string | Buffer): void => { const t = `${p}.${randomBytes(4).toString('hex')}.tmp`; try { writeFileSync(t, data, { mode: 0o600, flag: 'wx' }); renameSync(t, p); } catch { rmSync(t, { force: true }); throw new Usage('cannot write an output file'); } };
const passphrase = (): string => { const p = process.env['PRG_VAULT_PASSPHRASE'] ?? ''; if (p.length < 12) throw new Usage('set PRG_VAULT_PASSPHRASE (12 or more characters) to use --vault'); return p; };
const openVault = (p: string): Vault => { const b = read(p, 'vault'); try { return Vault.open(b, passphrase()); } catch (e) { throw e instanceof Usage ? e : new Usage('cannot open the vault: wrong passphrase or damaged file'); } };

function nerCommand(cmd: string): NerHook {
  const [bin, ...args] = cmd.trim().split(/\s+/); if (!bin) throw new Usage('--ner-cmd is empty');
  return text => new Promise((ok, no) => {
    const env = { ...process.env }; delete env['PRG_VAULT_PASSPHRASE'];
    const p = spawn(bin, args, { stdio: ['pipe', 'pipe', 'ignore'], env }), out: Buffer[] = [], timer = setTimeout(() => p.kill('SIGKILL'), 120_000);
    p.on('error', e => { clearTimeout(timer); no(e); }); p.stdin.on('error', () => undefined); p.stdout.on('data', (d: Buffer) => out.push(d));
    p.on('close', code => { clearTimeout(timer); try { if (code !== 0) throw new Error('exit'); ok(JSON.parse(Buffer.concat(out).toString('utf8'))); } catch (e) { no(e as Error); } });
    p.stdin.end(text);
  });
}

async function main(): Promise<number> {
  const s = { type: 'string' } as const, b = { type: 'boolean' } as const;
  let parsed; try { parsed = parseArgs({ allowPositionals: true, options: { input: s, mode: s, out: s, rules: s, vault: s, 'ner-cmd': s, 'ocr-text': s, 'review-out': s, 'json-receipt': b, help: b } }); } catch { throw new Usage('unknown or incomplete option; see --help'); }
  const { values: v, positionals } = parsed, command = positionals[0];
  if (v.help) { console.log(HELP); return 0; }
  if (positionals.length > 1 || (command && command !== 'rehydrate')) throw new Usage('unknown command; see --help');
  if (!v.input) throw new Usage('--input is required; see --help');
  const real = (p: string): string => { try { return realpathSync(p); } catch { return resolve(p); } };
  const paths = [v.input, v.rules, v['ocr-text'], v.vault, v.out, v['review-out']].filter((p): p is string => !!p && p !== '-').map(real);
  if (new Set(paths).size !== paths.length) throw new Usage('two options point at the same file');
  for (const p of [v.out, v['review-out']]) if (p && existsSync(p)) throw new Usage('an output file already exists; choose a new name so an old result is never mistaken for this one');

  if (command === 'rehydrate') {
    if (!v.vault) throw new Usage('rehydrate needs --vault');
    const r = openVault(v.vault).rehydrate(read(v.input, 'input').toString('utf8'));
    if (v.out) save(v.out, r.text); else process.stdout.write(r.text);
    console.error(`restored ${r.restored}; unknown tokens ${r.unknown_tokens.length}; altered tokens ${r.altered_tokens}`);
    return r.unknown_tokens.length || r.altered_tokens ? 2 : 0;
  }
  const mode = ModeSchema.safeParse(v.mode ?? 'strict'); if (!mode.success) throw new Usage('--mode must be strict or balanced');
  let rules: unknown;
  if (v.rules) {
    let j: unknown; try { j = JSON.parse(read(v.rules, 'rules').toString('utf8')); } catch (e) { throw e instanceof Usage ? e : new Usage('the rules file is not valid JSON'); }
    const r = RulesSchema.safeParse(j); if (!r.success) throw new Usage('rules file: ' + r.error.issues.map(i => `${i.path.filter(k => typeof k === 'number' || k in RulesSchema.shape || ['name', 'aliases', 'kind', 'role', 'text', 'type'].includes(String(k))).join('.') || 'top level'} (${i.code})`).join('; ')); rules = r.data;
  }
  let ocr: OcrHook | undefined;
  if (v['ocr-text']) { let left: string | null = read(v['ocr-text'], 'OCR text').toString('utf8'); if (!left.trim()) throw new Usage('the OCR text file is empty; write "no text" in it if a person checked every picture'); ocr = async () => { const t = left ?? ''; left = null; return t; }; }
  if (v.vault) passphrase();
  const vault = v.vault && existsSync(v.vault) ? openVault(v.vault) : new Vault();
  const gate = new PrivilegeGate({ mode: mode.data, vault, ...(rules === undefined ? {} : { rules }), ...(ocr ? { ocr } : {}), ...(v['ner-cmd'] ? { ner: nerCommand(v['ner-cmd']) } : {}) });
  const r = await gate.process(read(v.input, 'input'));
  if (r.status === 'PASS' && v.vault) save(v.vault, vault.seal(passphrase())); // the map is saved before any text leaves
  if (v['review-out'] && r.review.length) save(v['review-out'], r.review.join('\n') + '\n');
  if (r.text !== null) { if (v.out) save(v.out, r.text); else if (!v['json-receipt']) process.stdout.write(r.text); }
  if (v['json-receipt']) console.log(JSON.stringify(r.receipt, null, 2));
  else console.error(`${r.status} score ${r.receipt.confidence_score}${r.receipt.reasons.length ? ': ' + r.receipt.reasons.map(x => `${x.code} x${x.count}`).join(', ') : ''}`);
  if (r.status === 'PASS' && !v.vault) console.error('note: no --vault, so the real values cannot be put back later');
  if (r.status === 'PASS' && v['json-receipt'] && !v.out) console.error('note: the redacted text was not saved; add --out');
  return r.status === 'PASS' ? 0 : r.status === 'FAIL' ? 1 : 2;
}
main().then(c => { process.exitCode = c; }, e => { console.error('error: ' + (e instanceof Usage ? e.message : 'stopped; nothing was passed on')); process.exitCode = 1; });

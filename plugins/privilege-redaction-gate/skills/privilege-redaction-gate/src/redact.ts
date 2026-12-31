// The gate. Text comes out only with status PASS; every other path returns text: null.
import { createHash } from 'node:crypto';
import { detect, normalize, type Extra } from './detectors.js';
import { FileProblem, prepare, type Prepared } from './metadata.js';
import { DETECTOR_VERSIONS, ENGINE_VERSION, ModeSchema, NerResultSchema, ReceiptSchema, RulesSchema, type EntityType, type Mode, type NerHook, type OcrHook, type Reason, type Receipt } from './schemas.js';
import { canonical, TOKEN, Vault } from './vault.js';

export * from './schemas.js';
export { Vault } from './vault.js';

export const THRESHOLD: Record<Mode, number> = { strict: 0.95, balanced: 0.8 };
/** How much each doubt takes off the score. Scores are a rule of thumb, not a measured error rate. */
const DOUBT = { strict: { name: 0.06, label: 0.1 }, balanced: { name: 0.005, label: 0.1 }, noNer: 0.02, ocr: 0.01, weak: 0.002 };
const FATAL = new Set<Reason>(['corrupt_file', 'unsupported_file', 'too_large', 'internal_error']);

export interface GateOptions { mode?: Mode; rules?: unknown; ner?: NerHook; ocr?: OcrHook; vault?: Vault }
/** `review` holds real words from the document for a person to check. Never show it to an AI. */
export interface GateResult { status: Receipt['status']; text: string | null; receipt: Receipt; review: string[] }

export class PrivilegeGate {
  readonly vault: Vault; readonly mode: Mode;
  #rules; #opts: GateOptions; #done = new Map<string, GateResult>(); #queue: Promise<unknown> = Promise.resolve();
  constructor(opts: GateOptions = {}) {
    this.mode = ModeSchema.parse(opts.mode ?? 'strict'); this.#rules = RulesSchema.parse(opts.rules ?? {}); this.#opts = opts; this.vault = opts.vault ?? new Vault();
  }

  /** The same bytes in the same session give the same result and use no new tokens. Calls run one at a time. */
  process(bytes: Uint8Array): Promise<GateResult> {
    const copy = Uint8Array.from(bytes), sha = createHash('sha256').update(copy).digest('hex');
    const job = this.#queue.then(async () => {
      let r = this.#done.get(sha);
      if (!r) { r = await this.#run(copy, sha); this.#done.set(sha, r); }
      return structuredClone(r);
    });
    this.#queue = job.catch(() => undefined); return job;
  }

  async #run(bytes: Uint8Array, sha: string): Promise<GateResult> {
    const reasons = new Map<Reason, number>(), add = (r: Reason, n = 1): void => { if (n) reasons.set(r, (reasons.get(r) ?? 0) + n); };
    let doc: Prepared | null = null, kind: Receipt['input_kind'] = 'unknown', ner: Receipt['detector_versions']['ner'] = this.#opts.ner ? 'not_reached' : 'not_configured';
    let score = 0, text: string | null = null, review: string[] = []; const counts: Partial<Record<EntityType, number>> = {}, unique: Partial<Record<EntityType, number>> = {}, removed: Receipt['metadata_removed'] = {};
    const vault = this.vault.clone();
    try {
      doc = await prepare(bytes, this.#opts.ocr); kind = doc.kind; Object.assign(removed, doc.removed); doc.holds.forEach(h => add(h));
      const clean = normalize(doc.text), extras: Extra[] = doc.people.filter(p => /\p{L}{3}/u.test(p)).map(p => ({ text: p, type: 'PERSON', confidence: 0.85 }));
      if (clean.removed) removed.invisible_characters = clean.removed;
      if (!/[\p{L}\p{N}]/u.test(clean.text)) add('no_text');
      if (clean.text.length > 1_500_000) throw new FileProblem('too_large', kind);
      // A "word" this long is encoded data, not prose. The patterns cannot judge it and would crawl on it.
      if (/\S{1000}/.test(clean.text)) { add('unreadable_text'); clean.text = ''; }
      add('existing_tokens', clean.text.match(TOKEN)?.length ?? 0); // restoring could not tell these from ours
      if (this.#opts.ner) try {
        const found = NerResultSchema.parse(await this.#opts.ner(clean.text));
        if (found.some(f => !clean.text.includes(f.text))) throw new Error('not in text');
        extras.push(...found); ner = 'ran';
      } catch { ner = 'failed'; add('ner_failed'); }

      const d = detect(clean.text, this.#rules, this.mode, extras, vault.known()), seen = new Set<string>(); let out = '', at = 0;
      for (const s of d.spans) {
        const value = clean.text.slice(s.start, s.end), owner = s.owner ?? canonical(s.type, value);
        out += clean.text.slice(at, s.start) + vault.token(s.type, value, owner); at = s.end;
        counts[s.type] = (counts[s.type] ?? 0) + 1; if (!seen.has(owner)) { seen.add(owner); unique[s.type] = (unique[s.type] ?? 0) + 1; }
      }
      out += clean.text.slice(at); review = [...d.candidates, ...d.emptyLabels];

      // Second look at the finished text, then prove it restores to exactly what went in.
      const again = detect(out.replace(TOKEN, t => ' '.repeat(t.length)), this.#rules, this.mode, extras).spans.filter(s => s.conf >= 0.9 && !['ADDRESS', 'PARTY', 'ORG', 'PERSON', 'CLIENT', 'COUNSEL'].includes(s.type));
      add('residual_match', again.length);
      if (!reasons.has('existing_tokens') && vault.rehydrate(out).text !== clean.text) add('internal_error');

      const w = DOUBT[this.mode], weak = d.spans.filter(s => s.conf < 0.8).length;
      score = (1 - w.name) ** d.candidates.length * (1 - w.label) ** d.emptyLabels.length * (1 - DOUBT.weak) ** Math.min(weak, 10) * (ner === 'ran' ? 1 : 1 - DOUBT.noNer) * (doc.ocrUsed ? 1 - DOUBT.ocr : 1);
      if (reasons.size) score = Math.min(score, 0.5);
      if (score < THRESHOLD[this.mode]) { add('possible_unlisted_name', d.candidates.length); add('label_without_value', d.emptyLabels.length); if (!reasons.size) add('low_confidence'); }
      text = out;
    } catch (e) { if (e instanceof FileProblem) { add(e.reason); if (e.kind !== 'unknown') kind = e.kind; } else add('internal_error'); score = 0; }

    const failed = [...reasons.keys()].some(r => FATAL.has(r)), status = failed ? 'FAIL' : reasons.size ? 'HOLD_FOR_HUMAN_REVIEW' : 'PASS';
    const receipt = ReceiptSchema.parse({
      schema_version: '1.0', doc_sha256: sha, status, mode: this.mode, input_kind: kind, confidence_score: failed ? 0 : Math.floor(score * 1000) / 1000,
      confidence_threshold: THRESHOLD[this.mode], block_on_uncertainty: status !== 'PASS', reasons: [...reasons].map(([code, count]) => ({ code, count })),
      metadata_stripped: !failed && !!doc?.stripped, metadata_removed: removed, entity_counts_by_type: counts, unique_entities_by_type: unique,
      detector_versions: { engine: ENGINE_VERSION, ...DETECTOR_VERSIONS, ner, ocr: this.#opts.ocr ? 'configured' : 'not_configured' }, rules_loaded: this.#opts.rules !== undefined,
    });
    if (status === 'PASS') this.vault.replaceWith(vault); // a held document leaves no trace in the vault
    return { status, text: status === 'PASS' ? text : null, receipt, review };
  }
}

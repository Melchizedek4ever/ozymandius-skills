// Reads a file into plain text built only from its visible content. Metadata is counted, never carried over.
// Anything that cannot be read in full is reported, so the gate can hold the document instead of passing part of it.
import { inflateRawSync } from 'node:zlib';
import type { OcrHook, Reason, Receipt } from './schemas.js';

type Kind = Receipt['input_kind'];
type Removed = Receipt['metadata_removed'];
export interface Prepared { kind: Kind; text: string; stripped: boolean; removed: Removed; holds: Reason[]; people: string[]; ocrUsed: boolean }
export class FileProblem extends Error { constructor(readonly reason: Reason, readonly kind: Kind = 'unknown') { super(reason); } }
const LIMIT = 200 * 1024 * 1024;
const starts = (b: Uint8Array, ...sig: number[]): boolean => sig.every((v, i) => b[i] === v);

/* ---- Images: rebuild the file from picture data only, dropping EXIF, GPS, XMP, IPTC, comments and trailing bytes ---- */
export function stripImage(b: Uint8Array): { bytes: Uint8Array; removed: number } {
  const out: Uint8Array[] = [], bad = (): never => { throw new FileProblem('corrupt_file', starts(b, 0x89) ? 'png' : 'jpeg'); };
  let removed = 0, i = 0;
  if (starts(b, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength); out.push(b.subarray(0, 8)); i = 8;
    for (;;) {
      if (i + 12 > b.length) return bad();
      const n = v.getUint32(i), type = Buffer.from(b.subarray(i + 4, i + 8)).toString('latin1');
      if (i + 12 + n > b.length) return bad();
      if (['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'sRGB', 'cHRM', 'sBIT', 'bKGD'].includes(type)) out.push(b.subarray(i, i + 12 + n)); else removed++;
      i += 12 + n; if (type === 'IEND') { if (i < b.length) removed++; return { bytes: Buffer.concat(out), removed }; }
    }
  }
  out.push(b.subarray(0, 2)); i = 2;
  for (;;) {
    if (b[i] !== 0xff || i + 4 > b.length) return bad();
    const m = b[i + 1]!, n = 2 + b[i + 2]! * 256 + b[i + 3]!;
    if (i + n > b.length || n < 4) return bad();
    if ((m >= 0xe1 && m <= 0xef && m !== 0xee) || m === 0xfe) removed++; else out.push(b.subarray(i, i + n));
    i += n;
    if (m === 0xda) { // picture data runs to the next real marker; progressive files have several scans
      const from = i; while (i + 1 < b.length && !(b[i] === 0xff && b[i + 1] !== 0 && !(b[i + 1]! >= 0xd0 && b[i + 1]! <= 0xd7))) i++;
      if (i + 1 >= b.length) return bad();
      out.push(b.subarray(from, i));
      if (b[i + 1] === 0xd9) { out.push(b.subarray(i, i + 2)); if (i + 2 < b.length) removed++; return { bytes: Buffer.concat(out), removed }; }
    }
  }
}

/* ---- Word ---- */
const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = (b: Uint8Array): number => { let c = ~0; for (const x of b) c = CRC[(c ^ x) & 255]! ^ (c >>> 8); return ~c >>> 0; };
export function unzip(bytes: Uint8Array): Map<string, Buffer> {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), bad = (r: Reason = 'corrupt_file'): never => { throw new FileProblem(r, 'docx'); };
  const end = b.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1')), files = new Map<string, Buffer>();
  if (end < 0 || end + 22 > b.length) return bad();
  let at = b.readUInt32LE(end + 16), total = 0; const n = b.readUInt16LE(end + 10); if (n > 5000) return bad('too_large');
  for (let i = 0; i < n; i++) {
    if (at + 46 > b.length || b.readUInt32LE(at) !== 0x02014b50) return bad();
    const flags = b.readUInt16LE(at + 8), method = b.readUInt16LE(at + 10), crc = b.readUInt32LE(at + 16), size = b.readUInt32LE(at + 20), full = b.readUInt32LE(at + 24);
    const nl = b.readUInt16LE(at + 28), local = b.readUInt32LE(at + 42), name = b.toString('utf8', at + 46, at + 46 + nl);
    if (flags & 1) return bad('password_protected');
    if ((total += full) > LIMIT) return bad('too_large');
    if (local + 30 > b.length || b.readUInt32LE(local) !== 0x04034b50 || files.has(name)) return bad();
    const from = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28), raw = b.subarray(from, from + size);
    let data: Buffer;
    try { data = method === 0 ? raw : method === 8 ? inflateRawSync(raw, { maxOutputLength: full + 1 }) : bad(); } catch { return bad(); }
    if (data.length !== full || crc32(data) !== crc) return bad();
    files.set(name, data); at += 46 + nl + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  return files;
}
const entities = (s: string): string => s.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g, (_, h?: string, d?: string, n?: string) =>
  n ? ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[n]! : String.fromCodePoint(h ? parseInt(h, 16) : +d!));

/** Visible text of one Word part. Deleted text, hidden runs, field codes and duplicate fallbacks are left out. */
function wordText(xml: string, removed: Removed): string {
  if (/<!DOCTYPE/i.test(xml)) throw new FileProblem('corrupt_file', 'docx');
  const DROP: Record<string, keyof Removed | null> = { 'w:del': 'tracked_deletions', 'w:moveFrom': 'tracked_deletions', 'w:instrText': 'field_codes', 'mc:Fallback': null };
  const stack: string[] = []; let out = '', run = '', hidden = false, drop = 0, last = 0;
  const bump = (k: keyof Removed): void => { removed[k] = (removed[k] ?? 0) + 1; };
  const emit = (s: string): void => { if (!drop) run += s; };
  const flush = (): void => { if (hidden && run.trim()) bump('hidden_text'); else out += run; run = ''; };
  for (const m of xml.matchAll(/<(\/?)([\w:.-]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|<\?[^>]*\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>/g)) {
    const top = stack.at(-1), between = xml.slice(last, m.index); last = m.index + m[0].length;
    if (between.includes('<')) throw new FileProblem('corrupt_file', 'docx');
    if (top === 'w:t' || top === 'm:t') emit(entities(between));
    if (m[5] !== undefined) { if (top === 'w:t') emit(m[5]); continue; }
    const tag = m[2]; if (!tag) continue;
    if (m[1]) {
      if (stack.pop() !== tag) throw new FileProblem('corrupt_file', 'docx');
      if (tag in DROP) drop--;
      if (tag === 'w:r') { flush(); hidden = false; }
      if (tag === 'w:p') { flush(); if (!drop) out += '\n'; } else if (tag === 'w:tc' && !drop) out = out.replace(/\n$/, '') + '\t'; else if (tag === 'w:tr' && !drop) out = out.replace(/\t$/, '') + '\n';
      continue;
    }
    if (tag === 'w:vanish' && !/w:val="(?:0|false|off)"/.test(m[3]!) && stack.at(-2) === 'w:r') hidden = true;
    if (tag === 'w:r') { flush(); hidden = false; }
    if (tag === 'w:tab' && top === 'w:r') emit('\t'); else if (tag === 'w:br' || tag === 'w:cr') emit('\n'); else if (tag === 'w:noBreakHyphen') emit('-');
    if (m[4]) continue;
    stack.push(tag); if (tag in DROP) { const k = DROP[tag]; if (k) bump(k); drop++; }
  }
  if (stack.length || xml.slice(last).trim()) throw new FileProblem('corrupt_file', 'docx');
  flush(); return out;
}

async function readDocx(bytes: Uint8Array, ocr?: OcrHook): Promise<Prepared> {
  const files = unzip(bytes), names = [...files.keys()], removed: Removed = {}, holds: Reason[] = [], people = new Set<string>();
  if (!files.has('word/document.xml') || !files.has('[Content_Types].xml')) throw new FileProblem('unsupported_file');
  const xml = (n: string): string => { try { return new TextDecoder('utf-8', { fatal: true }).decode(files.get(n)!); } catch { throw new FileProblem('corrupt_file', 'docx'); } };
  const parts = ['word/document.xml', ...names.filter(n => /^word\/(?:header|footer)\d*\.xml$/.test(n)).sort(), ...['word/footnotes.xml', 'word/endnotes.xml'].filter(n => files.has(n))];
  const text = parts.map(n => wordText(xml(n), removed)).map(t => t.trim()).filter(Boolean);
  const tally = (k: keyof Removed, n: number): void => { if (n) removed[k] = (removed[k] ?? 0) + n; };
  // Names in the properties and comment authors often appear in the body too, so they are handed to the detectors.
  let stripped = true;
  try {
    for (const n of names.filter(n => n.startsWith('docProps/') || /^word\/(?:comments|people)\w*\.xml$/.test(n))) {
      if (!n.endsWith('.xml')) continue; const x = xml(n);
      if (n.startsWith('docProps/')) tally('properties', x.match(/<[\w:]+(?:\s[^>]*)?>[^<\s][^<]*</g)?.length ?? 0); else tally('comments', x.match(/<w:comment[\s>]/g)?.length ?? 0);
      for (const m of x.matchAll(/<(?:dc:creator|cp:lastModifiedBy|Manager|Company)>([^<]+)<|w:author="([^"]+)"/g)) people.add(entities(m[1] ?? m[2]!).trim());
    }
    for (const n of parts) for (const m of xml(n).matchAll(/w:author="([^"]+)"/g)) people.add(entities(m[1]!).trim());
  } catch { stripped = false; holds.push('metadata_strip_failed'); }
  tally('custom_xml', names.filter(n => /^customXml\/item\d*\.xml$/.test(n)).length);
  if (names.some(n => /^word\/(?:embeddings|diagrams|charts|afchunk|activeX)/i.test(n) && !n.includes('/_rels/')) || names.some(n => /vbaProject/.test(n))) holds.push('unread_content');
  const media = names.filter(n => /^word\/media\//.test(n)); let ocrUsed = false;
  for (const n of media) {
    let img: Uint8Array = files.get(n)!; try { if (starts(img, 0xff, 0xd8) || starts(img, 0x89, 0x50)) { const s = stripImage(img); img = s.bytes; tally('exif', s.removed); } } catch { holds.push('image_without_ocr'); continue; }
    const t = await readImage({ kind: 'docx_image', bytes: img }, ocr, holds); if (t) { text.push(t); } ocrUsed ||= t !== null;
  }
  return { kind: 'docx', text: text.join('\n\n'), stripped, removed, holds, people: [...people], ocrUsed };
}

async function readImage(req: Parameters<OcrHook>[0], ocr: OcrHook | undefined, holds: Reason[]): Promise<string | null> {
  if (!ocr) { holds.push('image_without_ocr'); return null; }
  try { const t = await ocr(req); if (typeof t === 'string') return t.trim(); holds.push('image_without_ocr'); } catch { holds.push('ocr_failed'); }
  return null;
}

/* ---- PDF ---- */
type Matrix = [number, number, number, number, number, number];
const mul = (m: Matrix, n: Matrix): Matrix => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
async function readPdf(bytes: Uint8Array, ocr?: OcrHook): Promise<Prepared> {
  // PDF readers quietly repair cut-off files. A repaired file may be missing pages, so refuse it first.
  const tail = Buffer.from(bytes.subarray(-2048)).toString('latin1');
  if (!/startxref\s+\d+\s+%%EOF/.test(tail)) throw new FileProblem('corrupt_file', 'pdf');
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const removed: Removed = {}, holds: Reason[] = [], people: string[] = [], out: string[] = []; let ocrUsed = false, stripped = true;
  let pdf: Awaited<ReturnType<typeof getDocument>['promise']>;
  try { pdf = await getDocument({ data: new Uint8Array(bytes), stopAtErrors: true, verbosity: 0, useSystemFonts: false, isEvalSupported: false }).promise; }
  catch (e) { throw new FileProblem((e as Error).name === 'PasswordException' ? 'password_protected' : 'corrupt_file', 'pdf'); }
  try {
    const meta = await pdf.getMetadata(), info = (meta.info ?? {}) as Record<string, unknown>;
    const filled = ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate'].filter(k => info[k]).length + Object.keys((info['Custom'] as object | undefined) ?? {}).length + (meta.metadata ? 1 : 0);
    if (filled) removed.properties = filled; if (typeof info['Author'] === 'string') people.push(info['Author'].trim());
    const files = await pdf.getAttachments(); const n = files ? Object.keys(files).length : 0; if (n) removed.attachments = n;
  } catch { stripped = false; holds.push('metadata_strip_failed'); }
  try {
    if ((pdf as unknown as { isPureXfa?: boolean }).isPureXfa) holds.push('unread_content');
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p), content = await page.getTextContent(), view = page.getViewport({ scale: 1 });
      const lines = content.items.map(i => 'str' in i ? i.str + (i.hasEOL ? '\n' : '') : '').join(''), extra: string[] = [];
      for (const a of await page.getAnnotations() as Record<string, any>[]) {
        const said: string = a['contentsObj']?.str ?? '';
        if (a['subtype'] === 'Widget') { const v = a['fieldValue']; if (v && a['fieldType'] !== 'Btn') extra.push(`${a['alternativeText'] || a['fieldName'] || 'Field'}: ${Array.isArray(v) ? v.join(', ') : v}`); }
        else if (a['subtype'] === 'FreeText') extra.push(said); else if (a['subtype'] === 'Stamp') holds.push('unread_content'); else if (a['subtype'] !== 'Link' && a['subtype'] !== 'Popup' && said) removed.comments = (removed.comments ?? 0) + 1;
      }
      const ops = await page.getOperatorList(); let m: Matrix = [1, 0, 0, 1, 0, 0], images = 0, largest = 0, drawn = 0; const saved: Matrix[] = [];
      ops.fnArray.forEach((fn, i) => {
        const args = ops.argsArray[i] as unknown[];
        if (fn === OPS.save) saved.push(m); else if (fn === OPS.restore) m = saved.pop() ?? m; else if (fn === OPS.transform) m = mul(m, args as unknown as Matrix);
        else if (fn === OPS.paintFormXObjectBegin) { saved.push(m); if (args[0]) m = mul(m, args[0] as Matrix); } else if (fn === OPS.paintFormXObjectEnd) m = saved.pop() ?? m;
        else if (fn === OPS.constructPath) drawn++;
        else if ([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectGroup, OPS.paintImageMaskXObjectRepeat, OPS.paintInlineImageXObjectGroup].includes(fn)) { images++; largest = Math.max(largest, Math.abs(m[0] * m[3] - m[1] * m[2]) / (view.width * view.height)); }
      });
      // One page-size picture under real text is a scan that already has its OCR layer. Any other picture still needs reading.
      const letters = (lines.match(/[\p{L}\p{N}]/gu) ?? []).length, layered = images === 1 && largest > 0.5 && letters >= 40;
      if (images && !layered) { const t = await readImage({ kind: 'pdf_page', page: p, bytes }, ocr, holds); if (t) extra.push(t); ocrUsed ||= t !== null; if (!letters && t === null) holds.push('page_without_text'); }
      else if (!letters && !extra.length && drawn) holds.push('page_without_text');
      if (/[\uFFFD\uE000-\uF8FF]/.test(lines) || (letters > 0 && letters < lines.replace(/\s/g, '').length * 0.5)) holds.push('unreadable_text');
      out.push([lines, ...extra].join('\n').trim());
    }
  } catch { throw new FileProblem('corrupt_file', 'pdf'); } finally { await pdf.loadingTask.destroy(); }
  return { kind: 'pdf', text: out.join('\n\n').trim(), stripped, removed, holds, people, ocrUsed };
}

/* ---- Entry point: the content decides the type, not the file name ---- */
export async function prepare(bytes: Uint8Array, ocr?: OcrHook): Promise<Prepared> {
  if (bytes.length > 50 * 1024 * 1024) throw new FileProblem('too_large');
  if (Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-')) return readPdf(bytes, ocr);
  if (starts(bytes, 0x50, 0x4b)) return readDocx(bytes, ocr);
  const jpeg = starts(bytes, 0xff, 0xd8, 0xff), png = starts(bytes, 0x89, 0x50, 0x4e, 0x47);
  if (jpeg || png) {
    const holds: Reason[] = [], s = stripImage(bytes), text = await readImage({ kind: 'image', bytes: s.bytes }, ocr, holds);
    return { kind: jpeg ? 'jpeg' : 'png', text: text ?? '', stripped: true, removed: s.removed ? { exif: s.removed } : {}, holds, people: [], ocrUsed: text !== null };
  }
  const utf16 = starts(bytes, 0xff, 0xfe) ? 'utf-16le' : starts(bytes, 0xfe, 0xff) ? 'utf-16be' : 'utf-8';
  let text: string; try { text = new TextDecoder(utf16, { fatal: true }).decode(bytes); } catch { throw new FileProblem('unsupported_file'); }
  if (/[\u0000-\u0008\u000E-\u001F]/.test(text) || /^\s*(?:\{\\rtf|<(?:!doctype|html|\?xml))/i.test(text)) throw new FileProblem('unsupported_file');
  return { kind: 'text', text, stripped: true, removed: {}, holds: [], people: [], ocrUsed: false };
}

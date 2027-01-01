import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { PrivilegeGate, ReceiptSchema, RulesSchema, Vault, type GateOptions, type GateResult } from '../src/redact.js';

/* All people, numbers and addresses here are made up. */
const ROOT = fileURLToPath(new URL('../../', import.meta.url)), CLI = join(ROOT, 'dist/src/cli.js');
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const gate = (bytes: string | Uint8Array, o: GateOptions = {}): Promise<GateResult> => new PrivilegeGate({ mode: 'balanced', ...o }).process(typeof bytes === 'string' ? enc(bytes) : bytes);
const codes = (r: GateResult): string[] => r.receipt.reasons.map(x => x.code);
const held = (r: GateResult, code: string, status = 'HOLD_FOR_HUMAN_REVIEW'): void => {
  assert.equal(r.status, status, JSON.stringify(r.receipt.reasons)); assert.ok(codes(r).includes(code), codes(r).join()); assert.equal(r.text, null); assert.equal(r.receipt.block_on_uncertainty, true);
};

/* ---- File builders ---- */
function zip(files: Record<string, string | Uint8Array>): Buffer {
  const crc = (b: Uint8Array): number => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
  const locals: Buffer[] = [], central: Buffer[] = []; let at = 0;
  for (const [name, body] of Object.entries(files)) {
    const d = Buffer.from(body as string), n = Buffer.from(name), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50); h.writeUInt32LE(crc(d), 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50); c.writeUInt32LE(crc(d), 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    locals.push(h, n, d); central.push(c, n); at += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22), n = Object.keys(files).length; e.writeUInt32LE(0x06054b50); e.writeUInt16LE(n, 8); e.writeUInt16LE(n, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, cd, e]);
}
const p = (s: string): string => `<w:p><w:r><w:t xml:space="preserve">${s}</w:t></w:r></w:p>`;
const docx = (body: string, more: Record<string, string | Uint8Array> = {}): Buffer => zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': `<?xml version="1.0"?><w:document><w:body>${body}</w:body></w:document>`, ...more });
function pdf(content: string, o: { info?: string; image?: boolean; annots?: string; objects?: string[] } = {}): Buffer {
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>${o.image ? '/XObject<</I 7 0 R>>' : ''}>>${o.annots ? `/Annots[${o.annots}]` : ''}>>`,
    `<</Length ${content.length}>>stream\n${content}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>', `<<${o.info ?? ''}>>`,
    '<</Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8/Length 1>>stream\n0\nendstream', ...(o.objects ?? [])];
  let s = '%PDF-1.7\n'; const at = objs.map((b, i) => { const n = s.length; s += `${i + 1} 0 obj\n${b}\nendobj\n`; return n; }), x = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<</Size ${objs.length + 1}/Root 1 0 R/Info 6 0 R>>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(s, 'latin1');
}
const line = (s: string, y = 700): string => `BT /F 11 Tf 50 ${y} Td (${s.replace(/[()\\]/g, '\\$&')}) Tj ET\n`;
const seg = (m: number, d: Buffer): Buffer => Buffer.concat([Buffer.from([0xff, m, (d.length + 2) >> 8, (d.length + 2) & 255]), d]);
const jpeg = (exif: string): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe1, Buffer.from('Exif\0\0' + exif)), seg(0xdb, Buffer.alloc(65)), seg(0xda, Buffer.alloc(10)), Buffer.from([1, 2, 3, 0xff, 0, 4, 0xff, 0xd9])]);

/* ---- False negatives: [type, the value that must go, the sentence] ---- */
const CASES: [string, string, string][] = [
  ['SSN', '512-44-7789', 'His ssn is 512-44-7789.'], ['SSN', '512447789', 'SSN: 512447789'], ['SSN', '512 44 7789', 'the number 512 44 7789 is on it'],
  ['SSN', '512\u201344\u20137789', 'SSN 512\u201344\u20137789'], ['SSN', '7789', 'SSN on file: XXX-XX-7789'], ['SSN', '512-44-\n7789', 'the number is 512-44-\n7789 on the form'],
  ['EIN', '74-3019922', 'EIN 74-3019922'], ['EIN', '743019922', 'Employer Identification Number: 743019922'],
  ['PASSPORT', 'X4471902', 'Passport No. X4471902'], ['PASSPORT', '548812093', 'US passport number: 548812093'], ['PASSPORT', 'C03004786', 'he showed C03004786 at the desk'],
  ['DRIVER_LICENSE', 'D1234567', "driver's license D1234567"], ['DRIVER_LICENSE', '28841907', 'DL# 28841907'],
  ['BAR_NUMBER', '24099817', 'State Bar No. 24099817'], ['BAR_NUMBER', '288119', 'SBN 288119'], ['BAR_NUMBER', '4471882', 'attorney registration number 4471882'],
  ['PHONE', '(512) 555-0148', 'call (512) 555-0148 today'], ['PHONE', '512.555.0148', 'cell 512.555.0148'], ['PHONE', '+44 20 7946 0958', 'ring +44 20 7946 0958 today'], ['PHONE', '5125550148', 'phone: 5125550148'],
  ['EMAIL', 'j.ortega+legal@example.co.uk', 'write to j.ortega+legal@example.co.uk now'], ['EMAIL', 'jo (at) example (dot) com', 'write to jo (at) example (dot) com now'],
  ['BANK_ACCOUNT', '004417720915', 'account number 004417720915'], ['ROUTING', '111000025', 'routing no. 111000025'], ['SWIFT', 'DEUTDEFF500', 'SWIFT code: DEUTDEFF500'],
  ['IBAN', 'GB82 WEST 1234 5698 7654 32', 'pay GB82 WEST 1234 5698 7654 32 today'], ['IBAN', 'DE89370400440532013000', 'to DE89370400440532013000.'], ['CARD', '4111 1111 1111 1111', 'card 4111 1111 1111 1111 was used'],
  ['CRYPTO', '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', 'sent to 1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa'], ['CRYPTO', '0x52908400098527886E0F7030069857D2E4169EE7', 'to 0x52908400098527886E0F7030069857D2E4169EE7 last week'],
  ['CRYPTO', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', 'to bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq.'],
  ['MATTER', '1:26-cv-00417-ABC', 'see 1:26-cv-00417-ABC for details'], ['MATTER', 'D-1-GN-26-004417', 'Cause No. D-1-GN-26-004417'], ['MATTER', 'HL-2026-118', 'Matter ID: HL-2026-118'], ['MATTER', '2026-CV-01182', 'filed as 2026-CV-01182 there'],
  ['ADDRESS', '1184 Alder Creek Road, Apt 6, Austin, TX 78745', 'lives at 1184 Alder Creek Road, Apt 6, Austin, TX 78745 with a cat'], ['ADDRESS', '22 W. 8th St.', 'near 22 W. 8th St. in town'], ['ADDRESS', 'PO Box 4471', 'mail to PO Box 4471 only'],
  ['DOB', '04/17/1986', 'DOB: 04/17/1986'], ['DOB', 'April 17, 1986', 'born on April 17, 1986 in town'], ['ID_NUMBER', 'ZX-99817', 'policy number ZX-99817'],
  ['CLIENT', 'Marisol Quintanar', 'Client: Marisol Quintanar'], ['COUNSEL', 'Devon Achebe', 'Devon Achebe, Esq. wrote back'], ['PERSON', 'Quintanar', 'we met Ms. Quintanar twice'], ['PERSON', 'Robert Vance', 'then Robert Vance left'],
  ['PARTY', 'Bluewater Tile LLC', 'the case of Bluewater Tile LLC v. Oduya, which is new'], ['PARTY', 'Oduya', 'the case of Bluewater Tile LLC v. Oduya, which is new'], ['ORG', 'Kestrel Logistics Inc.', 'worked for Kestrel Logistics Inc. then'], ['COUNSEL', 'Hale & Brandt LLP', 'sent by Hale & Brandt LLP today'],
  ['SSN', '512-44-7789', 'full width \uFF15\uFF11\uFF12-\uFF14\uFF14-\uFF17\uFF17\uFF18\uFF19 here'], ['SSN', '512-44-7789', 'split 512-\u200B44-\u200B7789 here'],
  ['ID_NUMBER', '1EG4-TE5-MK73', 'her card shows 1EG4-TE5-MK73 on it'], ['ID_NUMBER', '192.168.4.22', 'from 192.168.4.22 at noon'], ['ID_NUMBER', '@johnny_smith80', 'posted as @johnny_smith80 there'],
  ['NUMBER', '99188277364', 'ref 99188277364 on the slip'],
];
test('false negatives: every listed identifier is caught with the right type', async () => {
  const missed: string[] = [];
  for (const [type, value, text] of CASES) {
    const r = await gate(text), n = r.receipt.entity_counts_by_type[type as 'SSN'];
    if (r.status !== 'PASS' || !n || r.text!.includes(value) || !new RegExp(`\\[${type}_01\\]`).test(r.text!)) missed.push(`${type} ${value} -> ${r.status} ${codes(r).join()} ${r.text}`);
  }
  assert.deepEqual(missed, []);
});

test('ordinary legal text is not redacted or held', async () => {
  for (const s of ['The deadline is two years under Section 16.003 of the Texas Civil Practice and Remedies Code.', 'She paid $1,250,000.00 on March 3, 2026 and 10% on 2026-04-01.', 'The Tenant shall pay the Landlord within 30 days of the Effective Date.', 'The lease ran 2019-2024 for 1,200 square feet.', 'See 28 U.S.C. 1332 and Fed. R. Civ. P. 26(b)(3).'])
    { const r = await gate(s); assert.equal(r.text, s, inspect(r)); }
});

test('one person has one number however the name is written, and restoring is exact', async () => {
  const src = 'Client: Marisol Quintanar\nMs. Quintanar called. MARISOL QUINTANAR signed. Marisol left. SSN 512-44-7789, again 512 44 7789.', g = new PrivilegeGate({ mode: 'balanced' }), r = await g.process(enc(src));
  assert.equal(r.status, 'PASS'); assert.doesNotMatch(r.text!, /quintanar|marisol/i); assert.deepEqual(r.receipt.unique_entities_by_type, { CLIENT: 1, SSN: 1 });
  assert.deepEqual(g.vault.rehydrate(r.text!), { text: src, restored: 6, unknown_tokens: [], altered_tokens: 0 });
  const reply = g.vault.rehydrate('Write to [CLIENT_01] about [MATTER_09] and Client_01.');
  assert.equal(reply.text, 'Write to Marisol Quintanar about [MATTER_09] and Client_01.'); assert.deepEqual(reply.unknown_tokens, ['[MATTER_09]']); assert.equal(reply.altered_tokens, 1);
});

test('tokens stay the same across documents in one session', async () => {
  const g = new PrivilegeGate({ mode: 'balanced' }); await g.process(enc('Client: Marisol Quintanar')); const b = await g.process(enc('Witness: Tomas Oduya met Marisol Quintanar.'));
  assert.equal(b.text, 'Witness: [PERSON_01] met [CLIENT_01].');
  assert.equal((await g.process(enc('we heard quietly that Quintanar left.'))).text, 'we heard quietly that [CLIENT_01.2] left.');
});

test('retry on the same doc_sha256 gives the same result and adds nothing to the vault', async () => {
  let calls = 0; const g = new PrivilegeGate({ mode: 'balanced', ner: async () => { calls++; return []; } }), doc = enc('Client: Marisol Quintanar, SSN 512-44-7789');
  const [a, b] = await Promise.all([g.process(doc), g.process(doc)]), size = g.vault.size, c = await g.process(doc);
  assert.deepEqual(a, b); assert.deepEqual(a, c); assert.equal(calls, 1); assert.equal(g.vault.size, size); assert.equal(a.receipt.doc_sha256, createHash('sha256').update(doc).digest('hex'));
  assert.deepEqual((await gate(doc, { ner: async () => [] })).receipt, a.receipt);
  const held = new PrivilegeGate({ mode: 'balanced' }), bad = docx(p('Client: Marisol Quintanar'), { 'word/media/a.bin': 'x' });
  assert.deepEqual(await held.process(bad), await held.process(bad)); assert.equal(held.vault.size, 0);
});

test('receipts carry no raw values', async () => {
  for (const [, value, text] of CASES) {
    const r = await gate(text), body = JSON.stringify({ ...r.receipt, doc_sha256: '' }); ReceiptSchema.parse(r.receipt);
    for (const w of value.match(/[\p{L}\d]{4,}/gu) ?? []) assert.ok(!body.includes(w), w);
  }
  assert.throws(() => ReceiptSchema.parse({ ...{}, note: 'x' }));
});

test('unlisted names: a doubtful document is held, and the words go to the review list only', async () => {
  const r = await gate('Later Zyndra Okonjeli and Brakk Thuvander and Oswin Pellucid met.', { mode: 'strict' }); held(r, 'possible_unlisted_name');
  assert.ok(r.review.includes('Zyndra Okonjeli')); assert.doesNotMatch(JSON.stringify(r.receipt), /Zyndra/);
  assert.equal((await gate('Later Zyndra Okonjeli met us.', { mode: 'strict' })).status, 'HOLD_FOR_HUMAN_REVIEW');
  assert.equal((await gate('Later Zyndra Okonjeli met us. Okonjeli left.')).text, 'Later [PERSON_01] met us. [PERSON_01.2] left.');
  held(await gate('SSN: five-twelve\nDOB: spring\nPassport number: see over'), 'label_without_value');
});

test('rules file: names, aliases, keywords, matter codes and keep list', async () => {
  const rules = JSON.parse(readFileSync(join(ROOT, 'examples/rules.json'), 'utf8')) as unknown;
  const r = await gate('Mari called about project heron and HL-2026-118 against bluewater tile in Travis County.', { rules });
  assert.equal(r.text, '[CLIENT_01] called about [CUSTOM_01] and [MATTER_01] against [PARTY_01] in Travis County.');
});

test('hooks: a local NER adds names; a broken one holds the document', async () => {
  const text = 'Later zyndra okonjeli called.';
  assert.equal((await gate(text, { ner: async () => [{ text: 'zyndra okonjeli', type: 'PERSON' }] })).text, 'Later [PERSON_01] called.');
  held(await gate(text, { ner: async () => { throw new Error(text); } }), 'ner_failed'); held(await gate(text, { ner: async () => [{ text: 'someone else', type: 'PERSON' }] }), 'ner_failed'); held(await gate(text, { ner: async () => 'nope' }), 'ner_failed');
});

test('Word: metadata, comments, deleted and hidden text never come out', async () => {
  const body = p('The plan is ready.') + '<w:p><w:r><w:t>Terms agreed</w:t></w:r><w:del w:author="Tomas Oduya"><w:r><w:delText>secretdeleted</w:delText></w:r></w:del><w:r><w:rPr><w:vanish/></w:rPr><w:t>secrethidden</w:t></w:r></w:p>' + p('Written by Oduya &amp; team.');
  const r = await gate(docx(body, { 'docProps/core.xml': '<cp:coreProperties><dc:creator>Priya Ramanathan</dc:creator><dc:title>secrettitle</dc:title></cp:coreProperties>', 'word/comments.xml': '<w:comments><w:comment w:author="Priya Ramanathan"><w:p/></w:comment></w:comments>', 'customXml/item1.xml': '<a>secretxml</a>', 'word/footer1.xml': `<w:ftr>${p('File 512-44-7789')}</w:ftr>` }));
  assert.equal(r.status, 'PASS', codes(r).join()); assert.doesNotMatch(r.text!, /secret|Priya|Ramanathan|Oduya|7789/); assert.match(r.text!, /Terms agreed/); assert.equal(r.receipt.metadata_stripped, true);
  assert.deepEqual(r.receipt.metadata_removed, { hidden_text: 1, tracked_deletions: 1, properties: 2, comments: 1, custom_xml: 1 });
});
test('Word: an identifier split across runs is still caught', async () => {
  const r = await gate(docx('<w:p><w:r><w:t>SSN 512-</w:t></w:r><w:r><w:t>44-77</w:t></w:r><w:r><w:t>89</w:t></w:r></w:p>')); assert.equal(r.text, 'SSN [SSN_01]');
});
test('Word: pictures and embedded files hold; broken files fail', async () => {
  held(await gate(docx(p('See picture.'), { 'word/media/image1.jpg': jpeg('GPS') })), 'image_without_ocr');
  held(await gate(docx(p('See file.'), { 'word/embeddings/x.xlsx': 'x' })), 'unread_content');
  const good = docx(p('Hello there.')); held(await gate(good.subarray(0, good.length - 40)), 'corrupt_file', 'FAIL');
  const flipped = Buffer.from(good); flipped[flipped.indexOf('Hello')]! ^= 1; held(await gate(flipped), 'corrupt_file', 'FAIL');
  held(await gate(docx('<w:p><w:r><w:t>Hi</w:r></w:p>')), 'corrupt_file', 'FAIL');
  const ok = await gate(docx(p('See picture.'), { 'word/media/image1.jpg': jpeg('GPS') }), { ocr: async () => 'Call 512-555-0148' }); assert.match(ok.text!, /Call \[PHONE_01\]/); assert.equal(ok.receipt.metadata_removed.exif, 1);
});

test('PDF: text is redacted and document properties stay out', async () => {
  const r = await gate(pdf(line('Client: Marisol Quintanar') + line('SSN: 512-44-7789', 680), { info: '/Author(Priya Ramanathan)/Title(secrettitle)' }));
  assert.equal(r.text, 'Client: [CLIENT_01]\nSSN: [SSN_01]', codes(r).join()); assert.equal(r.receipt.metadata_stripped, true); assert.ok(r.receipt.metadata_removed.properties! >= 2); assert.doesNotMatch(JSON.stringify(r), /Priya|secrettitle/);
});
test('PDF: filled form fields are read, sticky notes are left out', async () => {
  const r = await gate(pdf(line('Intake form for the office.'), { annots: '8 0 R 9 0 R', objects: ['<</Type/Annot/Subtype/Widget/FT/Tx/T(SSN)/V(512-44-7789)/Rect[50 600 200 620]>>', '<</Type/Annot/Subtype/Text/Contents(secretnote)/Rect[50 500 60 510]>>'] }));
  assert.equal(r.status, 'PASS', codes(r).join()); assert.match(r.text!, /SSN: \[SSN_01\]/); assert.doesNotMatch(r.text!, /secretnote/); assert.equal(r.receipt.metadata_removed.comments, 1);
});
test('PDF: scans hold, broken and cut-off files fail', async () => {
  const scan = pdf('q 612 0 0 792 0 0 cm /I Do Q', { image: true }); const s = await gate(scan); held(s, 'image_without_ocr'); held(s, 'page_without_text');
  held(await gate(pdf(line('Short text.') + 'q 90 0 0 40 50 50 cm /I Do Q', { image: true })), 'image_without_ocr');
  assert.equal((await gate(scan, { ocr: async () => 'Client: Marisol Quintanar' })).text, 'Client: [CLIENT_01]');
  held(await gate(scan, { ocr: async () => { throw new Error('x'); } }), 'ocr_failed'); held(await gate(scan, { ocr: async () => null }), 'image_without_ocr');
  const good = pdf(line('Hello there.')); held(await gate(good.subarray(0, good.length - 60)), 'corrupt_file', 'FAIL'); held(await gate(enc('%PDF-1.7\njunk')), 'corrupt_file', 'FAIL');
});

test('images: EXIF is dropped before OCR sees the picture; no OCR means hold', async () => {
  const pic = jpeg('GPS 30.2672 secretexif'); let seen = Buffer.alloc(0); held(await gate(pic), 'image_without_ocr');
  const r = await gate(pic, { ocr: async q => { seen = Buffer.from(q.bytes); return 'Phone 512-555-0148'; } });
  assert.equal(r.text, 'Phone [PHONE_01]'); assert.ok(!seen.includes('secretexif')); assert.equal(r.receipt.metadata_removed.exif, 1); held(await gate(pic.subarray(0, pic.length - 2)), 'corrupt_file', 'FAIL');
});

test('other inputs that must not pass', async () => {
  held(await gate(''), 'no_text'); held(await gate('Data: ' + 'QUJD'.repeat(50000)), 'unreadable_text'); held(await gate(Uint8Array.from([0xc3, 0x28, 0x41])), 'unsupported_file', 'FAIL'); held(await gate('{\\rtf1 hello}'), 'unsupported_file', 'FAIL');
  held(await gate(zip({ 'xl/workbook.xml': '<a/>' })), 'unsupported_file', 'FAIL'); held(await gate('A form with [CLIENT_01] in it already.'), 'existing_tokens');
});

test('vault: never serialized in the clear, sealed with a passphrase', async () => {
  const g = new PrivilegeGate({ mode: 'balanced' }), r = await g.process(enc('Client: Marisol Quintanar'));
  assert.throws(() => JSON.stringify(g.vault)); assert.throws(() => JSON.stringify(g)); assert.doesNotMatch(inspect(g, { depth: 9, showHidden: true }) + String(g.vault), /Quintanar/);
  const file = g.vault.seal('correct horse battery'); assert.ok(!file.includes('Quintanar')); assert.equal(Vault.open(file, 'correct horse battery').rehydrate(r.text!).text, 'Client: Marisol Quintanar');
  assert.throws(() => Vault.open(file, 'wrong horse battery'), /wrong passphrase/); file[file.length - 1]! ^= 1; assert.throws(() => Vault.open(file, 'correct horse battery')); assert.throws(() => g.vault.seal('short'));
});

test('nothing in the source can reach the network', () => {
  for (const f of readdirSync(join(ROOT, 'src'))) assert.doesNotMatch(readFileSync(join(ROOT, 'src', f), 'utf8'), /from 'node:(?:http|https|net|tls|dgram|dns|http2)'|\bfetch\(|WebSocket|XMLHttpRequest/, f);
});

test('CLI: exit codes, receipt, encrypted vault and rehydrate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prg-')), at = (n: string): string => join(dir, n), run = (...a: string[]) => spawnSync(process.execPath, [CLI, ...a], { encoding: 'utf8', env: { ...process.env, PRG_VAULT_PASSPHRASE: 'correct horse battery' } });
  const memo = join(ROOT, 'examples/intake-memo.txt'), rules = join(ROOT, 'examples/rules.json');
  const a = run('--input', memo, '--mode', 'strict', '--json-receipt', '--rules', rules, '--vault', at('m.vault'), '--out', at('out.txt'));
  assert.equal(a.status, 0, a.stdout + a.stderr); assert.equal(ReceiptSchema.parse(JSON.parse(a.stdout)).status, 'PASS'); assert.doesNotMatch(readFileSync(at('out.txt'), 'utf8'), /quintanar|achebe|bluewater|7789|78745|4417/i); assert.equal(statSync(at('m.vault')).mode & 0o77, 0);
  const b = run('rehydrate', '--input', at('out.txt'), '--vault', at('m.vault')); assert.equal(b.status, 0, b.stderr); assert.equal(b.stdout, readFileSync(memo, 'utf8'));
  writeFileSync(at('secretname.pdf'), pdf('q 612 0 0 792 0 0 cm /I Do Q', { image: true })); const c = run('--input', at('secretname.pdf'), '--out', at('held.txt')); assert.equal(c.status, 2); assert.equal(c.stdout, ''); assert.ok(!existsSync(at('held.txt'))); assert.doesNotMatch(c.stderr, /secretname/);
  writeFileSync(at('ner.mjs'), "let t='';process.stdin.on('data',d=>t+=d).on('end',()=>console.log(JSON.stringify([{text:'zyndra',type:'PERSON'}])))"); writeFileSync(at('n.txt'), 'later zyndra called');
  const n = run('--input', at('n.txt'), '--ner-cmd', `${process.execPath} ${at('ner.mjs')}`); assert.equal(n.stdout, 'later [PERSON_01] called', n.stderr); assert.equal(run('--input', at('n.txt'), '--ner-cmd', 'no-such-program').status, 2);
  assert.equal(run('--input', at('nope')).status, 1); assert.equal(run('--input', memo, '--out', at('out.txt')).status, 1); assert.equal(run('--input', memo, '--mode', 'loose').status, 1);
  writeFileSync(at('bad.json'), '{"names":[""],"Quintanar":1}'); const d = run('--input', memo, '--rules', at('bad.json')); assert.equal(d.status, 1); assert.doesNotMatch(d.stderr, /Quintanar/);
});

const python = spawnSync('python3', ['-c', 'import pydantic; assert pydantic.VERSION[0] == "2"']).status === 0;
test('the Python validator and the TypeScript schema agree on every rules file', { skip: !python && 'python3 with pydantic 2 is not installed' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'prg-')), all: [unknown, boolean][] = [
    [{}, true], [{ names: ['A Person'] }, true], [{ names: [{ name: 'Acme', kind: 'company', role: 'client', aliases: ['AC'], as: 'Buyer', minor: false }] }, true], [{ mode: 'court', extra: ['x', { text: 'y', type: 'T' }] }, true], [{ matter_codes: ['M-####'] }, true], [{ keep_ids: [] }, true],
    [[], false], [{ nmes: [] }, false], [{ names: 'A' }, false], [{ names: [' '] }, false], [{ names: ['__'] }, false], [{ names: [{ alias: 'x' }] }, false], [{ names: [{ name: 'A', role: 'judge' }] }, false], [{ names: [{ name: 'A', as: null }] }, false], [{ matter_codes: ['M-2026'] }, false], [{ keywords: [5] }, false], [{ keep: null }, false], [{ redact_ids: ['p1'] }, false], [{ mode: 'loose' }, false], [{ keywords: ['x'.repeat(501)] }, false],
  ];
  all.forEach(([rules, ok], i) => { const f = join(dir, `${i}.json`); writeFileSync(f, JSON.stringify(rules)); const label = JSON.stringify(rules).slice(0, 80); assert.equal(RulesSchema.safeParse(rules).success, ok, 'ts ' + label); assert.equal(spawnSync('python3', [join(ROOT, 'python/validate_rules.py'), f]).status === 0, ok, 'py ' + label); });
});

// A pretend payment service, called through the ledger. Start it with: node examples/demo.mjs
import { readFileSync } from 'node:fs';
import { Ledger, MemoryStore, runOnce } from '../dist/src/ledger.js';

const load = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const profile = load('profile.json'), first = load('proposal.json'), replay = load('proposal-replay.json'), changed = load('proposal-changed-amount.json');
let clock = Date.now(), paid = 0;
const ledger = new Ledger({ store: new MemoryStore(), now: () => clock, wait_attempts: 1 });
const pay = async () => ({ payment_id: `demo-${++paid}` });
const show = (title, r) => console.log(`${title.padEnd(38)} ${r.status.padEnd(22)} ran=${String(r.executed).padEnd(8)} ${r.reasons.join(', ')}`);

show('payment for INV-881', await runOnce(ledger, first, pay, { profile }));
show('same event again, written differently', await runOnce(ledger, replay, pay, { profile }));
show('same invoice, other amount', await runOnce(ledger, changed, pay, { profile }));
const next = { ...first, payload: { ...first.payload, invoice: 'INV-882' } };
show('INV-882, connection drops', await runOnce(ledger, next, async () => { throw new Error('connection lost'); }, { profile }));
clock += 120_000;
show('INV-882 again, two minutes later', await runOnce(ledger, next, pay, { profile }));
console.log(`\npayments made: ${paid}`);

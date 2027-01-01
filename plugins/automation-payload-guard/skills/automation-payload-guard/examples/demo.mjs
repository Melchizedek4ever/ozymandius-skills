// Runs the guard on pretend data. Nothing is sent anywhere.
import { readFileSync } from "node:fs";
import { ContractRegistry, MemoryReceiptStore, contractFromJson, createGuard, parseStrictJson } from "../dist/src/index.js";

const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const registry = new ContractRegistry();
for (const file of ["contract.json", "contract-webhook.json"]) {
  const contract = contractFromJson(parseStrictJson(read(file)));
  registry.register(contract).pin(contract.contract_id, contract.contract_version);
}
const guard = createGuard({ registry, receipts: new MemoryReceiptStore() });

const show = async (title, request, expected) => {
  const result = await guard(request);
  console.log(`\n${title}\n  ${result.status}`);
  for (const v of result.field_violations) console.log(`  ${v.code} ${v.path} ${v.hint ?? ""}`.trimEnd());
  for (const c of result.coercions) console.log(`  coerced ${c.path} (${c.rule})`);
  if (result.status !== expected) { console.error(`  expected ${expected}`); process.exitCode = 1; }
};

const invoice = { workflow_id: "billing-sync", step_id: "create-invoice" };
await show("Good invoice", { ...invoice, payload: read("payload-good.json") }, "PASS");
await show("Renamed key, nulls, bad date", { ...invoice, payload: read("payload-bad.json") }, "QUARANTINED");
await show("Nobody registered this step", { workflow_id: "billing-sync", step_id: "other", payload: "{}" }, "BLOCKED");

const event = {
  workflow_id: "payments", step_id: "webhook-in",
  headers: { "x-event-id": "evt_1" }, context: { tenant_id: "acme" },
};
const payment = (tenant_id, amount) => JSON.stringify({ payment_id: "pay_1", tenant_id, amount, paid_at: "2026-12-31T10:00:00Z" });
await show("Webhook from another tenant", { ...event, payload: payment("globex", "10.00") }, "BLOCKED");
await show("Webhook, first delivery", { ...event, payload: payment("acme", "10.00") }, "PASS");
await show("Webhook, delivered again", { ...event, payload: payment("acme", "10.00") }, "BLOCKED");
await show("Same event, other amount", { ...event, payload: payment("acme", "99.00") }, "HOLD_FOR_HUMAN_REVIEW");

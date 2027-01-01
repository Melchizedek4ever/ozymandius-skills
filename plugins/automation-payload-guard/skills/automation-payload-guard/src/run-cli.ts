import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { ContractRegistry, contractFromJson, type Contract } from "./contracts.js";
import { createGuard, type GuardRequest } from "./guard.js";
import { parseStrictJson } from "./json.js";
import { FileDeadLetterSink, FileReceiptStore } from "./receipts.js";

const USAGE = `Usage: automation-payload-guard --contract <file> --payload <file|-> [options]

  --json               print the whole envelope as JSON
  --headers <file>     JSON object with the request headers
  --context <file>     JSON object with trusted session values, such as tenant_id
  --workflow <id>      workflow the payload belongs to (default: the contract's)
  --step <id>          step the payload belongs to (default: the contract's)
  --receipts <dir>     folder for replay receipts
  --dlq <file>         append rejected envelopes to this file, one JSON object per line
  --emit-payload       include the checked payload in the JSON output on PASS

Exit codes: 0 PASS, 1 BLOCKED or error, 2 HOLD_FOR_HUMAN_REVIEW, 3 QUARANTINED`;

const EXIT = { PASS: 0, BLOCKED: 1, HOLD_FOR_HUMAN_REVIEW: 2, QUARANTINED: 3 } as const;

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
}

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  const json = argv.includes("--json");
  const fail = (code: string, message: string): number => {
    if (json) io.out(JSON.stringify({ status: "BLOCKED", forward: false, severity: "HARD_FAIL", error: { code, message } }, null, 2));
    else io.err(`BLOCKED ${code}: ${message}`);
    return EXIT.BLOCKED;
  };

  let args;
  try {
    args = parseArgs({
      args: argv, strict: true, allowPositionals: false,
      options: {
        contract: { type: "string" }, payload: { type: "string" }, headers: { type: "string" }, context: { type: "string" },
        workflow: { type: "string" }, step: { type: "string" }, receipts: { type: "string" }, dlq: { type: "string" },
        json: { type: "boolean" }, "emit-payload": { type: "boolean" }, help: { type: "boolean" },
      },
    }).values;
  } catch (error) {
    return fail("USAGE", (error as Error).message);
  }
  if (args.help) { io.out(USAGE); return 0; }
  if (!args.contract || !args.payload) return fail("USAGE", "--contract and --payload are required. See --help.");

  const readObject = (file: string | undefined): Record<string, string> => (file ? parseStrictJson(readFileSync(file, "utf8")) as Record<string, string> : {});
  let contract: Contract;
  let request: GuardRequest;
  let guard;
  try {
    contract = contractFromJson(parseStrictJson(readFileSync(args.contract, "utf8")));
  } catch (error) {
    return fail("CONTRACT_INVALID", (error as Error).message);
  }
  try {
    request = {
      workflow_id: args.workflow ?? contract.workflow_id, step_id: args.step ?? contract.step_id,
      headers: readObject(args.headers), context: readObject(args.context),
      payload: readFileSync(args.payload === "-" ? 0 : args.payload),
    };
    if (args.dlq) mkdirSync(dirname(args.dlq), { recursive: true });
    guard = createGuard({
      registry: new ContractRegistry().register(contract).pin(contract.contract_id, contract.contract_version),
      ...(args.receipts ? { receipts: new FileReceiptStore(args.receipts) } : {}),
      ...(args.dlq ? { deadLetters: new FileDeadLetterSink(args.dlq) } : {}),
    });
  } catch (error) {
    return fail("INPUT_UNREADABLE", (error as Error).message);
  }

  const envelope = await guard(request);
  if (json) {
    const shown: Record<string, unknown> = { ...envelope };
    if (!args["emit-payload"]) delete shown["payload"];
    io.out(JSON.stringify(shown, null, 2));
  } else {
    io.out(`${envelope.status} ${envelope.contract_id ?? "?"}@${envelope.contract_version ?? "?"} sha256:${envelope.payload_sha256 ?? "none"}`);
    for (const v of envelope.field_violations) io.out(`  ${v.severity} ${v.code} ${v.path || "(payload)"}: ${v.message}${v.hint ? ` (${v.hint})` : ""}`);
    for (const c of envelope.coercions) io.out(`  COERCED ${c.path}: ${c.rule} ${c.from_type} -> ${c.to_type}`);
  }
  if (!envelope.forward && envelope.routing.delivered === false) io.err("Warning: the dead-letter file could not be written");
  return EXIT[envelope.status];
}

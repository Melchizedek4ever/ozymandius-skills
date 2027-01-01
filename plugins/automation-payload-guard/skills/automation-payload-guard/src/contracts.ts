import type { z } from "zod";
import { cloneStrictJson, isObject, parsePointer } from "./json.js";
import {
  compileJsonSchema, contractMetaSchema, schemaDeclares,
  type ContractMeta, type ContractMetaInput, type JsonSchema,
} from "./schemas.js";

export interface Contract extends ContractMeta {
  validator: z.ZodTypeAny;
  /** Null for contracts defined with a native Zod schema. */
  json_schema: JsonSchema | null;
}

export class ContractError extends Error {
  override name = "ContractError";
}

function parseMeta(input: unknown): ContractMeta {
  const result = contractMetaSchema.safeParse(input);
  if (!result.success) {
    throw new ContractError(`Invalid contract: ${result.error.issues.map((i) => `${i.path.join(".") || "contract"}: ${i.message}`).join("; ")}`);
  }
  const meta = result.data;
  const currencyPaths = new Set([
    ...meta.rules.money.map((r) => r.currency_path),
    ...meta.rules.sums.flatMap((r) => [r.currency_path, r.item_currency_path]),
  ]);
  for (const c of meta.coercions) {
    if (currencyPaths.has(c.path) && c.rule !== "trim" && c.rule !== "uppercase") {
      throw new ContractError(`Invalid contract: coercion ${c.rule} is not allowed on currency field ${c.path}`);
    }
  }
  return meta;
}

function rulePaths(meta: ContractMeta): string[] {
  const { identifiers, money, sums, context_matches } = meta.rules;
  return [
    ...identifiers,
    ...money.flatMap((r) => [r.path, r.currency_path]),
    ...sums.flatMap((r) => [r.items, ...r.plus, ...r.minus, r.total, r.item_currency_path, r.currency_path]),
    ...context_matches.map((r) => r.path),
    ...meta.coercions.map((r) => r.path),
    ...meta.redact,
  ].filter((p): p is string => p !== undefined);
}

/** Loads a contract document (parsed JSON whose `schema` is a JSON Schema). */
export function contractFromJson(document: unknown): Contract {
  const copy = cloneStrictJson(document);
  if (!isObject(copy)) throw new ContractError("Invalid contract: must be an object");
  const { schema, ...rest } = copy;
  const meta = parseMeta(rest);
  let validator: z.ZodTypeAny;
  try {
    validator = compileJsonSchema(schema);
  } catch (error) {
    throw new ContractError(`Invalid contract: ${(error as Error).message}`);
  }
  for (const path of rulePaths(meta)) {
    if (!schemaDeclares(schema, parsePointer(path))) throw new ContractError(`Invalid contract: path ${path} is not declared in the schema`);
  }
  return { ...meta, validator, json_schema: schema as JsonSchema };
}

/** Defines a contract in code with a native Zod schema (v3 or v4). Use `.strict()` objects. */
export function defineContract(meta: ContractMetaInput, schema: z.ZodTypeAny): Contract {
  return { ...parseMeta(meta), validator: schema, json_schema: null };
}

const key = (...parts: string[]): string => JSON.stringify(parts);

export class ContractRegistry {
  readonly #contracts = new Map<string, Contract>();
  readonly #pins = new Map<string, Contract>();

  /** A published version never changes: registering the same id and version twice throws. */
  register(contract: Contract): this {
    const k = key(contract.contract_id, contract.contract_version);
    if (this.#contracts.has(k)) throw new ContractError(`${contract.contract_id}@${contract.contract_version} is already registered`);
    this.#contracts.set(k, Object.freeze({ ...contract }));
    return this;
  }

  /** Makes one version the expected shape for its workflow step. Moving a pin needs `replace: true`. */
  pin(contract_id: string, contract_version: string, options: { replace?: boolean } = {}): this {
    const contract = this.#contracts.get(key(contract_id, contract_version));
    if (!contract) throw new ContractError(`${contract_id}@${contract_version} is not registered`);
    const k = key(contract.workflow_id, contract.step_id);
    if (this.#pins.has(k) && !options.replace) throw new ContractError(`${contract.workflow_id}/${contract.step_id} is already pinned`);
    this.#pins.set(k, contract);
    return this;
  }

  pinned(workflow_id: string, step_id: string): Contract | undefined {
    return this.#pins.get(key(workflow_id, step_id));
  }

  has(contract_id: string): boolean {
    return [...this.#contracts.values()].some((c) => c.contract_id === contract_id);
  }
}

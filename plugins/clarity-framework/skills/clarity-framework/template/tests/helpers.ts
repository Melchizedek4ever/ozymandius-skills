import { type ClarityValue, Cl } from "@stacks/transactions";

export const accounts = simnet.getAccounts();
export const deployer = accounts.get("deployer")!;
export const alice = accounts.get("wallet_1")!;
export const bob = accounts.get("wallet_2")!;
export const carol = accounts.get("wallet_3")!;

export const call = (contract: string, fn: string, args: ClarityValue[], sender: string) =>
  simnet.callPublicFn(contract, fn, args, sender);

export const read = (contract: string, fn: string, args: ClarityValue[] = []) =>
  simnet.callReadOnlyFn(contract, fn, args, deployer).result;

/** The tuples a call printed, so tests can check the event log. */
export const events = (res: { events: { event: string; data: any }[] }) =>
  res.events.filter((e) => e.event === "print_event").map((e) => e.data.value as ClarityValue);

/**
 * Deploys a contract that forwards one call, the way a phishing contract does:
 * tx-sender is still the victim, but contract-caller is the forwarder.
 */
export function callThroughForwarder(target: string, fn: string, args: string, victim: string) {
  const name = "forwarder";
  simnet.deployContract(
    name,
    `(define-public (claim-free-airdrop) (contract-call? '${deployer}.${target} ${fn} ${args}))`,
    null,
    carol,
  );
  return simnet.callPublicFn(`${carol}.${name}`, "claim-free-airdrop", [], victim);
}

/** Checks two-step ownership on any contract that uses the framework's pattern. */
export function transferOwnership(contract: string, to: string) {
  return [
    call(contract, "propose-owner", [Cl.some(Cl.principal(to))], deployer).result,
    call(contract, "accept-ownership", [], to).result,
  ];
}

// Runs against the real pox-5 contract that Clarinet loads in simnet.
// The setup follows the approach used in stx-labs/signer-managers (MIT).
import { createHash } from "node:crypto";
import {
  Cl,
  type ClarityValue,
  encodeStructuredDataBytes,
  privateKeyToPublic,
  signWithKey,
} from "@stacks/transactions";
import { beforeEach, describe, expect, it } from "vitest";
import { alice, bob, call, callThroughForwarder, carol, deployer, read, transferOwnership } from "./helpers";

const POX = "ST000000000000000000002AMW42H.pox-5";
const SBTC = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";
const MANAGER = `${deployer}.signer-manager`;
const MIN_POOL_USTX = 50_000_000_000; // pox-5 pays pools with at least 50,000 STX
const CYCLE = 100;
// A throwaway key made only for these tests. Never reuse it.
const SIGNER_KEY = `${"42".repeat(32)}01`;

const sbtcOf = (who: string) => simnet.getAssetsMap().get(".sbtc-token.sbtc-token")?.get(who) ?? 0n;
const manager = (fn: string, args: ClarityValue[], sender: string) => call("signer-manager", fn, args, sender);
const allow = (who: string, allowed = true) =>
  manager("set-staker-allowed", [Cl.principal(who), Cl.bool(allowed)], deployer);
const payable = (who: string) => read("signer-manager", "get-payable", [Cl.principal(who), Cl.uint(1)]);
const pay = (who: string, sender = carol) => manager("pay-staker", [Cl.principal(who), Cl.uint(1)], sender);

function stake(who: string, ustx = MIN_POOL_USTX, calldata: ClarityValue = Cl.none()) {
  return simnet.callPublicFn(
    POX,
    "stake",
    [Cl.principal(MANAGER), Cl.uint(ustx), Cl.uint(2), Cl.uint(simnet.burnBlockHeight), calldata],
    who,
  );
}

function grantSignature(authId: number, target = MANAGER) {
  const bytes = encodeStructuredDataBytes({
    message: Cl.tuple({
      "signer-manager": Cl.principal(target),
      topic: Cl.stringAscii("grant-authorization"),
      "auth-id": Cl.uint(authId),
    }),
    domain: Cl.tuple({
      name: Cl.stringAscii("pox-5-signer"),
      version: Cl.stringAscii("1.0.0"),
      "chain-id": Cl.uint(chainId()),
    }),
  });
  const vrs = signWithKey(SIGNER_KEY, createHash("sha256").update(bytes).digest("hex"));
  return Cl.bufferFromHex(vrs.slice(2) + vrs.slice(0, 2));
}
const chainId = () => (simnet.execute("chain-id").result as any).value;

const register = (sender = deployer, target = MANAGER) =>
  manager(
    "register",
    [
      Cl.principal(target),
      Cl.bufferFromHex(privateKeyToPublic(SIGNER_KEY) as string),
      Cl.uint(1),
      grantSignature(1),
    ],
    sender,
  );

/** Sends sBTC to pox-5 as rewards, waits for the payout point, and settles it. */
function earnRewards(sats: number) {
  const sent = simnet.callPublicFn(
    SBTC,
    "transfer",
    [Cl.uint(sats), Cl.principal(deployer), Cl.principal(POX), Cl.none()],
    deployer,
  );
  expect(sent.result).toBeOk(Cl.bool(true));
  simnet.mineEmptyBurnBlocks(CYCLE + CYCLE / 2 - simnet.burnBlockHeight);
  const settled = simnet.callPublicFn(POX, "calculate-rewards", [Cl.list([])], deployer);
  expect(settled.result.type).toBe("ok");
}

beforeEach(() => {
  const res = simnet.callPublicFn(
    POX,
    "set-burnchain-parameters",
    [Cl.uint(0), Cl.uint(10), Cl.uint(CYCLE), Cl.uint(1)],
    deployer,
  );
  expect(res.result.type).toBe("ok");
});

describe("signer-manager: joining", () => {
  it("lets only the owner register, and only this contract", () => {
    expect(register(alice).result).toBeErr(Cl.uint(400));
    simnet.deployContract("other-manager", simnet.getContractSource(MANAGER)!, null, deployer);
    expect(register(deployer, `${deployer}.other-manager`).result).toBeErr(Cl.uint(407));
    expect(register().result).toBeOk(Cl.bool(true));
  });

  it("is closed until the owner lists a staker", () => {
    register();
    expect(stake(alice).result).toBeErr(Cl.uint(403));
    allow(alice);
    expect(stake(alice).result.type).toBe("ok");
    expect(stake(bob).result).toBeErr(Cl.uint(403));
  });

  it("can open to everyone, and close again", () => {
    register();
    expect(manager("set-open-to-all", [Cl.bool(true)], alice).result).toBeErr(Cl.uint(400));
    manager("set-open-to-all", [Cl.bool(true)], deployer);
    expect(stake(alice).result.type).toBe("ok");
    manager("set-open-to-all", [Cl.bool(false)], deployer);
    expect(stake(bob).result).toBeErr(Cl.uint(403));
  });

  it("keeps an existing stake when a staker is removed from the list", () => {
    register();
    allow(alice);
    stake(alice);
    expect(allow(alice, false).result).toBeOk(Cl.bool(true));
    const info = simnet.callReadOnlyFn(POX, "get-staker-info", [Cl.principal(alice)], alice).result;
    expect(info.type).toBe("some");
    const update = simnet.callPublicFn(
      POX,
      "stake-update",
      [Cl.principal(MANAGER), Cl.principal(MANAGER), Cl.uint(1), Cl.uint(0), Cl.none()],
      alice,
    );
    expect(update.result).toBeErr(Cl.uint(403));
  });

  it("refuses a Bitcoin payout request instead of ignoring it", () => {
    register();
    allow(alice);
    expect(stake(alice, MIN_POOL_USTX, Cl.some(Cl.bufferFromHex("00"))).result).toBeErr(Cl.uint(405));
  });

  it("refuses Protocol Bonds", () => {
    register();
    allow(alice);
    const admin = (simnet.getDataVar(POX, "bond-admin") as any).value;
    const allowlist = Cl.list([Cl.tuple({ staker: Cl.principal(alice), "max-sats": Cl.uint(1000) })]);
    const bond = simnet.callPublicFn(
      POX,
      "setup-bond",
      [Cl.uint(0), Cl.uint(1500), Cl.uint(10), Cl.uint(100), Cl.buffer(new Uint8Array()), allowlist],
      admin,
    );
    expect(bond.result.type).toBe("ok");
    const join = simnet.callPublicFn(
      POX,
      "register-for-bond",
      [Cl.uint(0), Cl.principal(MANAGER), Cl.uint(MIN_POOL_USTX), Cl.error(Cl.uint(1000)), Cl.none()],
      alice,
    );
    expect(join.result).toBeErr(Cl.uint(404));
  });

  it("only accepts validate-stake! from pox-5", () => {
    allow(alice);
    const args = [
      Cl.principal(alice), Cl.uint(1), Cl.uint(1), Cl.uint(1), Cl.uint(0), Cl.bool(false), Cl.none(),
    ];
    expect(manager("validate-stake!", args, alice).result).toBeErr(Cl.uint(402));
  });
});

describe("signer-manager: paying", () => {
  beforeEach(() => {
    expect(register().result).toBeOk(Cl.bool(true));
    allow(alice);
    allow(bob);
  });

  it("splits rewards by stake, takes the 5% fee, and stays solvent", () => {
    stake(alice, MIN_POOL_USTX * 3);
    stake(bob, MIN_POOL_USTX);
    earnRewards(100_000);
    // pox-5 keeps 15% for its reserve, which leaves 85,000 for stakers.
    expect(manager("pull-rewards", [Cl.uint(1)], carol).result).toBeOk(Cl.uint(85_000));
    expect(payable(alice)).toBeUint(60_563);
    const [aliceBefore, bobBefore] = [sbtcOf(alice), sbtcOf(bob)];
    // Carol triggers the payouts, but the stakers receive them.
    expect(pay(alice).result).toBeOk(Cl.uint(60_563));
    expect(pay(bob).result).toBeOk(Cl.uint(20_188));
    expect(sbtcOf(alice) - aliceBefore).toBe(60_563n);
    expect(sbtcOf(bob) - bobBefore).toBe(20_188n);
    expect(read("signer-manager", "get-owed-to-stakers")).toBeUint(0);
    expect(read("signer-manager", "get-accrued-fees")).toBeUint(4_249);
    expect(sbtcOf(MANAGER)).toBe(4_249n);
  });

  it("pays each staker only once per payout", () => {
    stake(alice);
    earnRewards(100_000);
    manager("pull-rewards", [Cl.uint(1)], carol);
    expect(pay(alice).result.type).toBe("ok");
    expect(pay(alice).result).toBeErr(Cl.uint(408));
    expect(pay(bob).result).toBeErr(Cl.uint(408));
  });

  it("pays nothing before rewards are pulled in", () => {
    stake(alice);
    earnRewards(100_000);
    expect(pay(alice).result).toBeErr(Cl.uint(408));
  });

  it("never lets the owner withdraw what stakers are owed", () => {
    stake(alice);
    stake(bob);
    earnRewards(100_000);
    manager("pull-rewards", [Cl.uint(1)], carol);
    const withdraw = (sats: number, sender = deployer) =>
      manager("withdraw-fees", [Cl.uint(sats), Cl.principal(deployer)], sender).result;
    expect(withdraw(1)).toBeErr(Cl.uint(409));
    pay(alice); // gross 42,500, fee 2,125
    expect(withdraw(2_126)).toBeErr(Cl.uint(409));
    expect(withdraw(1, alice)).toBeErr(Cl.uint(400));
    expect(withdraw(0)).toBeErr(Cl.uint(410));
    expect(withdraw(2_125)).toBeOk(Cl.bool(true));
    expect(pay(bob).result).toBeOk(Cl.uint(40_375));
    expect(sbtcOf(MANAGER)).toBe(2_125n); // only the fee from Bob's payout is left
  });

  it("can only lower the fee", () => {
    const setFee = (bips: number, sender = deployer) => manager("lower-fee", [Cl.uint(bips)], sender).result;
    expect(setFee(100, alice)).toBeErr(Cl.uint(400));
    expect(setFee(500)).toBeErr(Cl.uint(406));
    expect(setFee(501)).toBeErr(Cl.uint(406));
    expect(setFee(0)).toBeOk(Cl.bool(true));
    expect(read("signer-manager", "get-fee-bips")).toBeUint(0);
    stake(alice);
    earnRewards(100_000);
    manager("pull-rewards", [Cl.uint(1)], carol);
    expect(pay(alice).result).toBeOk(Cl.uint(85_000));
  });
});

describe("signer-manager: ownership", () => {
  it("stops a phishing contract from opening the pool", () => {
    expect(callThroughForwarder("signer-manager", "set-open-to-all", "true", deployer).result).toBeErr(Cl.uint(400));
  });

  it("stops a phishing contract from accepting ownership for the new owner", () => {
    call("signer-manager", "propose-owner", [Cl.some(Cl.principal(bob))], deployer);
    expect(callThroughForwarder("signer-manager", "accept-ownership", "", bob).result).toBeErr(Cl.uint(401));
  });

  it("moves ownership in two steps", () => {
    expect(manager("propose-owner", [Cl.some(Cl.principal(bob))], alice).result).toBeErr(Cl.uint(400));
    expect(manager("accept-ownership", [], bob).result).toBeErr(Cl.uint(401));
    transferOwnership("signer-manager", bob).forEach((r) => expect(r).toBeOk(Cl.bool(true)));
    expect(read("signer-manager", "get-owner")).toBePrincipal(bob);
  });
});

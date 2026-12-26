import { Cl } from "@stacks/transactions";
import { describe, expect, it } from "vitest";
import { alice, bob, call, callThroughForwarder, deployer, read, transferOwnership } from "./helpers";

const deposit = (amount: number, sender: string) => call("vault", "deposit", [Cl.uint(amount)], sender);
const withdraw = (amount: number, sender: string) => call("vault", "withdraw", [Cl.uint(amount)], sender);
const depositOf = (who: string) => read("vault", "get-deposit", [Cl.principal(who)]);
const stx = (who: string) => simnet.getAssetsMap().get("STX")?.get(who) ?? 0n;

describe("vault", () => {
  it("keeps each user's deposit separate", () => {
    expect(deposit(1000, alice).result).toBeOk(Cl.bool(true));
    expect(deposit(500, bob).result).toBeOk(Cl.bool(true));
    expect(deposit(1, alice).result).toBeOk(Cl.bool(true));
    expect(depositOf(alice)).toBeUint(1001);
    expect(depositOf(bob)).toBeUint(500);
    expect(read("vault", "get-total-deposits")).toBeUint(1501);
    expect(stx(`${deployer}.vault`)).toBe(1501n);
  });

  it("returns exactly what was deposited", () => {
    const before = stx(alice);
    deposit(1000, alice);
    expect(withdraw(400, alice).result).toBeOk(Cl.bool(true));
    expect(depositOf(alice)).toBeUint(600);
    expect(withdraw(600, alice).result).toBeOk(Cl.bool(true));
    expect(depositOf(alice)).toBeUint(0);
    expect(stx(alice)).toBe(before);
    expect(stx(`${deployer}.vault`)).toBe(0n);
  });

  it("refuses to pay out more than the caller deposited", () => {
    deposit(1000, alice);
    expect(withdraw(1001, alice).result).toBeErr(Cl.uint(303));
    expect(withdraw(1, bob).result).toBeErr(Cl.uint(303));
    expect(withdraw(1, deployer).result).toBeErr(Cl.uint(303));
  });

  it("refuses zero amounts", () => {
    expect(deposit(0, alice).result).toBeErr(Cl.uint(302));
    expect(withdraw(0, alice).result).toBeErr(Cl.uint(302));
  });

  it("can pause deposits but never withdrawals", () => {
    deposit(1000, alice);
    expect(call("vault", "set-deposits-paused", [Cl.bool(true)], alice).result).toBeErr(Cl.uint(300));
    expect(call("vault", "set-deposits-paused", [Cl.bool(true)], deployer).result).toBeOk(Cl.bool(true));
    expect(read("vault", "get-deposits-paused")).toBeBool(true);
    expect(deposit(1, alice).result).toBeErr(Cl.uint(304));
    expect(withdraw(1000, alice).result).toBeOk(Cl.bool(true));
  });

  it("stops a phishing contract from pausing deposits", () => {
    expect(callThroughForwarder("vault", "set-deposits-paused", "true", deployer).result).toBeErr(Cl.uint(300));
  });

  it("pays the depositor even when a contract triggers the withdrawal", () => {
    const before = stx(alice);
    deposit(1000, alice);
    expect(callThroughForwarder("vault", "withdraw", "u1000", alice).result).toBeOk(Cl.bool(true));
    expect(stx(alice)).toBe(before);
  });

  it("stops a phishing contract from accepting ownership for the new owner", () => {
    call("vault", "propose-owner", [Cl.some(Cl.principal(bob))], deployer);
    expect(callThroughForwarder("vault", "accept-ownership", "", bob).result).toBeErr(Cl.uint(301));
  });

  it("moves ownership in two steps", () => {
    expect(call("vault", "propose-owner", [Cl.some(Cl.principal(bob))], alice).result).toBeErr(Cl.uint(300));
    expect(call("vault", "accept-ownership", [], bob).result).toBeErr(Cl.uint(301));
    transferOwnership("vault", bob).forEach((r) => expect(r).toBeOk(Cl.bool(true)));
    expect(read("vault", "get-owner")).toBePrincipal(bob);
  });
});

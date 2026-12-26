import { Cl } from "@stacks/transactions";
import { describe, expect, it } from "vitest";
import { alice, bob, call, callThroughForwarder, deployer, events, read, transferOwnership } from "./helpers";

const mint = (amount: number, to = alice, sender = deployer) =>
  call("token", "mint", [Cl.uint(amount), Cl.principal(to)], sender);
const transfer = (amount: number, from: string, to: string, sender: string, memo: any = Cl.none()) =>
  call("token", "transfer", [Cl.uint(amount), Cl.principal(from), Cl.principal(to), memo], sender);
const balance = (who: string) => read("token", "get-balance", [Cl.principal(who)]);

describe("token", () => {
  it("reports its details", () => {
    expect(read("token", "get-name")).toBeOk(Cl.stringAscii("Example Token"));
    expect(read("token", "get-symbol")).toBeOk(Cl.stringAscii("EXT"));
    expect(read("token", "get-decimals")).toBeOk(Cl.uint(6));
    expect(read("token", "get-token-uri")).toBeOk(Cl.none());
    expect(read("token", "get-owner")).toBePrincipal(deployer);
  });

  it("lets the owner mint, up to the maximum supply", () => {
    expect(mint(1_000_000_000_000).result).toBeOk(Cl.bool(true));
    expect(read("token", "get-total-supply")).toBeOk(Cl.uint(1_000_000_000_000));
    expect(mint(1).result).toBeErr(Cl.uint(104));
  });

  it("refuses a mint so large it would overflow", () => {
    mint(5);
    const huge = Cl.uint(2n ** 128n - 1n);
    expect(call("token", "mint", [huge, Cl.principal(alice)], deployer).result).toBeErr(Cl.uint(104));
  });

  it("refuses mints of zero or from anyone else", () => {
    expect(mint(0).result).toBeErr(Cl.uint(103));
    expect(mint(1, alice, alice).result).toBeErr(Cl.uint(100));
  });

  it("transfers and prints the bare memo", () => {
    mint(100);
    const memo = Cl.bufferFromUtf8("rent");
    const res = transfer(40, alice, bob, alice, Cl.some(memo));
    expect(res.result).toBeOk(Cl.bool(true));
    expect(events(res)).toEqual([memo]);
    expect(balance(alice)).toBeOk(Cl.uint(60));
    expect(balance(bob)).toBeOk(Cl.uint(40));
  });

  it("refuses to move someone else's tokens, even for the owner", () => {
    mint(100);
    expect(transfer(1, alice, bob, bob).result).toBeErr(Cl.uint(102));
    expect(transfer(1, alice, deployer, deployer).result).toBeErr(Cl.uint(102));
  });

  it("refuses transfers of zero or more than the balance", () => {
    mint(100);
    expect(transfer(0, alice, bob, alice).result).toBeErr(Cl.uint(103));
    expect(transfer(101, alice, bob, alice).result).toBeErr(Cl.uint(1));
  });

  it("burns only the caller's own tokens", () => {
    mint(100);
    expect(call("token", "burn", [Cl.uint(30)], alice).result).toBeOk(Cl.bool(true));
    expect(read("token", "get-total-supply")).toBeOk(Cl.uint(70));
    expect(call("token", "burn", [Cl.uint(0)], alice).result).toBeErr(Cl.uint(103));
    expect(call("token", "burn", [Cl.uint(1)], bob).result).toBeErr(Cl.uint(1));
  });

  it("lets only the owner change the metadata link", () => {
    const uri = Cl.some(Cl.stringUtf8("https://example.com/token.json"));
    expect(call("token", "set-token-uri", [uri], alice).result).toBeErr(Cl.uint(100));
    expect(call("token", "set-token-uri", [uri], deployer).result).toBeOk(Cl.bool(true));
    expect(read("token", "get-token-uri")).toBeOk(uri);
  });

  it("stops a phishing contract from minting with the owner's signature", () => {
    expect(callThroughForwarder("token", "mint", `u1 '${bob}`, deployer).result).toBeErr(Cl.uint(100));
  });

  it("still lets other contracts move tokens for the user who signed", () => {
    mint(100);
    const res = callThroughForwarder("token", "transfer", `u10 '${alice} '${bob} none`, alice);
    expect(res.result).toBeOk(Cl.bool(true));
  });

  it("stops a phishing contract from accepting ownership for the new owner", () => {
    call("token", "propose-owner", [Cl.some(Cl.principal(bob))], deployer);
    expect(callThroughForwarder("token", "accept-ownership", "", bob).result).toBeErr(Cl.uint(101));
  });

  it("moves ownership in two steps", () => {
    expect(call("token", "propose-owner", [Cl.some(Cl.principal(bob))], alice).result).toBeErr(Cl.uint(100));
    expect(call("token", "accept-ownership", [], bob).result).toBeErr(Cl.uint(101));
    transferOwnership("token", bob).forEach((r) => expect(r).toBeOk(Cl.bool(true)));
    expect(read("token", "get-owner")).toBePrincipal(bob);
    expect(mint(1).result).toBeErr(Cl.uint(100));
    expect(mint(1, alice, bob).result).toBeOk(Cl.bool(true));
  });
});

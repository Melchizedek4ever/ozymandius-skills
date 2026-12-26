import { Cl } from "@stacks/transactions";
import { describe, expect, it } from "vitest";
import { alice, bob, call, callThroughForwarder, deployer, read, transferOwnership } from "./helpers";

const mint = (to = alice, sender = deployer) => call("nft", "mint", [Cl.principal(to)], sender);
const transfer = (id: number, from: string, to: string, sender: string) =>
  call("nft", "transfer", [Cl.uint(id), Cl.principal(from), Cl.principal(to)], sender);
const ownerOf = (id: number) => read("nft", "get-owner", [Cl.uint(id)]);

describe("nft", () => {
  it("numbers tokens from 1", () => {
    expect(mint().result).toBeOk(Cl.uint(1));
    expect(mint(bob).result).toBeOk(Cl.uint(2));
    expect(read("nft", "get-last-token-id")).toBeOk(Cl.uint(2));
    expect(ownerOf(2)).toBeOk(Cl.some(Cl.principal(bob)));
    expect(ownerOf(3)).toBeOk(Cl.none());
  });

  it("stops at the collection limit", () => {
    for (let i = 0; i < 1000; i++) mint();
    expect(read("nft", "get-last-token-id")).toBeOk(Cl.uint(1000));
    expect(mint().result).toBeErr(Cl.uint(203));
  });

  it("lets only the holder transfer", () => {
    mint();
    expect(transfer(1, alice, bob, bob).result).toBeErr(Cl.uint(202));
    expect(transfer(1, alice, deployer, deployer).result).toBeErr(Cl.uint(202));
    expect(transfer(1, alice, bob, alice).result).toBeOk(Cl.bool(true));
    expect(ownerOf(1)).toBeOk(Cl.some(Cl.principal(bob)));
    expect(transfer(1, alice, bob, alice).result).toBeErr(Cl.uint(1));
  });

  it("freezes metadata for good", () => {
    const uri = Cl.some(Cl.stringAscii("ipfs://example/{id}.json"));
    expect(call("nft", "set-token-uri", [uri], alice).result).toBeErr(Cl.uint(200));
    expect(call("nft", "set-token-uri", [uri], deployer).result).toBeOk(Cl.bool(true));
    expect(call("nft", "freeze-metadata", [], alice).result).toBeErr(Cl.uint(200));
    expect(call("nft", "freeze-metadata", [], deployer).result).toBeOk(Cl.bool(true));
    expect(call("nft", "set-token-uri", [Cl.none()], deployer).result).toBeErr(Cl.uint(204));
    expect(read("nft", "get-token-uri", [Cl.uint(1)])).toBeOk(uri);
  });

  it("refuses mints from anyone else, including through a contract", () => {
    expect(mint(alice, alice).result).toBeErr(Cl.uint(200));
    expect(callThroughForwarder("nft", "mint", `'${bob}`, deployer).result).toBeErr(Cl.uint(200));
  });

  it("stops a phishing contract from accepting ownership for the new owner", () => {
    call("nft", "propose-owner", [Cl.some(Cl.principal(bob))], deployer);
    expect(callThroughForwarder("nft", "accept-ownership", "", bob).result).toBeErr(Cl.uint(201));
  });

  it("moves ownership in two steps", () => {
    expect(call("nft", "propose-owner", [Cl.some(Cl.principal(bob))], alice).result).toBeErr(Cl.uint(200));
    expect(call("nft", "accept-ownership", [], bob).result).toBeErr(Cl.uint(201));
    transferOwnership("nft", bob).forEach((r) => expect(r).toBeOk(Cl.bool(true)));
    expect(read("nft", "get-contract-owner")).toBePrincipal(bob);
  });
});

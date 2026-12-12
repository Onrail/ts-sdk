import { describe, it } from "node:test";
import type { Address, Lamports } from "@solana/kit";
import type { Amount, KindWithAtomic } from "@onrail-xyz/amount";
import { Usdc, Sol } from "@onrail-xyz/common";
import type { AccountInfo, Snapshot, ForkSvmClass } from "../src/index.js";
import { ForkSvm, createCurried, readFromDisc } from "../src/index.js";
import { pinEq, typeOnly } from "./typeAssert.js";

type UsdcKind = typeof Usdc;
type SolKind  = typeof Sol;

//regression: createCurried took the SOL kind and gave it a default, which tsc chooses only where
//  it has no candidate, and the call's expected type yields one. So KS came from the annotation
//  while the call passed no kind:
//    const toolkit: ReturnType<typeof createCurried<SolKind>> =
//      createCurried(forkSvm); //typechecked; its balances were lamports
//  The kind has since moved to the fork's class, and readFromDisc takes one as well
describe("a kind left out under an annotation", () => {
  const url = "http://localhost:8899";
  const address = "11111111111111111111111111111111" as Address;
  const snapshot = undefined as unknown as Snapshot;
  const solSnapshot = undefined as unknown as Snapshot<SolKind>;

  it("is rejected by the fork's constructor, its load and readFromDisc", () => {
    typeOnly(() => {
      // @ts-expect-error
      const a: ForkSvm<SolKind> = new ForkSvm();
      // @ts-expect-error
      const b: ForkSvm<SolKind> = new ForkSvm(url);
      // @ts-expect-error
      const c: ForkSvm<SolKind> = ForkSvm.load(snapshot);
      // @ts-expect-error
      const c2: ForkSvm<SolKind> = ForkSvm.load(snapshot, url);
      // @ts-expect-error
      const e: ForkSvmClass<SolKind> = ForkSvm;
      // @ts-expect-error
      const d: Promise<Snapshot<SolKind>> = readFromDisc("path");
    });
  });
  it("is rejected by load next to a snapshot of another kind", () => {
    typeOnly(() => {
      // @ts-expect-error
      ForkSvm.load(solSnapshot);
      // @ts-expect-error
      ForkSvm.withSolKind(Usdc).load(solSnapshot, url);
      // @ts-expect-error
      ForkSvm.withSolKind(Sol).load(snapshot);
      // @ts-expect-error
      new ForkSvm().load(solSnapshot);
    });
  });
  it("is rejected by the token balance getter", () => {
    typeOnly(() => {
      const curried = createCurried(new ForkSvm());
      // @ts-expect-error
      const getter: (tokenAcc: Address) => Promise<Amount<UsdcKind>> = curried.getTokenBalance();
    });
  });
  it("types a fork by its class's SOL kind", () => {
    typeOnly(() => {
      const Given = ForkSvm.withSolKind(Usdc), Unset = ForkSvm.withSolKind(undefined);
      const Maybe = ForkSvm.withSolKind(undefined as UsdcKind | undefined);
      pinEq<typeof Given, ForkSvmClass<UsdcKind>>(true);
      pinEq<typeof Unset, ForkSvmClass<undefined>>(true);
      pinEq<typeof Maybe, ForkSvmClass<UsdcKind | undefined>>(true);
      const byDefault = new ForkSvm(), withUrl = new ForkSvm(url), given = new Given(url);
      pinEq<typeof byDefault, ForkSvm>(true);
      pinEq<typeof withUrl,   ForkSvm>(true);
      pinEq<typeof given,     ForkSvm<UsdcKind>>(true);
      const loaded = ForkSvm.load(snapshot);
      const solLoaded = ForkSvm.withSolKind(Sol).load(solSnapshot, url);
      pinEq<typeof loaded,    ForkSvm>(true);
      pinEq<typeof solLoaded, ForkSvm<SolKind>>(true);
      const read = readFromDisc("path"), solRead = readFromDisc("path", Sol);
      pinEq<typeof read,    Promise<Snapshot>>(true);
      pinEq<typeof solRead, Promise<Snapshot<SolKind>>>(true);
    });
  });
  //regression: `instanceof ForkSvm` narrowed to a fork without a kind, the type its constructor
  //  returns, while it holds for the forks of every class withSolKind makes
  it("narrows instanceof by the class's kind, and to any kind against ForkSvm itself", () => {
    typeOnly(() => {
      const SolFork = ForkSvm.withSolKind(Sol);
      const unknownFork = undefined as unknown;
      if (unknownFork instanceof ForkSvm) {
        pinEq<typeof unknownFork, ForkSvm<KindWithAtomic | undefined>>(true);
        pinEq<typeof unknownFork.solKind, KindWithAtomic | undefined>(true);
      }
      if (unknownFork instanceof SolFork)
        pinEq<typeof unknownFork, ForkSvm<SolKind>>(true);
      const solOrUrl = undefined as unknown as ForkSvm<SolKind> | string;
      if (solOrUrl instanceof ForkSvm)
        pinEq<typeof solOrUrl, ForkSvm<SolKind>>(true);
    });
  });
  it("types what a fork and its toolkit hand back by the fork's kind", () => {
    typeOnly(() => {
      const fork = new (ForkSvm.withSolKind(Sol))(), lamportsFork = new ForkSvm();
      const account = fork.getAccount(address), lamportsAccount = lamportsFork.getAccount(address);
      pinEq<typeof account,         Promise<AccountInfo<SolKind> | null>>(true);
      pinEq<typeof lamportsAccount, Promise<AccountInfo | null>>(true);
      const saved = fork.save(), lamportsSaved = lamportsFork.save();
      pinEq<typeof saved,         Snapshot<SolKind>>(true);
      pinEq<typeof lamportsSaved, Snapshot>(true);
      // @ts-expect-error - an airdrop is in the fork's kind
      fork.airdrop(address, 1n);
      // @ts-expect-error - which is kit's Lamports where the fork has none
      lamportsFork.airdrop(address, 1n);
      lamportsFork.airdrop(address, 1n as Lamports);

      const curried = createCurried(fork), plain = createCurried(lamportsFork);
      pinEq<typeof curried, ReturnType<typeof createCurried<SolKind>>>(true);
      pinEq<typeof plain,   ReturnType<typeof createCurried<undefined>>>(true);
      const balance = curried.getBalance(address), lamports = plain.getBalance(address);
      pinEq<typeof balance,  Promise<Amount<SolKind>>>(true);
      pinEq<typeof lamports, Promise<Lamports>>(true);
      const atomic = curried.getTokenBalance()(address);
      const usdc   = curried.getTokenBalance(Usdc)(address);
      pinEq<typeof atomic, Promise<bigint>>(true);
      pinEq<typeof usdc,   Promise<Amount<UsdcKind>>>(true);
      // @ts-expect-error - the toolkit's kind is the fork's
      const toolkit: ReturnType<typeof createCurried<undefined>> = createCurried(fork);
    });
  });
});

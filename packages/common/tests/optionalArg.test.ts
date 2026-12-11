import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { DeriveType } from "@onrail-xyz/binary-layout";
import type { Amount } from "@onrail-xyz/amount";
import type { AmountItem, AmountOrAtomic } from "../src/index.js";
import { fromAtomicIfKind, amountItem, Usdc } from "../src/index.js";
import { pinEq, typeOnly } from "./typeAssert.js";

type UsdcKind = typeof Usdc;

//regression: declared `kind?: K`, a kind variable typed `UsdcKind | undefined` inferred K = Usdc -
//  the `?` absorbed the undefined - and the result claimed an Amount the runtime did not return
describe("a kind that may be absent", () => {
  it("fromAtomicIfKind types the union the runtime returns", () => {
    const maybeKind = undefined as UsdcKind | undefined;
    const passed = fromAtomicIfKind(1n, maybeKind);
    const given  = fromAtomicIfKind(1n, Usdc);
    const none   = fromAtomicIfKind(1n);
    pinEq<typeof passed, AmountOrAtomic<UsdcKind | undefined>>(true);
    pinEq<AmountOrAtomic<UsdcKind | undefined>, Amount<UsdcKind> | bigint>(true);
    pinEq<typeof given,  Amount<UsdcKind>>(true);
    pinEq<typeof none,   bigint>(true);
    assert.equal(passed, 1n);
  });
  it("amountItem derives the union", () => {
    const item = amountItem(8, undefined as UsdcKind | undefined);
    pinEq<DeriveType<typeof item>, Amount<UsdcKind> | bigint>(true);
  });
});

//regression: the kind had a default, which tsc chooses only where it has no candidate, and the
//  call's expected type yields one. So K came from the annotation while the call passed no kind:
//    const amount: Amount<UsdcKind> = fromAtomicIfKind(5n); //typechecked; the value is 5n
describe("a kind left out under an annotation", () => {
  it("is rejected", () => {
    typeOnly(() => {
      // @ts-expect-error - without a kind the result is a bigint
      const amount: Amount<UsdcKind> = fromAtomicIfKind(5n);
      // @ts-expect-error
      const either: AmountOrAtomic<UsdcKind> = fromAtomicIfKind(5n);
      // @ts-expect-error - without a kind the item has no conversion
      const item: AmountItem<8, UsdcKind> = amountItem(8);
    });
    const item = amountItem(8);
    pinEq<typeof item, AmountItem<8>>(true);
    pinEq<DeriveType<typeof item>, bigint>(true);
  });
  it("a wrapper passes its kind on", () => {
    const wrapped = <const K extends UsdcKind | undefined>(...kind: [K] | []) =>
      fromAtomicIfKind(1n, ...kind);
    const given = wrapped(Usdc);
    pinEq<typeof given, Amount<UsdcKind>>(true);
  });
});

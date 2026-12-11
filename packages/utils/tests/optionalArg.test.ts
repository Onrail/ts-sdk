import { describe, it } from "node:test";
import type { OptionalArg } from "../src/index.js";
import { hex, bignum, filterIndexes, constMap, argOf } from "../src/index.js";
import { pinEq, typeOnly } from "./typeAssert.js";

const bytes   = new Uint8Array([0xde, 0xad]);
const letters = ["a", "b", "c"] as const;
const entries = [["a", 1], ["b", 2]] as const;

//regression: declared `flag?: B`, a flag typed `true | undefined` inferred B = true - the `?`
//  absorbed the undefined - and the result claimed the flagged form while the runtime, given
//  undefined, returned the other one
describe("a flag that may be undefined", () => {
  it("is rejected, as the result's type would depend on it", () => {
    const maybeTrue = undefined as true | undefined;
    // @ts-expect-error - a flag is a boolean
    typeOnly(() => hex.encode(bytes, maybeTrue));
    // @ts-expect-error
    typeOnly(() => bignum.toHex(1n, maybeTrue));
    // @ts-expect-error
    typeOnly(() => filterIndexes(letters, 0, maybeTrue));
    // @ts-expect-error - likewise a shape
    typeOnly(() => constMap(entries, undefined as [1, 0] | undefined));
  });
});

describe("an argument left out under an annotation", () => {
  it("does not take the annotation's word for it", () => {
    typeOnly(() => {
      // @ts-expect-error - the call asks for no prefix
      const prefixed: `0x${string}` = hex.encode(bytes);
      // @ts-expect-error
      const prefixedNum: `0x${string}` = bignum.toHex(1n);
      // @ts-expect-error - the call keeps index 0
      const rest: ["b", "c"] = filterIndexes(letters, 0);
      // @ts-expect-error - the call maps the first column to the second
      const reversed: ReturnType<typeof constMap<typeof entries, [1, 0]>> = constMap(entries);
    });
    const kept = filterIndexes(letters, 0), mapped = constMap(entries);
    pinEq<typeof kept, ["a"]>(true);
    pinEq<typeof mapped, ReturnType<typeof constMap<typeof entries>>>(true);
  });
});

//canary: what the signature without the argument exists for (working as intended, TS#56108).
//  An error on `supplied` means an expected type no longer displaces a default
describe("a type parameter's default under an expected type", () => {
  it("is not chosen: the expected type yields a candidate", () => {
    type Boxed<T> = { value: T };
    const boxed = <T extends number | undefined = undefined>(...x: OptionalArg<T>): Boxed<T> =>
      ({ value: argOf(x) });
    const alone = boxed();
    pinEq<typeof alone, Boxed<undefined>>(true);
    const supplied: Boxed<1> = boxed();
    void supplied;
  });
});

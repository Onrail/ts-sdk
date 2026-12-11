import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { kind, identifyKind } from "../src/index.js";
import { pinEq, typeOnly } from "./typeAssert.js";

const units = [{ symbols: [{ symbol: "X" }] }, { symbols: [{ symbol: "mX" }], oom: -3 }] as const;

//regression: the meta symbols were inferred per property, so `{ human: maybeX }` inferred "X" -
//  Opts' `| undefined` absorbed the undefined - and the kind claimed a human unit it lacked
describe("a meta symbol that may be undefined", () => {
  it("types the kind's meta symbol as maybe unset", () => {
    const maybe = kind("Maybe", units, { human: undefined as "X" | undefined });
    const given = kind("Given", units, { human: "X", atomic: "mX" });
    const none  = kind("None",  units);
    pinEq<typeof maybe.human, "X" | undefined>(true);
    pinEq<typeof given.human, "X">(true);
    pinEq<typeof given.atomic, "mX">(true);
    pinEq<"human" extends keyof typeof none ? true : false, false>(true);
    assert.equal(maybe.human, undefined);
  });
});

describe("an argument left out under an annotation", () => {
  it("does not take the annotation's word for it", () => {
    const X = kind("X", units);
    typeOnly(() => {
      // @ts-expect-error - the kind has no human unit
      const named: ReturnType<typeof kind<"X", typeof units, { human: "X" }>> = kind("X", units);
      // @ts-expect-error - the call yields one kind
      const all: (typeof X)[] = identifyKind([X], "1 X");
    });
  });
  //regression: declared `allowAmbiguous?: A`, a flag typed `true | undefined` inferred A = true
  it("rejects a flag that may be undefined", () => {
    const X = kind("X", units);
    // @ts-expect-error - a flag is a boolean
    typeOnly(() => identifyKind([X], "1 X", undefined as true | undefined));
    const one = identifyKind([X], "1 X"), all = identifyKind([X], "1 X", true);
    pinEq<typeof one, typeof X | undefined>(true);
    pinEq<typeof all, (typeof X)[]>(true);
  });
});

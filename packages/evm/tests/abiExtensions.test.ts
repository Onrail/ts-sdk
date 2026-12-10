import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { serialize, deserialize, calcStaticSize, timestampItem } from "@onrail-xyz/binary-layout";
import type { Amount } from "@onrail-xyz/amount";
import { type UsdcKind, Usdc } from "@onrail-xyz/common";
import { wordSize } from "../src/layouting.js";
import type { AbiParams, AbiTypeValue } from "../src/abi.js";
import { abiFunction, abiType, abiEncodedItem } from "../src/abi.js";
import { abiAmount, abiTimestamp, abiDeadline } from "../src/abiExtensions.js";
import { pinEq } from "./typeAssert.js";

describe("abiAmount", () => {
  it("states the ABI type and the item's width independently", () => {
    const word = abiAmount("uint256");
    const slim = abiAmount("uint256", undefined, 8);
    assert.strictEqual(word.type, "uint256");
    assert.strictEqual(calcStaticSize(word.layout), wordSize);
    assert.strictEqual(slim.type, "uint256");
    assert.strictEqual(calcStaticSize(slim.layout), 8);
  });

  //regression: the stated value type was bigint at every width, while an item of up to six
  //  bytes derives (and decodes to) a number
  it("states the primitive the item's width derives when no kind is given", () => {
    const word = abiAmount("uint256");
    const slim = abiAmount("uint256", undefined, 8);
    const tiny = abiAmount("uint32",  undefined, 4);
    pinEq<AbiTypeValue<typeof word>, bigint>(true);
    pinEq<AbiTypeValue<typeof slim>, bigint>(true);
    pinEq<AbiTypeValue<typeof tiny>, number>(true);
    assert.strictEqual(deserialize(tiny.layout, serialize(tiny.layout, 7)), 7);
  });

  //regression: the size was a defaulted type parameter, and inside a literal with an expected
  //  type - a row's params, a `satisfies` - that type's `number` displaced the default, so a
  //  kindless param took and claimed to return number | bigint
  it("keeps the word's width inside a contextually typed literal", () => {
    const row = abiFunction("withdraw", { wad: abiAmount("uint256") });
    pinEq<AbiTypeValue<typeof row[1]["wad"]>, bigint>(true);
    const params = { wad: abiAmount("uint256", Usdc) } as const satisfies AbiParams;
    pinEq<typeof params["wad"]["layout"]["size"], typeof wordSize>(true);
    pinEq<AbiTypeValue<typeof params["wad"]>, Amount<UsdcKind>>(true);
  });
});

describe("abiTimestamp", () => {
  it("is a date on a word of unix seconds, without a sentinel", () => {
    pinEq<AbiTypeValue<typeof abiTimestamp>, Date>(true);
    const item = abiEncodedItem(abiTimestamp);
    const date = new Date("2030-01-01");
    const word = serialize(item, date);
    assert.strictEqual(word.length, wordSize);
    assert.strictEqual(new DataView(word.buffer).getUint32(wordSize - 4), date.getTime() / 1000);
    assert.deepStrictEqual(deserialize(item, word), date);
  });
});

describe("abiDeadline", () => {
  const item = abiEncodedItem(abiDeadline);

  it("encodes never as the max of a uint32, and reads everything from there up as never", () => {
    pinEq<AbiTypeValue<typeof abiDeadline>, Date | "infinity">(true);
    const never = new Uint8Array(wordSize);
    never.fill(0xff, wordSize - 4);
    assert.deepStrictEqual(serialize(item, "infinity"), never);
    assert.strictEqual(deserialize(item, never), "infinity");
    assert.strictEqual(deserialize(item, new Uint8Array(wordSize).fill(0xff)), "infinity");
  });

  //a contract that packs its deadlines into four bytes and widens them for the token it calls
  //  hashes the same word that a message composed with abiDeadline was signed over
  it("writes the word that a four-byte deadline has on a uint256", () => {
    const packed = abiEncodedItem(abiType("uint256", timestampItem({ saturateAs: "infinity" })));
    for (const deadline of ["infinity", new Date("2030-01-01"), new Date("2200-01-01")] as const)
      assert.deepStrictEqual(serialize(item, deadline), serialize(packed, deadline));
  });
});

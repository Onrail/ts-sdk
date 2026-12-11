import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { RoUint8Array } from "@onrail-xyz/utils";
import type { DeriveType, Discriminator, Deserializer, OptionItem,
              DefaultOptionItem, TimestampItem, TimestampConversion } from "../src/index.js";
import { uintItem, bytesItem, arrayItem, packedItem,
         switchItem, codecItem, boolItem, enumItem, nicheItem,
         optionItem, defaultOptionItem, customizableBytes,
         utf8Conversion, timestampItem, timestampConversion,
         serialize, deserialize, buildDiscriminator, buildDeserializer } from "../src/index.js";
import { pinEq, typeOnly } from "./typeAssert.js";

//regression: declared `opts?: O`, an opts variable typed `X | undefined` inferred O = X - the `?`
//  absorbed the undefined - so the item's type claimed X's fields (a fixed value, say) that the
//  runtime item lacked whenever the variable held undefined
describe("an opts record that may be absent", () => {
  it("is rejected, as the item's shape would depend on it", () => {
    const maybeOpts = undefined as { fixed: 3 } | undefined;
    // @ts-expect-error - O's constraint does not admit undefined
    typeOnly(() => uintItem(1, maybeOpts));
    // @ts-expect-error - likewise for a width-or-opts argument
    typeOnly(() => bytesItem(undefined as 4 | undefined));
    const fixed = uintItem(1, { fixed: 3 }), plain = uintItem(1);
    pinEq<DeriveType<typeof fixed>, undefined>(true);
    pinEq<DeriveType<typeof plain>, number>(true);
  });
  it("a spec that may be absent frames the union", () => {
    const framed = customizableBytes({}, undefined as typeof utf8Conversion | undefined);
    pinEq<DeriveType<typeof framed>, string | RoUint8Array>(true);
    assert.deepEqual(deserialize(framed, new Uint8Array([1])), new Uint8Array([1]));
  });
});

//regression: a width that may be undefined was read as absent, so the item claimed the unit
//  width where the runtime took the given one whenever there was one
describe("a width that may be undefined", () => {
  it("types the given width and the unit", () => {
    const maybe8 = undefined as 8 | undefined;
    const flag = boolItem({ size: maybe8 }), declared = boolItem({} as { size?: 8 });
    const wide = boolItem({ size: 8 }), plain = boolItem();
    const which = enumItem([["x", 1]], { size: maybe8 });
    const bit = boolItem.bits({ bits: undefined as 3 | undefined });
    pinEq<typeof flag.size,     1 | 8>(true);
    pinEq<typeof declared.size, 1 | 8>(true);
    pinEq<typeof wide.size,     8>(true);
    pinEq<typeof plain.size,    1>(true);
    pinEq<typeof which.size,    1 | 8>(true);
    pinEq<typeof bit.bits,      1 | 3>(true);
    assert.equal(flag.size, 1);
  });
});

//regression: the opts' type parameter had a default, which tsc chooses only where it has no
//  candidate, and the call's expected type yields one. So O came from the annotation while the
//  call passed no opts:
//    const item: TimestampItem<{ size: 8 }> = timestampItem(); //typechecked; the item has 4 bytes
describe("an argument left out under an annotation", () => {
  const uint8 = { binary: "uint", size: 1 } as const;
  type Uint8 = typeof uint8;

  it("is rejected by the factories whose call without it has a signature of its own", () => {
    typeOnly(() => {
      // @ts-expect-error - the tag is one byte
      const option: OptionItem<Uint8, 4> = optionItem(uint8);
      // @ts-expect-error
      const defaulted: DefaultOptionItem<Uint8, 4> = defaultOptionItem(uint8, 0);
      // @ts-expect-error - the item has four bytes
      const time: TimestampItem<{ size: 8 }> = timestampItem();
      // @ts-expect-error - the conversion has no sentinel
      const never: TimestampConversion<{ saturateAs: "never" }> = timestampConversion();
      // @ts-expect-error - the discriminator yields one index
      const all: Discriminator<true> = buildDiscriminator([uint8]);
      // @ts-expect-error - the deserializer yields the first match
      const matches: Deserializer<readonly [Uint8], true> = buildDeserializer([uint8]);
    });
    const option = optionItem(uint8), wide = optionItem(uint8, 4);
    const time   = timestampItem(),   long = timestampItem({ size: 8 });
    pinEq<typeof option, OptionItem<Uint8>>(true);
    pinEq<typeof wide,   OptionItem<Uint8, 4>>(true);
    pinEq<typeof time,   TimestampItem<{}>>(true);
    pinEq<typeof long,   TimestampItem<{ readonly size: 8 }>>(true);
    pinEq<DeriveType<typeof long>, Date>(true);
    const first = buildDiscriminator([uint8]), all = buildDiscriminator([uint8], true);
    pinEq<typeof first, Discriminator>(true);
    pinEq<typeof all,   Discriminator<true>>(true);
  });

  //these keep a default: their parameter cannot be inferred from the call's expected type
  it("is rejected by the factories that default their parameter", () => {
    const struct = { a: uint8 } as const;
    const rows   = [[0, "x", struct]] as const;
    const fns    = {
      read:   (_: unknown, offset: number) => [0, offset] as const,
      write:  (_: number) => 0,
      sizeOf: () => 0,
    };
    typeOnly(() => {
      // @ts-expect-error
      const a: ReturnType<typeof uintItem<4, { endianness: "little" }>> = uintItem(4);
      // @ts-expect-error
      const b: ReturnType<typeof uintItem.bits<4, { fixed: 3 }>> = uintItem.bits(4);
      // @ts-expect-error
      const c: ReturnType<typeof bytesItem<4>> = bytesItem();
      // @ts-expect-error
      const d: ReturnType<typeof bytesItem<{ layout: Uint8 }>> = bytesItem();
      // @ts-expect-error
      const e: ReturnType<typeof arrayItem<Uint8, 3>> = arrayItem(uint8);
      // @ts-expect-error
      const f: ReturnType<typeof packedItem<typeof struct, 2>> = packedItem(struct);
      // @ts-expect-error
      const g: ReturnType<typeof packedItem.bits<typeof struct, 12>> = packedItem.bits(struct);
      // @ts-expect-error
      const h: ReturnType<typeof switchItem<"t", Uint8, typeof rows, { as: "q" }>> =
        switchItem("t", uint8, rows);
      // @ts-expect-error
      const i: ReturnType<typeof codecItem<number, { minSize: 1 }>> = codecItem(fns);
      // @ts-expect-error
      const j: ReturnType<typeof customizableBytes<{}, Uint8>> = customizableBytes({});
      // @ts-expect-error
      const k: ReturnType<typeof boolItem<4>> = boolItem();
      // @ts-expect-error
      const l: ReturnType<typeof boolItem.bits<3>> = boolItem.bits();
      // @ts-expect-error
      const m: ReturnType<typeof enumItem<readonly [readonly ["a", 0]], 4>> = enumItem([["a", 0]]);
      // @ts-expect-error
      const n: ReturnType<typeof nicheItem<readonly [readonly ["none", 0]], 4>> =
        nicheItem([["none", 0]]);
      // @ts-expect-error - the call returns the bytes
      const o: number = serialize(uint8, 1);
    });
  });
});

//regression: declared `flag?: B`, a flag typed `true | undefined` inferred B = true, and the
//  result claimed every match while the runtime, given undefined, returned the first
describe("a flag that may be undefined", () => {
  it("is rejected", () => {
    const uint8 = { binary: "uint", size: 1 } as const;
    const maybeTrue = undefined as true | undefined;
    // @ts-expect-error - a flag is a boolean
    typeOnly(() => buildDiscriminator([uint8], maybeTrue));
    // @ts-expect-error
    typeOnly(() => buildDeserializer([uint8], maybeTrue));
    // @ts-expect-error
    typeOnly(() => deserialize(uint8, new Uint8Array(1), maybeTrue));
  });
});

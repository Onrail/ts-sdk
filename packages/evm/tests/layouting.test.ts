import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { encodeAbiParameters, decodeAbiParameters, getAddress,
         parseAbi, encodeEventTopics, parseSignature,
         serializeCompactSignature, signatureToCompactSignature } from "viem";
import { hex, bytes, bignum } from "@onrail-xyz/utils";
import type { DeriveType } from "@onrail-xyz/binary-layout";
import { serialize, deserialize,
         calcStaticSize, boolItem, paddingItem } from "@onrail-xyz/binary-layout";
import { keccak256 } from "../src/hashing.js";
import { wordSize, paddedWordLayout, paddedFields,
         addressItem, signatureItem, abiSignatureItem,
         compactSignatureItem, addressConversion, bytesNItem,
         abiBytesItem, mappingSlot, type SigNameOf, sigHashOf,
         selectorOf, selectorIdOf, selectorItem, selectorEnumItem } from "../src/layouting.js";
import { pinEq } from "./typeAssert.js";

describe("paddedWordLayout", () => {
  it("throws on an item wider than a word", () => {
    assert.throws(() => paddedWordLayout(signatureItem)); //65 bytes
  });

  it("throws on a dynamically sized item", () => {
    assert.throws(() => paddedWordLayout({ binary: "bytes" }));
  });

  //a struct field of the generated padding's name was overwritten by it
  it("rejects a field named like the generated padding", () => {
    const layout = { _padding: paddingItem(1), flag: { binary: "uint", size: 1 } } as const;
    assert.throws(() => paddedWordLayout(layout), /not distinct: _padding, _padding, flag/);
  });
});

describe("bytesNItem", () => {
  const tag = Uint8Array.from([1, 2, 3, 4]);

  //regression: a bare 4-byte bytes item on a word was left-padded, which is bytesN's encoding
  //  read backwards - the ABI right-pads it, alone among the static types
  it("right-pads onto its word like the ABI's bytesN, where a bare bytes item is left-padded", () => {
    const viemWord = hex.decode(encodeAbiParameters([{ type: "bytes4" }], ["0x01020304"]));
    assert.deepStrictEqual(serialize(bytesNItem(4), tag), viemWord);
    assert.deepStrictEqual(serialize(paddedWordLayout(bytesNItem(4)), tag), viemWord);
    assert.notDeepStrictEqual(serialize(paddedWordLayout({ binary: "bytes", size: 4 }), tag), viemWord);
  });

  it("reads the bytes back", () => {
    assert.deepStrictEqual(deserialize(bytesNItem(4), serialize(bytesNItem(4), tag)), tag);
  });

  it("spells bytes32 as the plain word", () => {
    const word = new Uint8Array(wordSize).fill(0xab);
    assert.deepStrictEqual(serialize(bytesNItem(32), word), word);
  });

  it("rejects widths outside the ABI's", () => {
    assert.throws(() => bytesNItem(0), /not an ABI type/);
    assert.throws(() => bytesNItem(33), /not an ABI type/);
    //a fractional or NaN width slips past a range check alone
    assert.throws(() => bytesNItem(4.5), /not an ABI type/);
    assert.throws(() => bytesNItem(NaN), /not an ABI type/);
    assert.throws(() => bytesNItem({ binary: "bytes" }), /statically sized/);
    assert.throws(() => bytesNItem(selectorItem("f()")), /surface a value/);
  });

  it("takes an item as the bytes' content, an enum over selectors say", () => {
    const op = bytesNItem(selectorEnumItem(["pause()", "unpause(uint256)"]));
    pinEq<DeriveType<typeof op>, "pause" | "unpause">(true);
    const selector = hex.encode(selectorOf("unpause(uint256)"), true);
    const viemWord = hex.decode(encodeAbiParameters([{ type: "bytes4" }], [selector]));
    assert.deepStrictEqual(serialize(op, "unpause"), viemWord);
    assert.equal(deserialize(op, viemWord), "unpause");
  });
});

describe("abiBytesItem", () => {
  //the length used to be a 256-bit integer turned into a number unchecked
  it("has the ABI's length word as its prefix, a uint32 on a word", () => {
    const item = abiBytesItem();
    const data = Uint8Array.from([1, 2, 3]);
    const encoded = serialize(item, data);
    assert.deepStrictEqual(
      encoded,
      bytes.concat(new Uint8Array(wordSize - 4), Uint8Array.from([0, 0, 0, 3]), data),
    );
    assert.deepStrictEqual(deserialize(item, encoded), data);
    const wide = Uint8Array.from(encoded);
    wide[wordSize - 5] = 1;
    assert.throws(() => deserialize(item, wide), /fixed bytes mismatch at offset 27/);
  });
});

describe("signed word", () => {
  const int8 = paddedWordLayout({ binary: "int", size: 1 });
  const word = (n: bigint) => serialize({ binary: "int", size: wordSize }, n);

  it("encodes and decodes within the declared width", () => {
    assert.deepStrictEqual(serialize(int8, -128), word(-128n));
    assert.strictEqual(deserialize(int8, word(127n)), 127);
  });

  //regression: only encoding was bounded, so a word outside the declared width decoded to a
  //  value the same layout refuses to encode
  it("rejects a word outside the declared width in both directions", () => {
    assert.throws(() => serialize(int8, 128), /does not fit/);
    assert.throws(() => deserialize(int8, word(128n)), /does not fit/);
    assert.throws(() => deserialize(int8, word(-129n)), /does not fit/);
  });
});

describe("paddedFields", () => {
  const alice = "0x1111111111111111111111111111111111111111";
  const layout = paddedFields({
    to: addressItem,
    amount: { binary: "uint", size: 8 },
    flag: boolItem()
  });
  const data = { to: alice, amount: 7n, flag: true } as const;

  it("puts every field on a word of its own, in field order", () => {
    assert.equal(calcStaticSize(layout), 3 * wordSize);
    assert.equal(
      hex.encode(serialize(layout, data), true),
      encodeAbiParameters(
        [{ type: "address" }, { type: "uint64" }, { type: "bool" }],
        [alice, 7n, true],
      ),
    );
  });

  it("reads the fields back", () => {
    assert.deepEqual(deserialize(layout, serialize(layout, data)), data);
  });
});

describe("signature items", () => {
  //r ‖ s ‖ v with distinguishable words; s's top bit clear, as in a canonical (low-s) signature
  const packed = new Uint8Array([
    ...new Uint8Array(32).fill(0x11), ...new Uint8Array(32).fill(0x22), 28,
  ]);

  it("signatureItem is the packed form as is", () => {
    assert.deepStrictEqual(serialize(signatureItem, packed), packed);
  });

  it("abiSignatureItem spreads the packed bytes over the v, r, s words, and folds back", () => {
    const encoded = serialize(abiSignatureItem, packed);
    assert.strictEqual(encoded.length, 3 * wordSize);
    assert.deepStrictEqual(
      encoded,
      hex.decode(encodeAbiParameters(
        [{ type: "uint8" }, { type: "bytes32" }, { type: "bytes32" }],
        [28, hex.encode(packed.subarray(0, 32), true), hex.encode(packed.subarray(32, 64), true)],
      )),
    );
    assert.deepStrictEqual(deserialize(abiSignatureItem, encoded), packed);
  });

  it("compactSignatureItem agrees with viem's EIP-2098 encoding, and folds back", () => {
    for (const v of [27, 28]) {
      const sig = new Uint8Array(packed); sig[64] = v;
      const encoded = serialize(compactSignatureItem, sig);
      assert.strictEqual(encoded.length, 64);
      assert.strictEqual(
        hex.encode(encoded, true),
        serializeCompactSignature(
          signatureToCompactSignature(parseSignature(hex.encode(sig, true))),
        ),
      );
      assert.deepStrictEqual(deserialize(compactSignatureItem, encoded), sig);
    }
  });

  //regression: the parity bit was OR-ed in unchecked, so v=29 folded to 27 and an s with its
  //  top bit set came back with the bit rewritten as the parity
  it("compactSignatureItem rejects a v outside {27, 28} and an s with its top bit set", () => {
    const badV = new Uint8Array(packed); badV[64] = 29;
    assert.throws(() => serialize(compactSignatureItem, badV), /v must be 27 or 28/);
    const highS = new Uint8Array(packed); highS[32] = 0x80;
    assert.throws(() => serialize(compactSignatureItem, highS), /top bit set/);
  });
});

describe("addressItem", () => {
  const lower = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
  const bytes = hex.decode(lower);

  //viem's decoders return the checksummed spelling, so a lowercase one would make the same word
  //  decode to two strings that compare unequal
  it("surfaces the EIP-55 checksummed spelling, as viem does", () => {
    assert.strictEqual(addressConversion.to(bytes), getAddress(lower));
    assert.strictEqual(
      deserialize(addressItem, bytes),
      decodeAbiParameters([{ type: "address" }], encodeAbiParameters([{ type: "address" }],
        [lower as `0x${string}`]))[0],
    );
  });

  it("accepts either spelling on the way in, round-tripping the bytes", () => {
    assert.deepStrictEqual(serialize(addressItem, getAddress(lower)), bytes);
    assert.deepStrictEqual(serialize(addressItem, lower as `0x${string}`), bytes);
  });
});

describe("sigHashOf", () => {
  it("is an event's topic0, and leads with the selector", () => {
    const transfer = "Transfer(address,address,uint256)";
    const [topic0] = encodeEventTopics({ abi: parseAbi([`event ${transfer}`]) });
    assert.equal(hex.encode(sigHashOf(transfer), true), topic0);
    assert.deepStrictEqual(sigHashOf(transfer).subarray(0, 4), selectorOf(transfer));
  });
});

describe("selectorEnumItem", () => {
  it("names each selector by its signature's name", () => {
    const item = selectorEnumItem(["pause()", "unpause(uint256)"]);
    pinEq<DeriveType<typeof item>, "pause" | "unpause">(true);
    const selector = selectorOf("unpause(uint256)");
    assert.deepStrictEqual(serialize(item, "unpause"), selector);
    assert.equal(deserialize(item, selector), "unpause");
    assert.equal(BigInt(selectorIdOf("unpause(uint256)")), bignum.fromBytes(selector));
  });

  //an overload would be two selectors under one name
  it("rejects two signatures of one name", () => {
    assert.throws(() => selectorEnumItem(["f()", "f(uint256)"]), /not distinct/);
  });

  //regression: SigNameOf<string> was never, so a generic caller mapping over its signatures - which
  //  map types as bare strings - got never for every name, and selectorEnumItem's return with it
  it("names a wide signature as a wide string", () => {
    pinEq<SigNameOf<string>, string>(true);
    pinEq<SigNameOf<"f(uint256)" | "g()">, "f" | "g">(true);
    const generic = <const S extends readonly [string, ...string[]]>(sigs: S) =>
      selectorEnumItem(sigs);
    pinEq<DeriveType<ReturnType<typeof generic<["f()", "g(bool)"]>>>, "f" | "g">(true);
  });
});

describe("mappingSlot", () => {
  //the key's JS type selects Solidity's padding; viem's abi encoder is the reference for each
  const slot = 7n;
  const viemSlot = (type: string, key: unknown) =>
    bignum.fromBytes(keccak256(hex.decode(
      encodeAbiParameters([{ type }, { type: "uint256" }], [key, slot])
    )));
  const addr = getAddress("0x000000000000000000000000000000000000dEaD");

  it("pads each value type as Solidity does", () => {
    const deadbeef = Uint8Array.from([0xde, 0xad, 0xbe, 0xef]);
    assert.strictEqual(mappingSlot(42n, slot), viemSlot("uint256", 42n));
    assert.strictEqual(mappingSlot(42, slot), viemSlot("uint8", 42));
    assert.strictEqual(mappingSlot(-1n, slot), viemSlot("int256", -1n));
    assert.strictEqual(mappingSlot(-5n, slot), viemSlot("int8", -5));
    assert.strictEqual(mappingSlot(true, slot), viemSlot("bool", true));
    assert.strictEqual(mappingSlot(addr, slot), viemSlot("address", addr));
    assert.strictEqual(mappingSlot(deadbeef, slot), viemSlot("bytes4", "0xdeadbeef"));
    const word = Uint8Array.from({ length: 32 }, (_, i) => i);
    assert.strictEqual(mappingSlot(word, slot), viemSlot("bytes32", hex.encode(word, true)));
  });

  it("rejects an integer that does not fit a word", () => {
    assert.throws(() => mappingSlot(1n << 256n, slot), /does not fit/);
    assert.throws(() => mappingSlot(-(1n << 255n) - 1n, slot), /does not fit/);
  });

  //regression: any hex string passed for an address, so a hex-spelled bytesN key landed inside
  //  the address slot and hashed to a wrong slot without an error
  it("rejects a string key that is not an address", () => {
    assert.throws(() => mappingSlot("0x1122334455667788", slot), /is an address, got 8 bytes/);
    assert.throws(() => mappingSlot(`0x${"ab".repeat(32)}`, slot), /is an address, got 32 bytes/);
  });
});

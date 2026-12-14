import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AbiParameter, Address, Hex, Log, RpcLog } from "viem";
import { encodeAbiParameters, getAddress, parseAbi,
         encodeEventTopics, encodeErrorResult, encodeFunctionData } from "viem";
import type { RoUint8Array } from "@onrail-xyz/utils";
import { utf8, hex, bytes } from "@onrail-xyz/utils";
import type { DeriveType, Layout, CodecItem } from "@onrail-xyz/binary-layout";
import { serialize, deserialize,
         calcStaticSize, boolItem, switchItem, withCustom } from "@onrail-xyz/binary-layout";
import type { Amount } from "@onrail-xyz/amount";
import { type UsdcKind, Usdc, usdc } from "@onrail-xyz/common";
import { keccak256 } from "../src/hashing.js";
import { wordSize, paddedWordLayout,
         addressItem, abiSignatureItem, uint256Item,
         abiBytesItem, stringItem, selectorLength, selectorOf } from "../src/layouting.js";
import type { AbiParams, AbiTypeValue, AbiTypeOf,
              AbiElementary, AbiArray, AbiEncodedItem, ViemLog } from "../src/abi.js";
import { abiEncodedItem, sigSwitchItem, abiType, abiTuple,
         abiInline, abiArray, abiConverted, signatureOf,
         paramsItem, callItem, sigVariant, indexed, abiFunction,
         abiWith, buildParseError, buildParseEvent, buildParseCall } from "../src/abi.js";
import { abiAmount, abiSignature } from "../src/abiExtensions.js";
import { pinEq, typeOnly } from "./typeAssert.js";

describe("abiEncodedItem", () => {
  const viemEncode = (types: readonly AbiParameter[], values: readonly unknown[]) =>
    hex.decode(encodeAbiParameters(types as any, values as any));
  const roundTrips = (layout: Layout, value: unknown, expected: RoUint8Array) => {
    const item: Layout = abiEncodedItem(layout);
    assert.deepStrictEqual(serialize(item, value), expected);
    assert.deepStrictEqual(deserialize(item, expected), value);
  };
  const raw = { binary: "bytes" } as const;

  //regression: postPadding was previously serialized as empty, so any payload length not
  //  divisible by 32 produced unaligned (i.e. invalid) abi encoding
  for (const len of [0, 1, 31, 32, 33, 64])
    it(`encodes a ${len}-byte payload as viem's abi.encode does, and back`, () => {
      const data = Uint8Array.from({ length: len }, (_, i) => i + 1);
      roundTrips(raw, data, viemEncode([{ type: "bytes" }], [hex.encode(data, true)]));
    });

  //regression: the padding after the payload was dropped without a look, so a truncated
  //  encoding and a nonzero suffix both decoded
  it("rejects missing and nonzero padding", () => {
    const item = abiEncodedItem(raw);
    const canonical = serialize(item, Uint8Array.from([1]));
    assert.strictEqual(canonical.length, 96);
    assert.throws(() => deserialize(item, canonical.subarray(0, 65)), /overrun/);
    const dirty = Uint8Array.from(canonical);
    dirty[95] = 1;
    assert.throws(() => deserialize(item, dirty), /nonzero padding/);
  });

  //an offset or a length used to be read as a 256-bit integer and written from one, which took
  //  about as long as the rest of encoding a value with many dynamic members
  it("rejects an offset or a length beyond four bytes or beyond the encoding", () => {
    const item = abiEncodedItem(raw);
    const canonical = serialize(item, Uint8Array.from([1]));
    const wide = Uint8Array.from(canonical);
    wide[32] = 1;
    assert.throws(() => deserialize(item, wide), /offset or length at 32 exceeds 4 bytes/);
    const long = Uint8Array.from(canonical);
    long[63] = 97;
    assert.throws(() => deserialize(item, long), /97 at 32 exceeds the 96 bytes encoded/);
  });

  //the packed format's prefix is the packed format's: the ABI's length word replaces it
  it("carries a length-prefixed item as bytes, its prefix giving way to the length word", () => {
    const inner = {
      a: { binary: "uint",  size: 8 },
      b: { binary: "bytes", size: 3 },
    } as const;
    const value = { a: 42n, b: Uint8Array.from([1, 2, 3]) };
    roundTrips({ binary: "bytes", size: { binary: "uint", size: 2 }, layout: inner }, value,
      viemEncode([{ type: "bytes" }], [hex.encode(serialize(inner, value), true)]));
  });

  it("carries a statically sized item without a prefix on its own words", () => {
    const pair = { binary: "bytes", layout: { a: uint256Item, b: uint256Item } } as const;
    roundTrips(pair, { a: 1n, b: 2n },
      viemEncode([{ type: "uint256" }, { type: "uint256" }], [1n, 2n]));
  });

  //regression: only a length on the wire made a leaf `bytes`, so content of a static size could
  //  say it nowhere but in a top-level param, whose type string was sniffed for it
  it("carries content of a static size as bytes under abiBytesItem, at any depth", () => {
    const pair = { a: uint256Item, b: uint256Item } as const;
    const body = abiBytesItem({ layout: pair });
    const blob = abiBytesItem();
    pinEq<DeriveType<typeof body>, DeriveType<typeof pair>>(true);
    pinEq<DeriveType<typeof blob>, RoUint8Array>(true);
    const value = { a: 1n, b: 2n };
    const packed = hex.encode(serialize(pair, value), true);
    roundTrips(body, value, viemEncode([{ type: "bytes" }], [packed]));
    roundTrips(blob, hex.decode("c0ffee"), viemEncode([{ type: "bytes" }], ["0xc0ffee"]));
    roundTrips(
      { id: uint256Item, entries: { binary: "array", layout: { body, n: uint256Item } } },
      { id: 7n, entries: [{ body: value, n: 3n }] },
      viemEncode(
        [{ type: "uint256" },
         { type: "tuple[]", components: [{ type: "bytes" }, { type: "uint256" }] }],
        [7n, [[packed, 3n]]],
      ),
    );
  });

  for (const text of ["", "USD Coin", "ü".repeat(20)])
    it(`encodes the string ${JSON.stringify(text)} as viem does, and back`, () => {
      pinEq<DeriveType<AbiEncodedItem<typeof stringItem>>, string>(true);
      roundTrips(stringItem, text, viemEncode([{ type: "string" }], [text]));
    });

  it("lays out several dynamic members, each tail after the last", () => {
    const layout = { note: stringItem, count: uint256Item, data: raw, more: raw } as const;
    const value = { note: "ü ".repeat(20), count: 7n, data: hex.decode("c0ffee"), more: new Uint8Array() };
    pinEq<DeriveType<AbiEncodedItem<typeof layout>>, DeriveType<typeof layout>>(true);
    roundTrips(layout, value, viemEncode(
      [{ type: "string" }, { type: "uint256" }, { type: "bytes" }, { type: "bytes" }],
      [value.note, value.count, "0xc0ffee", "0x"],
    ));
  });

  it("reads structs as tuples and arrays as lists, nested to any depth", () => {
    const entry = { data: raw, who: addressItem } as const;
    const layout = {
      id:      uint256Item,
      entries: { binary: "array", layout: entry },
      names:   { binary: "array", length: 2, layout: stringItem },
      small:   { binary: "array", length: 3, layout: { binary: "int", size: 1 } },
      pair:    { x: { binary: "uint", size: 2 }, y: addressItem },
    } as const;
    const who = getAddress("0x00000000000000000000000000000000000000ab");
    const value = {
      id:      1n,
      entries: [{ data: hex.decode("01"), who }, { data: new Uint8Array(40).fill(2), who }],
      names:   ["a", "bc"] as const,
      small:   [-1, 0, 127],
      pair:    { x: 515, y: who },
    };
    roundTrips(layout, value, viemEncode(
      [{ type: "uint256" },
       { type: "tuple[]", components: [{ type: "bytes" }, { type: "address" }] },
       { type: "string[2]" },
       { type: "int8[3]" },
       { type: "tuple", components: [{ type: "uint16" }, { type: "address" }] }],
      [value.id, value.entries.map(e => [hex.encode(e.data, true), e.who]), value.names,
       value.small, [value.pair.x, value.pair.y]],
    ));
  });

  //regression: a little-endian uint kept its byte order inside its word, while an int, rebuilt
  //  at word width for its sign, lost it
  it("encodes an integer or a packed word big-endian, whatever order it declares", () => {
    for (const binary of ["uint", "int"] as const) {
      roundTrips({ binary, size: 2,  endianness: "little" }, 0x0102,
        viemEncode([{ type: `${binary}16` }], [0x0102]));
      roundTrips({ binary, size: 32, endianness: "little" }, 0x0102n,
        viemEncode([{ type: `${binary}256` }], [0x0102n]));
    }
    const byte = { binary: "uint", bits: 8 } as const;
    roundTrips({ binary: "packed", size: 2, endianness: "little", layout: { hi: byte, lo: byte } },
      { hi: 1, lo: 2 }, viemEncode([{ type: "uint16" }], [0x0102]));
  });

  //without a type a bytes item over a struct is the struct, so its integer is the ABI's to order;
  //  under a word type the struct is content, and keeps the order it declares
  it("leaves the byte order of a word's content alone", () => {
    const content = { n: { binary: "uint", size: 4, endianness: "little" } } as const;
    const layout  = { binary: "bytes", size: 4, layout: content } as const;
    const item: Layout = abiEncodedItem(abiType("uint32", layout));
    const expected = viemEncode([{ type: "uint32" }], [0x04030201]);
    assert.deepStrictEqual(serialize(item, { n: 0x01020304 }), expected);
    assert.deepStrictEqual(deserialize(item, expected), { n: 0x01020304 });
    roundTrips(layout, { n: 0x01020304 }, viemEncode([{ type: "uint32" }], [0x01020304]));
  });

  //regression: a fixed item encoded at whole words and under a length prefix, while a sub-word
  //  one and a fixed array threw
  it("encodes a fixed item as its type, at the constant", () => {
    const layout = {
      version: { binary: "uint",  size: 1, fixed: 3 },
      floor:   { binary: "int",   size: 2, fixed: -2, as: "floor" },
      magic:   { binary: "bytes", size: wordSize, fixed: new Uint8Array(wordSize).fill(0xab) },
      route:   { binary: "array", layout: { binary: "uint", size: 2 }, fixed: [1, 2] },
      pair:    { binary: "array", length: 2, layout: { binary: "uint", size: 2 }, fixed: [1, 2] },
      note:    { binary: "bytes", fixed: new Uint8Array() },
      label:   { ...stringItem, fixed: utf8.encode("hi") },
      n:       uint256Item,
    } as const;
    const value = { floor: "floor", label: "hi", n: 7n } as const;
    roundTrips(layout, value, viemEncode(
      [{ type: "uint8" }, { type: "int16" }, { type: "bytes32" }, { type: "uint16[]" },
       { type: "uint16[2]" }, { type: "bytes" }, { type: "string" }, { type: "uint256" }],
      [3, -2, hex.encode(layout.magic.fixed, true), [1, 2], [1, 2], "0x", "hi", 7n],
    ));
    const other = { ...layout, version: { binary: "uint", size: 1, fixed: 4 } } as const;
    assert.throws(
      () => deserialize(abiEncodedItem(layout), serialize(abiEncodedItem(other), value)),
      /abi: expected 0x0+3 at 0, got 0x0+4/,
    );
  });

  it("rejects a static leaf wider than a word that is not whole words", () => {
    assert.throws(() => abiEncodedItem({ binary: "bytes", size: 35 }), /35 bytes fills no whole/);
    roundTrips({ binary: "bytes", size: 13 }, new Uint8Array(13).fill(0xab),
      viemEncode([{ type: "uint104" }], [BigInt("0x" + "ab".repeat(13))]));
  });

  //a padded item is a struct of padding and value: one word under its type, and without one a
  //  tuple of the two, the padding a `bytes` of its own
  it("states a static encoding's size, and reads an already padded item as its type says", () => {
    const layout = { who: addressItem, padded: paddedWordLayout(addressItem), sig: abiSignatureItem };
    const types  = "address,address,(uint8,bytes32,bytes32)";
    assert.strictEqual(calcStaticSize(abiEncodedItem(abiType(types, layout))), 5 * wordSize);
    assert.notStrictEqual(calcStaticSize(abiEncodedItem(layout)), 5 * wordSize);
    assert.strictEqual(calcStaticSize(abiEncodedItem({ data: raw })), null);
  });

  it("bounds a dynamic encoding's size from below, and from above where it is constant", () => {
    const bounds = ({ minSize, maxSize }: CodecItem) => [minSize, maxSize];
    const list = { binary: "array", layout: uint256Item } as const;
    assert.deepStrictEqual(bounds(abiEncodedItem({ data: raw })), [2 * wordSize, Infinity]);
    assert.deepStrictEqual(
      bounds(abiEncodedItem({ n: uint256Item, list })),
      [3 * wordSize, Infinity],
    );
    assert.deepStrictEqual(
      bounds(abiEncodedItem({ pair: { binary: "array", length: 2, layout: raw } })),
      [5 * wordSize, Infinity],
    );
    //an offset, a length and a word of content, whatever the value
    const constant = abiEncodedItem(abiBytesItem({ layout: { a: { binary: "uint", size: 5 } } }));
    assert.deepStrictEqual(bounds(constant), [3 * wordSize, 3 * wordSize]);
    assert.strictEqual(serialize(constant, { a: 1 }).length, 3 * wordSize);
  });

  //a reading that accepted any offset would decode two encodings to one value, so the value's
  //  encoding would not give back the bytes it came from
  it("rejects a tail where it does not canonically sit", () => {
    const item = abiEncodedItem({ a: raw, b: raw });
    const encoded = serialize(item, { a: hex.decode("01"), b: hex.decode("02") });
    const moved = Uint8Array.from(encoded);
    moved[wordSize - 1] = 0x60; //a's offset, past the head
    assert.throws(() => deserialize(item, moved), /canonically sits at 64/);
  });
});

describe("paramsItem", () => {
  it("takes any number of dynamic params anywhere in the list", () => {
    const item = paramsItem({
      name: "string", count: abiType("uint256", uint256Item), data: "bytes",
    });
    const value = { name: "USD Coin", count: 7n, data: hex.decode("c0ffee") };
    pinEq<DeriveType<typeof item>,
          { readonly name: string, readonly count: bigint, readonly data: RoUint8Array }>(true);
    const encoded = hex.decode(encodeAbiParameters(
      [{ type: "string" }, { type: "uint256" }, { type: "bytes" }],
      [value.name, value.count, "0xc0ffee"],
    ));
    assert.deepStrictEqual(serialize(item, value), encoded);
    assert.deepStrictEqual(deserialize(item, encoded), value);
  });

  it("encodes the params in the order the record names them", () => {
    const params = { b: abiType("uint256", uint256Item), a: abiType("bool", boolItem()) } as const;
    assert.deepStrictEqual(
      serialize(paramsItem(params), { a: true, b: 7n }),
      hex.decode(encodeAbiParameters([{ type: "uint256" }, { type: "bool" }], [7n, true])),
    );
  });
});

describe("sigSwitchItem", () => {
  const unauthorized = "Unauthorized()";
  const invalidNonce = "InvalidNonce(address,uint256)";
  const errorItem = sigSwitchItem(selectorLength, "error")([
    sigVariant("Unauthorized", {}),
    sigVariant("InvalidNonce", { sender: "address", provided: "uint256" }),
  ]);

  const sender = "0x0000000000000000000000000000000000000042" as const;

  it("encodes the selector as the id and abi-pads the params", () => {
    const encoded = serialize(errorItem, { error: "InvalidNonce", sender, provided: 7n });
    assert.deepStrictEqual(
      encoded,
      hex.decode(
        hex.encode(selectorOf(invalidNonce)) +
        sender.slice(2).padStart(2 * wordSize, "0") +
        (7).toString(16).padStart(2 * wordSize, "0"),
      ),
    );
    assert.deepStrictEqual(deserialize(errorItem, encoded), {
      error: "InvalidNonce", sender, provided: 7n,
    });
  });

  it("bounds its size by its smallest and its largest variant", () => {
    assert.deepStrictEqual(
      [errorItem.minSize, errorItem.maxSize],
      [selectorLength, selectorLength + 2 * wordSize],
    );
    const open = sigSwitchItem(selectorLength, "error")([
      sigVariant("InvalidNonce", { sender: "address", provided: "uint256" }),
      sigVariant("Failed",       { reason: "string" }),
    ]);
    assert.deepStrictEqual(
      [open.minSize, open.maxSize],
      [selectorLength + 2 * wordSize, Infinity],
    );
  });

  it("round-trips a paramless variant to its bare selector", () => {
    const encoded = serialize(errorItem, { error: "Unauthorized" });
    assert.deepStrictEqual(encoded, selectorOf(unauthorized));
    assert.deepStrictEqual(deserialize(errorItem, encoded), { error: "Unauthorized" });
  });

  it("switches on a full-word id, letting events keep their untruncated topic0", () => {
    const transferred = "AdminTransferred(address)";
    const eventItem = sigSwitchItem(wordSize, "event")([
      sigVariant("AdminTransferred", { newAdmin: "address" }),
    ]);
    const encoded = serialize(eventItem, { event: "AdminTransferred", newAdmin: sender });

    assert.deepStrictEqual(encoded.subarray(0, wordSize), keccak256(utf8.encode(transferred)));
    assert.deepStrictEqual(deserialize(eventItem, encoded), {
      event: "AdminTransferred", newAdmin: sender,
    });
  });

  //a function's selector is such an id too, so a switch over functions reads calldata
  it("switches on a function's selector, reading calldata", () => {
    const callsItem = sigSwitchItem(selectorLength, "function")([
      sigVariant("transfer", { to: "address", value: "uint256" }),
      sigVariant("approve",  { spender: "address", value: "uint256" }),
    ]);
    const abi      = parseAbi(["function transfer(address to, uint256 value)"]);
    const calldata = hex.decode(
      encodeFunctionData({ abi, functionName: "transfer", args: [sender, 7n] }));
    const parsed   = deserialize(callsItem, calldata);
    pinEq<typeof parsed["function"], "transfer" | "approve">(true);
    assert.deepStrictEqual(parsed, { function: "transfer", to: sender, value: 7n });
    assert.deepStrictEqual(serialize(callsItem, parsed), calldata);
  });

  it("rejects a prefix wider than the hash", () => {
    assert.throws(() => sigSwitchItem(33, "error")([sigVariant("Unauthorized", {})]));
  });

  it("encodes dynamic params behind the id", () => {
    const item = sigSwitchItem(selectorLength, "error")([
      sigVariant("Failed", { reason: "bytes", code: "uint256" }),
    ]);
    const value = { error: "Failed", reason: Uint8Array.from([0xc0, 0xff, 0xee]), code: 7n } as const;
    const encoded = serialize(item, value);
    assert.deepStrictEqual(
      encoded.subarray(selectorLength),
      hex.decode(encodeAbiParameters([{ type: "bytes" }, { type: "uint256" }], ["0xc0ffee", 7n])),
    );
    assert.deepStrictEqual(deserialize(item, encoded), value);
  });

  it("carries a dynamic param under a conversion", () => {
    const reason = abiConverted("bytes", {
      to:   (raw: RoUint8Array) => hex.encode(raw),
      from: (text: string) => hex.decode(text),
    });
    const item = sigSwitchItem(selectorLength, "error")([sigVariant("Failed", { reason })]);
    const encoded = serialize(item, { error: "Failed", reason: "c0ffee" });
    assert.deepStrictEqual(
      encoded.subarray(selectorLength),
      hex.decode(encodeAbiParameters([{ type: "bytes" }], ["0xc0ffee"])),
    );
    assert.deepStrictEqual(deserialize(item, encoded), { error: "Failed", reason: "c0ffee" });
  });

  //the tag names the variant to encode, so overloads sharing a key could not be told apart
  it("rejects two variants of one name", () => {
    assert.throws(
      () => sigSwitchItem(selectorLength, "error")([
        sigVariant("Failed", {}), sigVariant("Failed", { code: "uint256" }),
      ]),
      /not distinct/,
    );
  });

  it("takes an overload under a key of its own", () => {
    const item = sigSwitchItem(selectorLength, "error")([
      sigVariant("Failed", {}),
      sigVariant(["FailedWithCode", "Failed"], { code: "uint256" }),
    ]);
    const encoded = serialize(item, { error: "FailedWithCode", code: 7n });
    assert.deepStrictEqual(encoded.subarray(0, selectorLength), selectorOf("Failed(uint256)"));
    const decoded = deserialize(item, encoded);
    pinEq<typeof decoded["error"], "Failed" | "FailedWithCode">(true);
    assert.deepStrictEqual(decoded, { error: "FailedWithCode", code: 7n });
    assert.deepStrictEqual(deserialize(item, selectorOf("Failed()")), { error: "Failed" });
  });

  //a signature has one id, whatever it is keyed as
  it("rejects two variants of one signature", () => {
    assert.throws(
      () => sigSwitchItem(selectorLength, "error")([
        sigVariant("Failed", {}), sigVariant(["Other", "Failed"], {}),
      ]),
      /not distinct/,
    );
  });

  //regression: a variant's body was an opaque item, so the collision surfaced only when a value
  //  was read back, and writing one failed on the tag's string as the param's number
  it("rejects a param that would shadow the tag", () => {
    const errors = sigSwitchItem(selectorLength, "error");
    assert.throws(() => errors([sigVariant("Failed", { error: "uint256" })]),
      /Failed: a param named 'error' collides with the tag/);
    //an omitted param surfaces nothing to collide with
    const quiet = errors([
      sigVariant("Failed", { error: abiType("uint8", { binary: "uint", size: 1, fixed: 1 }) }),
    ]);
    assert.deepStrictEqual(deserialize(quiet, serialize(quiet, { error: "Failed" })),
      { error: "Failed" });
  });
});

describe("sigVariant", () => {
  it("holds the name and the types its params' names stand for", () => {
    const [name, params] = sigVariant("Moved", {
      who:  "address",
      by:   abiType("uint256", uint256Item),
      done: "bool",
    });
    pinEq<typeof name, "Moved">(true);
    assert.equal(name, "Moved");
    assert.equal(signatureOf(name, params), "Moved(address,uint256,bool)");
    const who = getAddress("0x00000000000000000000000000000000000000ab");
    assert.deepStrictEqual(
      serialize(paramsItem(params), { who, by: 7n, done: true }),
      hex.decode(encodeAbiParameters(
        [{ type: "address" }, { type: "uint256" }, { type: "bool" }], [who, 7n, true])),
    );
  });

  it("keeps an overload's key before its name, as a row does", () => {
    const [name] = sigVariant(["TransferWithData", "Transfer"], { to: "address", data: "bytes" });
    pinEq<typeof name, readonly ["TransferWithData", "Transfer"]>(true);
    assert.deepStrictEqual(name, ["TransferWithData", "Transfer"]);
  });
});

describe("abiType", () => {
  it("holds the type string, its shape and the layout, and surfaces the layout's type", () => {
    const wad = abiType("uint256", uint256Item);
    pinEq<AbiTypeValue<typeof wad>, bigint>(true);
    assert.deepEqual(wad, {
      type:   "uint256",
      shape:  { kind: "word", spelling: "uint256", padded: "left" },
      layout: uint256Item,
    });
  });

  //the array lengths were read with Number, so `uint256[01]` made a type whose signature no
  //  contract has, and a missing type was read as an empty list of types
  it("rejects a type string that spells no Solidity type", () => {
    const making = (type: string) => () => abiType(type, uint256Item);
    for (const type of ["uint7", "address payable", " uint256", "(uint256", "uint256[2"])
      assert.throws(making(type), /is not an elementary type/, type);

    for (const type of ["uint256[01]", "uint256[ 2]", "uint256[0x2]", "uint256[1e1]",
                        "uint256[-1]", "uint256[1.5]", "uint256[n]", "uint256[]]", "uint256]"])
      assert.throws(making(type), /an array's length is written in decimal digits alone/, type);

    for (const type of ["", "(uint256,)", "uint256,,uint256", "[]", "[2]"])
      assert.throws(making(type), /is missing a type/, type);
  });

  it("keeps its type literal inside a contextually typed record", () => {
    const [, params] = sigVariant("Flagged", { who: "address", flag: abiType("bool", boolItem()) });
    pinEq<[typeof params["who"]["type"], typeof params["flag"]["type"]], ["address", "bool"]>(true);
  });
});

describe("the name of an elementary type", () => {
  it("stands for the type over its default layout", () => {
    pinEq<AbiTypeValue<"uint48">,  number      >(true);
    pinEq<AbiTypeValue<"uint56">,  bigint      >(true);
    pinEq<AbiTypeValue<"uint256">, bigint      >(true);
    pinEq<AbiTypeValue<"int32">,   number      >(true);
    pinEq<AbiTypeValue<"int256">,  bigint      >(true);
    pinEq<AbiTypeValue<"address">, Address     >(true);
    pinEq<AbiTypeValue<"bool">,    boolean     >(true);
    pinEq<AbiTypeValue<"bytes4">,  RoUint8Array>(true);
    pinEq<AbiTypeValue<"bytes">,   RoUint8Array>(true);
    pinEq<AbiTypeValue<"string">,  string      >(true);

    const types = ["uint48", "uint256", "int32", "int256", "address", "bool", "bytes4", "bytes",
                   "string"] as const;
    const params = {
      a: "uint48", b: "uint256", c: "int32", d: "int256", e: "address", f: "bool", g: "bytes4",
      h: "bytes",  i: "string",
    } as const;
    const who = getAddress("0x" + "ab".repeat(20));
    const tag = hex.decode("80ac58cd");
    assert.equal(signatureOf("f", params), `f(${types.join(",")})`);
    assert.deepStrictEqual(
      serialize(paramsItem(params), {
        a: 2 ** 48 - 1, b: 2n ** 256n - 1n, c: -2, d: -(2n ** 255n), e: who, f: true, g: tag,
        h: tag, i: "hi",
      }),
      hex.decode(encodeAbiParameters(
        types.map(type => ({ type })),
        [2 ** 48 - 1, 2n ** 256n - 1n, -2, -(2n ** 255n), who, true, hex.encode(tag, true),
         hex.encode(tag, true), "hi"],
      )),
    );
  });

  it("is taken wherever a type is", () => {
    const owners  = abiArray("address", 2);
    const pair    = abiTuple({ who: "address", tag: "bytes4" });
    const percent = abiConverted("uint8", { to: (raw: number) => raw / 100, from: Math.round });
    const topic   = indexed("string");
    pinEq<typeof owners["type"], "address[2]">(true);
    pinEq<AbiTypeValue<typeof owners>,  readonly [Address, Address]>(true);
    pinEq<AbiTypeValue<typeof pair>,    { readonly who: Address; readonly tag: RoUint8Array }>(true);
    pinEq<AbiTypeValue<typeof percent>, number      >(true);
    pinEq<AbiTypeValue<typeof topic>,   string      >(true);
    assert.deepEqual(owners,  abiArray(abiType("address", addressItem), 2));
    assert.deepEqual(pair,    abiTuple({ who: abiType("address", addressItem),
                                          tag: abiType("bytes4", { binary: "bytes", size: 4 }) }));
    assert.deepEqual(topic,   indexed(abiType("string", stringItem)));
    assert.equal(percent.type, "uint8");

    const output = abiEncodedItem("uint8");
    pinEq<DeriveType<typeof output>, number>(true);
    assert.deepStrictEqual(serialize(output, 18), word("12"));

    //a name is resolved where it is written, so a row holds types
    const [, params, decimals] = abiFunction("decimals", { owner: "address" }, "uint8");
    pinEq<[typeof params["owner"], typeof decimals], [AbiElementary<"address">, AbiElementary<"uint8">]>(true);
    assert.deepEqual(params.owner, abiType("address", addressItem));
    assert.deepEqual(decimals, abiType("uint8", { binary: "uint", size: 1 }));
  });

  //`indexed` once changed the type itself: an indexed `string` had its hash's layout under the
  //  type string `string`, so a tuple, an array and a call said `string` and encoded a word, and
  //  every params record wrote its indexed params first
  it("is the same type under an indexed mark, which only the event parser reads", () => {
    const name = indexed("string");
    const to   = indexed("address");
    assert.deepEqual(name, { ...abiType("string", stringItem), indexed: true });
    assert.deepEqual(abiTuple({ name }), abiTuple({ name: "string" }));
    assert.deepEqual(abiArray(name),     abiArray("string"));
    const lower = { to: (address: string) => address.toLowerCase(), from: getAddress };
    const lowered = abiConverted(to, lower);
    pinEq<typeof lowered, ReturnType<typeof abiConverted<"address", string>>>(true);
    assert.equal("indexed" in lowered, false);

    const marked = callItem("pay", { amount: "uint256", to, name });
    const bare   = callItem("pay", { amount: "uint256", to: "address", name: "string" });
    pinEq<typeof marked, typeof bare>(true);
    const value  = { amount: 7n, to: getAddress("0x" + "ab".repeat(20)), name: "x" };
    assert.deepStrictEqual(serialize(marked, value), serialize(bare, value));

    const error = sigSwitchItem(selectorLength, "error");
    assert.deepStrictEqual(
      serialize(error([sigVariant("Paid", { amount: "uint256", to, name })]),
                { error: "Paid", ...value }),
      serialize(error([sigVariant("Paid", { amount: "uint256", to: "address", name: "string" })]),
                { error: "Paid", ...value }),
    );
  });

  it("is rejected if it names no elementary type", () => {
    //@ts-expect-error a typo
    typeOnly(() => paramsItem({ owner: "adress" }));
    //@ts-expect-error a tuple is built, not named
    typeOnly(() => paramsItem({ owner: "(address)" }));
    //@ts-expect-error the ABI has no uint for 12 bits, and no bytes33
    typeOnly(() => paramsItem({ a: "uint12", b: "bytes33" }));
    const untyped = (type: string) => () => paramsItem({ a: type as "address" });
    for (const type of ["adress", "(address)", "uint12", "uint264", "uint08", "uint",
                        "bytes33", "bytes0", "address,bool", "toString"])
      assert.throws(untyped(type), new RegExp(`is not an elementary type`), type);
  });
});

describe("the name of an array", () => {
  const usdcAmount = abiAmount("uint256", Usdc);
  const onrail     = abiWith({ usdc: usdcAmount });

  it("is its element's name and its dimensions", () => {
    const names = { owners: "address[]", grid: "uint8[2][]" } as const;
    const [, params] = abiFunction("f", names);
    pinEq<typeof params, {
      readonly owners: AbiArray<AbiElementary<"address">, undefined>;
      readonly grid:   AbiArray<AbiArray<AbiElementary<"uint8">, 2>, undefined>;
    }>(true);
    pinEq<AbiTypeValue<"uint8[2][]">, readonly (readonly [number, number])[]>(true);
    assert.deepEqual(params, { owners: abiArray("address"), grid: abiArray(abiArray("uint8", 2)) });
    assert.equal(signatureOf("f", names), "f(address[],uint8[2][])");
  });

  //`T[2][3]` is three of `T[2]`
  it("wraps the element in its dimensions from the left", () => {
    const item = paramsItem({ grid: "uint8[2][3]" });
    type Pair = readonly [number, number];
    pinEq<DeriveType<typeof item>, { readonly grid: readonly [Pair, Pair, Pair] }>(true);
    const grid = [[1, 2], [3, 4], [5, 6]] as const;
    assert.deepStrictEqual(
      serialize(item, { grid }),
      hex.decode(encodeAbiParameters([{ type: "uint8[2][3]" }], [grid])),
    );
  });

  it("takes a vocabulary's name for its element", () => {
    const [, params, output] = onrail.abiFunction("pay", { amounts: "usdc[2]" }, "usdc[]");
    pinEq<typeof params["amounts"], AbiArray<typeof usdcAmount, 2>>(true);
    pinEq<typeof output, AbiArray<typeof usdcAmount, undefined>>(true);
    pinEq<AbiTypeValue<"usdc[]", { usdc: typeof usdcAmount }>, readonly Amount<UsdcKind>[]>(true);
    assert.deepEqual(params.amounts, abiArray(usdcAmount, 2));
    assert.deepEqual(output, abiArray(usdcAmount));
    assert.equal(onrail.signatureOf("pay", { amounts: "usdc[2]" }), "pay(uint256[2])");
    assert.deepStrictEqual(
      serialize(onrail.abiEncodedItem("usdc[]"), [usdc(1), usdc(2)]),
      serialize(abiEncodedItem(abiArray(usdcAmount)), [usdc(1), usdc(2)]),
    );
  });

  it("gives way to a name of the vocabulary's that is spelled the same", () => {
    const owners = abiConverted(abiArray("address"), {
      to:   (list: readonly Address[]) => new Set(list),
      from: (set: Set<Address>) => [...set],
    });
    const [, params] = abiWith({ "address[]": owners }).abiFunction("f", { owners: "address[]" });
    pinEq<typeof params["owners"], typeof owners>(true);
    assert.equal(params.owners, owners);
  });

  it("is rejected if its element has no name or its dimensions are malformed", () => {
    //@ts-expect-error a typo in the element's name
    typeOnly(() => paramsItem({ owners: "adress[]" }));
    //@ts-expect-error the dimension is not closed
    typeOnly(() => paramsItem({ owners: "address[2" }));
    //@ts-expect-error a tuple is built, not named, as an element too
    typeOnly(() => paramsItem({ owners: "(address)[]" }));

    //the type of a name does not look into the dimensions; the type it resolves to does
    type Malformed = "uint256[01]" | "uint256[ 2]" | "uint256[-1]" | "uint256[1.5]" | "uint256[x]"
                   | "uint256[2]]" | "uint256[2]x[3]";
    pinEq<AbiTypeOf<Malformed, {}>, never>(true);
    pinEq<AbiTypeOf<"uint256[0]", {}>, AbiArray<AbiElementary<"uint256">, 0>>(true);

    const untyped = (type: string) => () => paramsItem({ a: type as "address" });
    for (const type of ["adress[]", "(address)[]", "[]", "address[2", "address]"])
      assert.throws(untyped(type), /is not an elementary type/, type);
    for (const type of ["uint256[01]", "uint256[ 2]", "uint256[-1]", "uint256[1.5]", "uint256[x]",
                        "uint256[2]]", "uint256[2]x[3]"])
      assert.throws(untyped(type), /an array's length is written in decimal digits alone/, type);
  });
});

describe("abiWith", () => {
  const usdcAmount = abiAmount("uint256", Usdc, 8);
  const identity   = abiTuple({ firstName: "string", lastName: "string" });
  const onrail     = abiWith({ usdc: usdcAmount, identity });
  const who        = getAddress("0x" + "ab".repeat(20));

  it("gives the vocabulary's names to every function that takes a type", () => {
    const row = onrail.abiFunction("pay", { to: "address", amount: "usdc", by: "identity" }, "usdc");
    const [, params, output] = row;
    pinEq<[typeof params["amount"], typeof params["by"], typeof output],
          [typeof usdcAmount, typeof identity, typeof usdcAmount]>(true);
    assert.equal(params.amount, usdcAmount);
    assert.equal(output, usdcAmount);

    const amounts = onrail.abiArray("usdc", 2);
    const batch   = onrail.abiTuple({ payer: "identity", amounts, to: "address[]" });
    const boxed   = onrail.abiConverted("usdc", {
      to:   (amount: Amount<UsdcKind>) => ({ amount }),
      from: ({ amount }: { amount: Amount<UsdcKind> }) => amount,
    });
    pinEq<AbiTypeValue<typeof amounts>, readonly [Amount<UsdcKind>, Amount<UsdcKind>]>(true);
    pinEq<AbiTypeValue<typeof boxed>, { amount: Amount<UsdcKind> }>(true);
    pinEq<AbiTypeValue<"usdc", { usdc: typeof usdcAmount }>, Amount<UsdcKind>>(true);
    assert.equal(batch.type, "((string,string),uint256[2],address[])");
    assert.equal(onrail.signatureOf("pay", { amount: "usdc", by: "identity", to: "address[]" }),
                 "pay(uint256,(string,string),address[])");
    assert.deepEqual(onrail.indexed("usdc"), indexed(usdcAmount));

    const paid = onrail.sigVariant("Paid", { by: onrail.indexed("identity"), amount: "usdc" });
    assert.equal(signatureOf(...paid), "Paid((string,string),uint256)");

    const value = { to: who, amount: usdc(5), cc: [who] };
    const names = { to: "address", amount: "usdc", cc: "address[]" } as const;
    const types = { to: "address", amount: usdcAmount, cc: abiArray("address") } as const;
    const item  = onrail.paramsItem(names);
    pinEq<DeriveType<typeof item>,
          { readonly to: Address; readonly amount: Amount<UsdcKind>; readonly cc: readonly Address[] }
    >(true);
    assert.deepStrictEqual(
      serialize(onrail.callItem("pay", names), value),
      serialize(callItem("pay", types), value),
    );
    assert.deepStrictEqual(
      serialize(onrail.abiEncodedItem("usdc"), usdc(7)),
      serialize(abiEncodedItem(usdcAmount), usdc(7)),
    );
  });

  it("lets a name of the vocabulary's replace an elementary type's layout", () => {
    const flags = abiWith({ bool: abiType("bool", { binary: "uint", size: 1 }) });
    const item  = flags.paramsItem({ flag: "bool" });
    pinEq<DeriveType<typeof item>, { readonly flag: number }>(true);
    assert.deepStrictEqual(serialize(item, { flag: 1 }), word("01"));
  });

  it("rejects a name that neither the vocabulary nor the ABI has", () => {
    //@ts-expect-error a typo
    typeOnly(() => onrail.abiFunction("f", { amount: "usdcc" }));
    //@ts-expect-error the functions without a vocabulary know elementary names only
    typeOnly(() => abiFunction("f", { amount: "usdc" }));
    assert.throws(() => onrail.paramsItem({ a: "usdcc" as "usdc" }), /usdcc is not an elementary type/);
    assert.throws(() => paramsItem({ a: "usdc" as "address" }), /usdc is not an elementary type/);
  });
});

const word = (body: string) => hex.decode(body.padStart(2 * wordSize, "0"));
const ownerBytes = "0x00000000000000000000000000000000000000ab" as const;
//addressItem surfaces the EIP-55 spelling, so the expectation is derived rather than typed
const owner = getAddress(ownerBytes);

describe("buildParseError", () => {
  const invalidNonce = "InvalidNonce(address,uint256)";
  const parse = buildParseError([
    sigVariant("Unauthorized", {}),
    sigVariant("InvalidNonce", { sender: "address", provided: "uint256" }),
  ]);
  const revertData =
    bytes.concat(selectorOf(invalidNonce), word(ownerBytes.slice(2)), word((7).toString(16)));

  it("decodes the matched variant's params", () => {
    assert.deepStrictEqual(parse(revertData), {
      error: "InvalidNonce", sender: owner, provided: 7n,
    });
  });

  it("decodes a paramless variant from its bare selector", () => {
    assert.deepStrictEqual(parse(selectorOf("Unauthorized()")), { error: "Unauthorized" });
  });

  it("reports an unknown selector in hex rather than as a decimal id", () => {
    assert.throws(
      () => parse(hex.decode("deadbeef")),
      /unrecognized error: 0xdeadbeef/,
    );
  });

  it("decodes a dynamic param ahead of a static one, its tail after the whole head", () => {
    const abi = parseAbi(["error Failed(bytes reason, uint256 code)"]);
    const parseFailed = buildParseError([sigVariant("Failed",
      { reason: "bytes", code: abiType("uint256", uint256Item) })]);
    const reason = hex.decode("c0ffee");
    const parsed = parseFailed(hex.decode(encodeErrorResult({
      abi, errorName: "Failed", args: [hex.encode(reason, true) as Hex, 7n],
    })));
    assert.deepStrictEqual(parsed, { error: "Failed", reason, code: 7n });
  });

  it("reports empty revert data as an empty selector", () => {
    assert.throws(() => parse(new Uint8Array()), /unrecognized error: 0x$/);
  });

  //v1 wrapped the whole deserialization in the catch, so a truncated payload behind a
  //  perfectly recognizable selector was reported as an unknown selector
  it("does not disguise a malformed payload as an unknown selector", () => {
    assert.throws(
      () => parse(revertData.subarray(0, revertData.length - 1)),
      (err: unknown) => !/unrecognized/.test(String(err)),
    );
  });
});

describe("buildParseCall", () => {
  const value = abiAmount("uint256", Usdc);
  const parse = buildParseCall([
    abiFunction("transfer",                       { to: "address", value }               ),
    abiFunction(["transferWithData", "transfer"], { to: "address", value, data: "bytes" }),
    abiFunction("totalSupply",                    {},                               value),
  ]);
  const abi = parseAbi([
    "function transfer(address to, uint256 value)",
    "function transfer(address to, uint256 value, bytes data)",
    "function totalSupply() view returns (uint256)",
  ]);
  const calldata = (...[call]: Parameters<typeof encodeFunctionData<typeof abi>>) =>
    hex.decode(encodeFunctionData(call));

  it("reads a call by its selector into the row's key and the params' values", () => {
    const parsed = parse(calldata({ abi, functionName: "transfer", args: [owner, 7_000_000n] }));
    pinEq<
      typeof parsed,
      | { readonly function: "transfer"; readonly to: Address; readonly value: Amount<UsdcKind> }
      | { readonly function: "transferWithData"; readonly to: Address;
          readonly value: Amount<UsdcKind>; readonly data: RoUint8Array }
      | { readonly function: "totalSupply" }
    >(true);
    assert.deepStrictEqual(parsed, { function: "transfer", to: owner, value: usdc(7) });
  });

  it("tells overloads apart, each under its row's key", () => {
    assert.deepStrictEqual(
      parse(calldata({ abi, functionName: "transfer", args: [owner, 7_000_000n, "0xc0ffee"] })),
      { function: "transferWithData", to: owner, value: usdc(7), data: hex.decode("c0ffee") },
    );
  });

  it("reads a paramless call from its bare selector", () => {
    assert.deepStrictEqual(
      parse(calldata({ abi, functionName: "totalSupply" })), { function: "totalSupply" });
  });

  it("is the inverse of the row's callItem", () => {
    const call = serialize(callItem("transfer", { to: "address", value }), { to: owner, value: usdc(7) });
    assert.deepStrictEqual(parse(call), { function: "transfer", to: owner, value: usdc(7) });
  });

  it("reports a selector that is none of the spec's", () => {
    assert.throws(() => parse(hex.decode("deadbeef")), /unrecognized function: 0xdeadbeef/);
  });
});

describe("buildParseEvent", () => {
  const depositRequest = "DepositRequest(address,uint256)";
  const parse = buildParseEvent([
    sigVariant("DepositRequest", { owner: "address", usdc: "uint256" }),
  ]);
  const topic0 = hex.encode(keccak256(utf8.encode(depositRequest)), true) as Hex;

  const ownerWord = word(ownerBytes.slice(2));
  const usdcWord  = word((123).toString(16));
  const ownerLog  = { topics: [topic0, hex.encode(ownerWord, true) as Hex],
                      data:   hex.encode(usdcWord, true) as Hex };
  const plainLog  = { topics: [topic0],
                      data:   hex.encode(bytes.concat(ownerWord, usdcWord), true) as Hex };

  it("reads the params that are not indexed from the data", () => {
    assert.deepStrictEqual(parse(plainLog), { event: "DepositRequest", owner, usdc: 123n });
  });

  it("reads the indexed params from the topics, then the rest from the data", () => {
    const parseIndexed = buildParseEvent([sigVariant("DepositRequest",
      { owner: indexed("address"), usdc: abiType("uint256", uint256Item) })]);
    assert.deepStrictEqual(parseIndexed(ownerLog), { event: "DepositRequest", owner, usdc: 123n });
  });

  //topics and data used to be read as one sequence whatever the log's indexing, so both of
  //  these parsed
  it("rejects a log whose indexing is not the variant's", () => {
    const parseIndexed = buildParseEvent([sigVariant("DepositRequest",
      { owner: indexed("address"), usdc: abiType("uint256", uint256Item) })]);
    assert.throws(() => parse(ownerLog), /event DepositRequest: expected 1 topics, got 2/);
    assert.throws(() => parseIndexed(plainLog), /event DepositRequest: expected 2 topics, got 1/);
  });

  //a signature does not say which params are indexed, so it and the number of topics together
  //  tell a log's variant
  it("holds two events of one signature that index different params", () => {
    const usdc = abiType("uint256", uint256Item);
    const parseEither = buildParseEvent([
      sigVariant("DepositRequest", { owner: indexed("address"), usdc }),
      sigVariant(["PlainDepositRequest", "DepositRequest"], { owner: "address", usdc }),
    ]);
    const indexedOwner = parseEither(ownerLog);
    pinEq<typeof indexedOwner["event"], "DepositRequest" | "PlainDepositRequest">(true);
    assert.deepStrictEqual(indexedOwner, { event: "DepositRequest", owner, usdc: 123n });
    assert.deepStrictEqual(parseEither(plainLog),
      { event: "PlainDepositRequest", owner, usdc: 123n });
    assert.throws(
      () => parseEither({ topics: [topic0, topic0, topic0], data: "0x" }),
      /event DepositRequest: expected 2 or 1 topics, got 3/,
    );
  });

  it("rejects two variants of one signature and one indexing", () => {
    assert.throws(
      () => buildParseEvent([
        sigVariant("DepositRequest",            { owner: "address", usdc: "uint256" }),
        sigVariant(["Other", "DepositRequest"], { owner: "address", usdc: "uint256" }),
      ]),
      /not distinct/,
    );
  });

  //an indexed param rides a topic, so the dynamic payload's offset counts only the data's head
  it("decodes a trailing dynamic param after an indexed one", () => {
    const abi = parseAbi(["event Noted(address indexed who, uint256 n, string note)"]);
    const parseNoted = buildParseEvent([sigVariant("Noted", {
      who:  indexed("address"),
      n:    abiType("uint256", uint256Item),
      note: "string",
    })]);
    const parsed = parseNoted({
      topics: encodeEventTopics({ abi, eventName: "Noted", args: { who: owner } }) as Hex[],
      data:   encodeAbiParameters([{ type: "uint256" }, { type: "string" }], [7n, "ü ".repeat(20)]),
    });
    pinEq<typeof parsed.note, string>(true);
    assert.deepStrictEqual(parsed, { event: "Noted", who: owner, n: 7n, note: "ü ".repeat(20) });
  });

  //TimelockController's: the dynamic param amid the data, behind two indexed ones
  it("decodes a dynamic param amid the data", () => {
    const abi = parseAbi([
      "event CallScheduled(bytes32 indexed id, uint256 indexed index, address target, uint256 value, bytes data, bytes32 predecessor, uint256 delay)",
    ]);
    const bytes32 = abiType("bytes32", { binary: "bytes", size: 32 });
    const uint256 = abiType("uint256", uint256Item);
    const parseScheduled = buildParseEvent([sigVariant("CallScheduled", {
      id: indexed(bytes32), index: indexed(uint256), target: "address",
      value: uint256, data: "bytes", predecessor: bytes32, delay: uint256,
    })]);
    const id = new Uint8Array(32).fill(1), predecessor = new Uint8Array(32).fill(2);
    const data = hex.decode("c0ffee");
    const parsed = parseScheduled({
      topics: encodeEventTopics({
        abi, eventName: "CallScheduled", args: { id: hex.encode(id, true) as Hex, index: 3n },
      }) as Hex[],
      data: encodeAbiParameters(
        [{ type: "address" }, { type: "uint256" }, { type: "bytes" },
         { type: "bytes32" }, { type: "uint256" }],
        [owner, 5n, hex.encode(data, true) as Hex, hex.encode(predecessor, true) as Hex, 60n]),
    });
    assert.deepStrictEqual(parsed, {
      event: "CallScheduled", id, index: 3n, target: owner, value: 5n, data, predecessor, delay: 60n,
    });
  });

  it("reports an unknown topic0 in hex", () => {
    const unknown = hex.encode(keccak256(utf8.encode("Nope()")), true) as Hex;
    assert.throws(
      () => parse({ topics: [unknown], data: "0x" }),
      new RegExp(`unrecognized event: ${unknown}`),
    );
  });

  it("rejects a log without topics", () => {
    assert.throws(() => parse({ topics: [], data: "0x" }), /anonymous event/);
  });

  //topics carry the indexed params in declaration order, wherever they sit in it
  it("decodes an interleaved declaration", () => {
    const abi = parseAbi(["event Moved(uint256 a, address indexed who, bytes b)"]);
    const parseMoved = buildParseEvent([sigVariant("Moved",
      { a: abiType("uint256", uint256Item), who: indexed("address"), b: "bytes" })]);
    const log = {
      topics: encodeEventTopics({ abi, eventName: "Moved", args: { who: owner } }) as Hex[],
      data:   encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [1n, "0xc0ffee"]),
    };
    assert.deepStrictEqual(parseMoved(log),
      { event: "Moved", a: 1n, who: owner, b: hex.decode("c0ffee") });
  });

  //Solidity's rule: an indexed reference type leaves only a hash of the value in the log
  it("surfaces an indexed string as its topic hash, data around it", () => {
    const abi = parseAbi(["event Named(string indexed name, string label, bytes data)"]);
    const parseNamed = buildParseEvent([sigVariant("Named",
      { name: indexed("string"), label: "string", data: "bytes" })]);
    const parsed = parseNamed({
      topics: encodeEventTopics({ abi, eventName: "Named", args: { name: "x" } }) as Hex[],
      data:   encodeAbiParameters([{ type: "string" }, { type: "bytes" }], ["y", "0x01"]),
    });
    pinEq<typeof parsed.name, RoUint8Array>(true);
    assert.deepStrictEqual(parsed,
      { event: "Named", name: keccak256(utf8.encode("x")), label: "y", data: hex.decode("01") });
  });
});

//`ViemLog` states the minimum the parser reads rather than deriving from viem's `Log`, whose
//  `topics` is a tuple union that would turn away a log assembled from parts. These pin the
//  compatibility that buys instead of the derivation: viem's own shapes must keep fitting
type Fits<From> = [From] extends [ViemLog] ? true : false;
const viemLogFits:      Fits<Log>    = true;
const rpcLogFits:       Fits<RpcLog> = true;
const assembledLogFits: Fits<{ topics: readonly Hex[]; data: Hex }> = true;

describe("ViemLog", () => {
  it("accepts viem's own log shapes and one assembled from parts", () => {
    assert.ok(viemLogFits && rpcLogFits && assembledLogFits);
  });
});

describe("a param's type decides the shape of its encoding", () => {
  const raw = { binary: "bytes" } as const;
  const viemEncode = (types: readonly AbiParameter[], values: readonly unknown[]) =>
    hex.decode(encodeAbiParameters(types as any, values as any));
  const roundTrips = (params: AbiParams, value: object, expected: RoUint8Array) => {
    const item: Layout = paramsItem(params);
    assert.deepStrictEqual(serialize(item, value), expected);
    assert.deepStrictEqual(deserialize(item, expected), value);
  };
  const maker = getAddress("0x" + "ab".repeat(20));

  //the case the item-decides codec could not express: a bytes item over a struct was a leaf
  it("encodes a struct that carries a conversion as a tuple, dynamic members included", () => {
    const order = withCustom({ maker: addressItem, data: raw }, {
      to:   ({ maker, data }) => [maker, hex.encode(data)] as const,
      from: ([maker, data]: readonly [string, string]) =>
              ({ maker: getAddress(maker), data: hex.decode(data) }),
    });
    roundTrips(
      { order: abiType("(address,bytes)", order), n: abiType("uint256", uint256Item) },
      { order: [maker, "c0ffee"], n: 7n },
      viemEncode(
        [{ type: "tuple", components: [{ type: "address" }, { type: "bytes" }] },
         { type: "uint256" }],
        [[maker, "0xc0ffee"], 7n],
      ),
    );
  });

  it("encodes a tuple in a tuple from a struct in a struct", () => {
    const layout = { maker: addressItem, payload: { amount: uint256Item, data: raw } } as const;
    roundTrips(
      { order: abiType("(address,(uint256,bytes))", layout) },
      { order: { maker, payload: { amount: 5n, data: hex.decode("c0ffee") } } },
      viemEncode(
        [{ type: "tuple", components: [
          { type: "address" },
          { type: "tuple", components: [{ type: "uint256" }, { type: "bytes" }] },
        ] }],
        [[maker, [5n, "0xc0ffee"]]],
      ),
    );
  });

  it("encodes the same struct as one word or as bytes where the type says so", () => {
    const half = { binary: "uint", size: 16 } as const;
    const pair = { hi: half, lo: half } as const;
    const value = { hi: 1n, lo: 2n };
    const packed = hex.encode(serialize(pair, value), true);
    roundTrips({ id: abiType("bytes32", pair) }, { id: value },
      viemEncode([{ type: "bytes32" }], [packed]));
    roundTrips({ id: abiType("bytes", pair) }, { id: value },
      viemEncode([{ type: "bytes" }], [packed]));
    roundTrips({ id: abiType("(uint128,uint128)", pair) }, { id: value },
      viemEncode([{ type: "uint128" }, { type: "uint128" }], [1n, 2n]));
  });

  //regression: the item alone decided, so a bare 4-byte item under "bytes4" was left-padded
  it("pads a bytesN on the right and every other word on the left", () => {
    const four = { binary: "bytes", size: 4 } as const;
    const id = hex.decode("c0ffee01");
    roundTrips({ id: abiType("bytes4", four) }, { id },
      viemEncode([{ type: "bytes4" }], ["0xc0ffee01"]));
    roundTrips({ id: abiType("uint32", four) }, { id },
      viemEncode([{ type: "uint32" }], [0xc0ffee01]));
  });

  it("takes an array's kind from the type, and holds the item to its own length", () => {
    const two = { binary: "array", length: 2, layout: uint256Item } as const;
    roundTrips({ list: abiType("uint256[]", two) }, { list: [1n, 2n] },
      viemEncode([{ type: "uint256[]" }], [[1n, 2n]]));
    assert.throws(() => paramsItem({ list: abiType("uint256[3]", two) }), /array item of length 2/);
  });

  //the item form of a struct is the struct as one value: a function returning one dynamic tuple
  it("encodes a struct's item form alone as abi.encode of one tuple", () => {
    const layout = { binary: "bytes", layout: { n: uint256Item, data: raw } } as const;
    const item: Layout = abiEncodedItem(layout);
    const expected = viemEncode(
      [{ type: "tuple", components: [{ type: "uint256" }, { type: "bytes" }] }],
      [[7n, "0xc0ffee"]],
    );
    assert.deepStrictEqual(serialize(item, { n: 7n, data: hex.decode("c0ffee") }), expected);
    assert.deepStrictEqual(deserialize(item, expected), { n: 7n, data: hex.decode("c0ffee") });
  });

  it("takes an item that is no struct under a static type whose words it fills", () => {
    //a class switch: which kind the second word's amount has rides on the first word
    const sided = switchItem("side", uint256Item, [
      [0n, "short", { size: paddedWordLayout({ binary: "uint", size: 2 }) }],
      [1n, "long",  { size: uint256Item                                   }],
    ]);
    const item = abiEncodedItem(abiType("bool,uint256", sided));
    for (const [id, value] of [[0, { side: "short", size: 77 }],
                               [1, { side: "long",  size: 77n }]] as const) {
      const expected = viemEncode([{ type: "bool" }, { type: "uint256" }], [id === 1, 77n]);
      assert.deepStrictEqual(serialize(item, value), expected);
      assert.deepStrictEqual(deserialize(item, expected), value);
    }

    const blob = { binary: "bytes", size: 2 * wordSize } as const;
    const data = Uint8Array.from({ length: 2 * wordSize }, (_, i) => i);
    for (const type of ["(uint256,uint256)", "bytes32[2]"])
      assert.deepStrictEqual(serialize(abiEncodedItem(abiType(type, blob)), data), data);

    const making = (type: string, layout: Layout) => () => abiType(type, layout);
    assert.throws(making("(uint256,uint256,bool)", blob), /over a bytes item/);
    assert.throws(making("(uint256,bytes)",        blob), /over a bytes item/);
    assert.throws(making("bytes32[]",              blob), /over a bytes item/);
  });

  it("nests such an item in a tuple, in an array and in another such item", () => {
    const sided = switchItem("side", uint256Item, [
      [0n, "short", { size: paddedWordLayout({ binary: "uint", size: 2 }) }],
      [1n, "long",  { size: uint256Item                                   }],
    ]);
    const pair  = { type: "tuple", components: [{ type: "bool" }, { type: "uint256" }] };
    const short = { side: "short", size: 77  } as const;
    const long  = { side: "long",  size: 78n } as const;
    const check = (type: string, layout: Layout, value: unknown, expected: RoUint8Array) => {
      const item: Layout = abiEncodedItem(abiType(type, layout));
      assert.deepStrictEqual(serialize(item, value), expected);
      assert.deepStrictEqual(deserialize(item, expected), value);
    };

    check(
      "(uint256,(bool,uint256))",
      { n: uint256Item, position: sided },
      { n: 5n, position: long },
      viemEncode([{ type: "uint256" }, pair], [5n, [true, 78n]]),
    );
    for (const [type, layout] of [
      ["(bool,uint256)[]",  { binary: "array", layout: sided            }],
      ["(bool,uint256)[2]", { binary: "array", layout: sided, length: 2 }],
    ] as const)
      check(
        type,
        layout,
        [short, long],
        viemEncode([{ ...pair, type: type.replace("(bool,uint256)", "tuple") }], [
          [[false, 77n], [true, 78n]],
        ]),
      );

    //a switch over a switch: the outer type counts the inner one's words, however it groups them
    const opened = switchItem("action", uint256Item, [
      [0n, "close", { until:    uint256Item, price: uint256Item }],
      [1n, "open",  { position: sided                           }],
    ]);
    const value = { action: "open", position: short };
    for (const [type, viemTypes, viemValues] of [
      ["bool,bool,uint256",     [{ type: "bool" }, { type: "bool" }, { type: "uint256" }],
                                [true, false, 77n]                                        ],
      ["(bool,(bool,uint256))", [{ type: "tuple", components: [{ type: "bool" }, pair] }],
                                [[true, [false, 77n]]]                                    ],
    ] as const)
      check(type, opened, value, viemEncode(viemTypes, viemValues));
  });

  //regression: a misfit surfaced only where a codec was first built, which for a spec is
  //  contractFromSpec, so a contract made on demand threw long after its spec was loaded
  it("rejects a layout its type cannot be encoded from, where the type is made", () => {
    const pair = { a: uint256Item, b: uint256Item } as const;
    const making = (type: string, layout: Layout) => () => abiType(type, layout);
    assert.throws(making("(uint256,uint256,bool)", pair), /struct of 2 fields/);
    assert.throws(making("(uint256,uint256)", raw), /over a bytes item/);
    assert.throws(making("uint256[]", pair), /over a struct/);
    assert.throws(making("uint256", raw), /static size within one word/);
    assert.throws(making("uint257", uint256Item), /not an elementary type/);
    //whether an inline tuple's members must be static depends on where it stands, so that is
    //  checked there
    const loose = abiType("uint256,bytes", { n: uint256Item, data: raw });
    assert.throws(() => paramsItem({ p: loose }), /must all be static/);
  });

  //one value under its type, where a struct alone is the list of its fields
  it("encodes a layout under its type as one value, or as the list its type spells", () => {
    const layout = { n: uint256Item, data: raw } as const;
    const value  = { n: 7n, data: hex.decode("c0ffee") };
    const one  = abiEncodedItem(abiType("(uint256,bytes)", layout));
    const list = abiEncodedItem(abiType("uint256,bytes",   layout));
    pinEq<DeriveType<typeof one>, DeriveType<typeof layout>>(true);
    assert.deepStrictEqual(serialize(one, value), viemEncode(
      [{ type: "tuple", components: [{ type: "uint256" }, { type: "bytes" }] }],
      [[7n, "0xc0ffee"]],
    ));
    assert.deepStrictEqual(serialize(list, value),
      viemEncode([{ type: "uint256" }, { type: "bytes" }], [7n, "0xc0ffee"]));
    assert.deepStrictEqual(serialize(list, value), serialize(abiEncodedItem(layout), value));
  });
});

describe("abiTuple and abiArray compose types", () => {
  const viemEncode = (types: readonly AbiParameter[], values: readonly unknown[]) =>
    hex.decode(encodeAbiParameters(types as any, values as any));
  const identity = abiTuple({ firstName: "string", lastName: "string" });
  const message  = abiTuple({ sender: identity, recipient: identity, text: "string" });
  const ada   = { firstName: "Ada",   lastName: "Lovelace" };
  const grace = { firstName: "Grace", lastName: "Hopper"   };
  const viemIdentity = { type: "tuple", components: [{ type: "string" }, { type: "string" }] };
  const viemMessage  =
    { type: "tuple", components: [viemIdentity, viemIdentity, { type: "string" }] };
  const tupleOf = ({ firstName, lastName }: typeof ada) => [firstName, lastName];

  it("builds a tuple from its members, which may be tuples themselves", () => {
    type Identity = { readonly firstName: string; readonly lastName: string };
    pinEq<AbiTypeValue<typeof message>,
          { readonly sender: Identity; readonly recipient: Identity; readonly text: string }>(true);
    assert.equal(identity.type, "(string,string)");
    assert.equal(message.type, "((string,string),(string,string),string)");

    const value = { sender: ada, recipient: grace, text: "hello" };
    const expected = viemEncode([viemMessage], [[tupleOf(ada), tupleOf(grace), "hello"]]);
    const asParam: Layout = paramsItem({ message });
    assert.deepStrictEqual(serialize(asParam, { message: value }), expected);
    assert.deepStrictEqual(deserialize(asParam, expected), { message: value });
    //an output is one value under its type
    const asOutput = abiEncodedItem(message);
    assert.deepStrictEqual(serialize(asOutput, value), expected);
    assert.deepStrictEqual(deserialize(asOutput, expected), value);
  });

  it("builds a T[] from its element, and a T[k] given a length", () => {
    const crowd = abiArray(identity);
    const pair  = abiArray(identity, 2);
    const three = abiArray("address", 3);
    type Identity = AbiTypeValue<typeof identity>;
    pinEq<AbiTypeValue<typeof crowd>, readonly Identity[]>(true);
    pinEq<AbiTypeValue<typeof pair>,  readonly [Identity, Identity]>(true);
    //a length that is only known at run time types the value as the lengthless array does
    const sized = abiArray(identity, 2 as number);
    pinEq<AbiTypeValue<typeof sized>, readonly Identity[]>(true);
    pinEq<typeof three.type, "address[3]">(true);
    assert.equal(crowd.type, "(string,string)[]");
    assert.equal(pair.type,  "(string,string)[2]");

    const people = [tupleOf(ada), tupleOf(grace)];
    for (const [type, viemType] of [[crowd, "tuple[]"], [pair, "tuple[2]"]] as const) {
      const expected = viemEncode([{ ...viemIdentity, type: viemType }], [people]);
      const item: Layout = paramsItem({ people: type });
      assert.deepStrictEqual(serialize(item, { people: [ada, grace] }), expected);
      assert.deepStrictEqual(deserialize(item, expected), { people: [ada, grace] });
    }
    assert.throws(
      () => serialize(paramsItem({ people: pair }) as Layout, { people: [ada] }),
      /1 elements for an array of 2/,
    );
  });

  it("keeps a member's stated value type", () => {
    const transfer = abiTuple({ to: "address", value: abiAmount("uint256", Usdc) });
    pinEq<AbiTypeValue<typeof transfer>,
          { readonly to: `0x${string}`; readonly value: Amount<UsdcKind> }>(true);
    pinEq<AbiTypeValue<ReturnType<typeof abiArray<typeof transfer>>>,
          readonly AbiTypeValue<typeof transfer>[]>(true);
  });

  it("converts what a tuple or an array composes", () => {
    const fullName = abiConverted(identity, {
      to:   ({ firstName, lastName }) => `${firstName} ${lastName}`,
      from: (name: string) => {
              const [firstName, lastName] = name.split(" ") as [string, string];
              return { firstName, lastName };
            },
    });
    const crowd = abiConverted(abiArray(fullName), {
      to:   names => names.join(", "),
      from: (names: string) => names.split(", "),
    });
    pinEq<AbiTypeValue<typeof fullName>, string>(true);
    pinEq<AbiTypeValue<typeof crowd>,    string>(true);
    assert.equal(crowd.type, "(string,string)[]");

    const item: Layout = paramsItem({ who: fullName, all: crowd });
    const value    = { who: "Ada Lovelace", all: "Ada Lovelace, Grace Hopper" };
    const expected = viemEncode(
      [viemIdentity, { ...viemIdentity, type: "tuple[]" }],
      [tupleOf(ada), [tupleOf(ada), tupleOf(grace)]],
    );
    assert.deepStrictEqual(serialize(item, value), expected);
    assert.deepStrictEqual(deserialize(item, expected), value);
  });

  it("keeps an undefined that a value type includes", () => {
    //the value type sits in an optional member, and indexing that member cannot tell the
    //  undefined of a value type from the member's own
    const limit = abiConverted("uint256", {
      to:   (raw: bigint) => raw === 0n ? undefined : raw,
      from: (limit: bigint | undefined) => limit ?? 0n,
    });
    const limits = abiArray(limit, 2);
    pinEq<AbiTypeValue<typeof limit>,  bigint | undefined>(true);
    pinEq<AbiTypeValue<typeof limits>, readonly [bigint | undefined, bigint | undefined]>(true);

    const item: Layout = paramsItem({ limits });
    const expected = viemEncode([{ type: "uint256[2]" }], [[0n, 7n]]);
    assert.deepStrictEqual(serialize(item, { limits: [undefined, 7n] }), expected);
    assert.deepStrictEqual(deserialize(item, expected), { limits: [undefined, 7n] });
  });

  const uint256 = abiType("uint256", uint256Item);
  const span    = abiInline({ start: uint256, end: uint256 });
  const owner   = getAddress("0x" + "ab".repeat(20));
  const roundTrips = (item: Layout, value: unknown, expected: RoUint8Array) => {
    assert.deepStrictEqual(serialize(item, value), expected);
    assert.deepStrictEqual(deserialize(item, expected), value);
  };

  it("builds an inline tuple, whose members stand among the params", () => {
    pinEq<AbiTypeValue<typeof span>, { readonly start: bigint; readonly end: bigint }>(true);
    assert.equal(span.type, "uint256,uint256");
    const params = { owner: "address", span, note: "string" } as const;
    assert.equal(signatureOf("f", params), "f(address,uint256,uint256,string)");
    roundTrips(
      paramsItem(params),
      { owner, span: { start: 1n, end: 2n }, note: "hi" },
      viemEncode(
        [{ type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "string" }],
        [owner, 1n, 2n, "hi"],
      ),
    );
  });

  //regression: a tuple went back through its joined type string, where the types of an inline
  //  member could no longer be told from the tuple's own, and was rejected for its field count
  it("takes an inline member among a tuple's own, a converted one included", () => {
    const permit = abiTuple({ owner: "address", signature: abiSignature });
    assert.equal(permit.type, "(address,uint8,bytes32,bytes32)");
    const r = "11".repeat(32), s = "22".repeat(32);
    roundTrips(
      paramsItem({ permit }),
      { permit: { owner, signature: hex.decode(r + s + "1b") } },
      viemEncode(
        [{ type: "tuple", components:
          [{ type: "address" }, { type: "uint8" }, { type: "bytes32" }, { type: "bytes32" }] }],
        [[owner, 27, `0x${r}`, `0x${s}`]],
      ),
    );

    const range = abiConverted(span, {
      to:   ({ start, end }) => [start, end] as const,
      from: ([start, end]: readonly [bigint, bigint]) => ({ start, end }),
    });
    roundTrips(
      abiEncodedItem(abiTuple({ range, note: "string" })),
      { range: [1n, 2n], note: "hi" },
      viemEncode(
        [{ type: "tuple", components:
          [{ type: "uint256" }, { type: "uint256" }, { type: "string" }] }],
        [[1n, 2n, "hi"]],
      ),
    );
  });

  it("holds an inline tuple to static members as a param or a tuple's member", () => {
    const loose = abiInline({ n: uint256, note: "string" });
    assert.throws(() => paramsItem({ loose }), /loose spans the types uint256,string/);
    //a tuple and an array reject it where they are made, as abiType does a layout that does not fit
    assert.throws(() => abiTuple({ loose }), /must all be static/);
    assert.throws(() => abiInline({ loose, n: uint256 }), /must all be static/);
    assert.throws(() => abiArray(span), /uint256,uint256 is inline/);
    //alone it is the list itself
    roundTrips(
      abiEncodedItem(loose),
      { n: 7n, note: "hi" },
      viemEncode([{ type: "uint256" }, { type: "string" }], [7n, "hi"]),
    );
  });
});

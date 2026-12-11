import { type Address, checksumAddress } from "viem";
import type { Identity, RoUint8Array,
              RoArray, RoTuple, Opts, OptionalArg } from "@onrail-xyz/utils";
import { utf8, hex, bignum, assertDistinct, mapValues, getOpt } from "@onrail-xyz/utils";
import type { Conversion, Layout, Struct,
              DeriveType, Item, WithCustom, UnwrapSingleton } from "@onrail-xyz/binary-layout";
import { serialize, deserialize,
         calcStaticSize, paddingItem, unwrapSingleton,
         isItem, numSizeToPrimitive, timestampItem, withCustom,
         hasFixed, customOf, boolItem, enumItem, utf8Conversion } from "@onrail-xyz/binary-layout";
import type { KindWithAtomic } from "@onrail-xyz/amount";
import { amountItem, hashItem } from "@onrail-xyz/common";
import { keccak256 } from "./hashing.js";

// ---- Padding ----

export const wordSize = 32;
export const addressSize = 20;

//sub-word layouts are left-padded onto one word - the ABI's alignment for every static type but
//  bytesN, which `bytesNItem` spells at word width, right-padded; whole-word ones (a signature's
//  three words) are already word-aligned and pass with empty padding
const wordPadding = (layout: Layout) => {
  const size = calcStaticSize(layout);
  if (size === null || (size > wordSize && size % wordSize !== 0))
    throw new Error("layout must have a static size of at most one word or of whole words");

  return paddingItem(size > wordSize ? 0 : wordSize - size);
};

//the ABI sign-extends a negative value across its word, which a fixed padding cannot do, so a
//  signed value takes the word's own width on the wire and narrows back to the primitive its
//  declared width surfaces. The conversion rejects a value the declared width cannot hold,
//  coming or going: the wider wire item would pass it silently either way
type SignedWord = Readonly<{ binary: "int"; size: typeof wordSize }>;
export type SignedWordItem<I extends Item> = WithCustom<SignedWord, DeriveType<I>>;

const signedWordLayout = { binary: "int", size: wordSize } as const satisfies SignedWord;

const signedWordItem = <const I extends Item>(item: I): SignedWordItem<I> => {
  const size = calcStaticSize(item)!;
  const bound = 1n << BigInt(size * 8 - 1);
  const checkBound = (wide: bigint) => {
    if (wide < -bound || wide >= bound)
      throw new Error(`${wide} does not fit an int${size * 8}`);

    return wide;
  };
  const narrow = (word: bigint) => numSizeToPrimitive(checkBound(word), size) as DeriveType<I>;
  const widen = (value: unknown) => checkBound(BigInt(value as number | bigint));

  //the item's own conversion speaks its declared width, so the widening wraps it on both sides
  //  rather than composing through `withCustom`, which only appends
  const own = customOf(item);
  return withCustom(signedWordLayout, own === undefined
    ? { to: narrow, from: widen }
    : { to:   (word: bigint) => own.to(narrow(word)) as DeriveType<I>,
        from: (value: DeriveType<I>) => widen(own.from(value)) },
  ) as SignedWordItem<I>;
};

//annotated: inferring this return would make declaration emit inline unwrapSingleton's fully
//  evaluated type machinery (recursion unrolled, alias identity - and with it instantiation
//  caching - lost), which downstream checkers then re-evaluate per instantiation. The
//  annotation is a conditional over the item's signedness, which neither branch's value can
//  satisfy while I is open, hence the cast in paddedItem
type WordPadding = ReturnType<typeof paddingItem>;
type PaddedStruct<I extends Item> = { readonly _padding: WordPadding, readonly item: I };
type ZeroPaddedItem<I extends Item> = UnwrapSingleton<PaddedStruct<I>>;

type PaddedItem<I extends Item> =
  I extends { binary: "int" } ? SignedWordItem<I> : ZeroPaddedItem<I>;

//a padded word surfaces exactly the item's value, so an item that surfaces none - one of fixed
//  value, `as` included, since `as` carries `fixed` by construction - has no word form: it would
//  leave the padded struct with nothing to unwrap to
const paddedItem = <const I extends Item>(item: I): PaddedItem<I> => {
  if (calcStaticSize(item) === null || hasFixed(item))
    throw new Error("a padded item must be statically sized and surface a value");

  return (item.binary === "int"
    ? signedWordItem(item)
    : unwrapSingleton({ _padding: wordPadding(item), item })
  ) as PaddedItem<I>;
};

//a generated wire-only field leads with an underscore - `_padding`, `_selector` - which keeps
//  it out of the namespace a spec's own fields are usually spelled in; one spelled there anyway
//  is rejected rather than overwritten
const paddedStruct = <const S extends Struct>(layout: S) => {
  assertDistinct("_padding", ...Object.keys(layout));
  return { _padding: wordPadding(layout), ...layout } as const;
};

export type PaddedWordLayout<T extends Struct | Item> =
  T extends Item
  ? PaddedItem<T>
  : T extends Struct
  ? ReturnType<typeof paddedStruct<T>>
  : never;

export const paddedWordLayout =
  <const T extends Struct | Item>(layoutOrItem: T): PaddedWordLayout<T> =>
    (isItem(layoutOrItem)
      ? paddedItem(layoutOrItem)
      : paddedStruct(layoutOrItem)
    ) as PaddedWordLayout<T>;

export type PaddedFields<S extends Struct> = { readonly [K in keyof S]: PaddedWordLayout<S[K]> };

//every field on a word of its own: the ABI's static parameter list, EIP-712's encodeData
export const paddedFields = <const S extends Struct>(layout: S): PaddedFields<S> =>
  mapValues(layout as Struct, paddedWordLayout) as PaddedFields<S>;

// ---- Value items ----

export const uint256Item = { binary: "uint", size: wordSize } as const;

//an amount on a word; narrower amounts are `amountItem(size, kind)` as anywhere else
const _evmAmountItem =
  <const K extends KindWithAtomic | undefined>(...kind: OptionalArg<K>) =>
    amountItem(wordSize, ...kind);
export const evmAmountItem:
  typeof _evmAmountItem<undefined> & typeof _evmAmountItem = _evmAmountItem;

//a maxed out deadline is the "never expires" idiom (EIP-2612, EIP-3009), and anything else out
//  that far is not an intended instant either, so the whole high end resolves to the same sentinel;
//  uint32 is the natural range of unix seconds, so "never" encodes as its max, which fits the
//  narrower deadline fields of contracts that pack them
export const deadlineItem =
  timestampItem({ size: wordSize, saturateAs: "infinity", saturateFrom: 2 ** 32 - 1 });
export type Deadline = DeriveType<typeof deadlineItem>;

export const evmTimestampItem = timestampItem({ size: wordSize });

//annotated, not `satisfies`: only an annotation gives the value the `Conversion` reference as
//  its type, and that reference is what survives into every item embedding it.
//  The surfaced spelling is EIP-55, which is what viem's own decoders return: a lowercase one
//  would make the same word decode to two strings that compare unequal
export const addressConversion: Conversion<RoUint8Array, Address> = {
  to:   (encoded: RoUint8Array) => checksumAddress(hex.encode(encoded, true)),
  from: (addr:    Address     ) => hex.decode(addr),
};

const _addressItem = {
  binary: "bytes",
  size:   addressSize,
  custom: addressConversion,
} as const;
export interface AddressItem extends Identity<typeof _addressItem> {}
export const addressItem: AddressItem = _addressItem;

//an address and a bool on their ABI words
export const abiAddressItem = paddedWordLayout(addressItem);
export const abiBoolItem    = paddedWordLayout(boolItem());

//the ABI's `bytesN`, the one static type it pads on the right: spelled at word width, where a
//  bare bytes item on a word (an address, say) is left-padded like everything else. An item in
//  place of the width gives the N bytes their content, read in wire order - so an integer over
//  them must be big-endian, as the default is
type RightPaddedStruct<I extends Item> = { readonly value: I, readonly _padding: WordPadding };
export type RightPaddedItem<I extends Item> = UnwrapSingleton<RightPaddedStruct<I>>;
export type BytesNItem<N extends number> =
  RightPaddedItem<{ readonly binary: "bytes", readonly size: N }>;

const rightPaddedItem = <const I extends Item>(item: I): RightPaddedItem<I> => {
  const size = calcStaticSize(item);
  if (size === null || hasFixed(item))
    throw new Error("a padded item must be statically sized and surface a value");

  if (!Number.isInteger(size) || size < 1 || size > wordSize)
    throw new Error(`bytes${size} is not an ABI type`);

  return unwrapSingleton<RightPaddedStruct<I>>(
    { value: item, _padding: paddingItem(wordSize - size) }
  );
};

export const bytesNItem: {
  <N extends number>(size: N): BytesNItem<N>,
  <const I extends Item>(item: I): RightPaddedItem<I>,
} = (sizeOrItem: number | Item): any =>
  rightPaddedItem(
    typeof sizeOrItem === "number" ? { binary: "bytes", size: sizeOrItem } : sizeOrItem
  );

export const stringItem = { binary: "bytes", custom: utf8Conversion } as const;

//the ABI's length word, as the length prefix of a bytes item: a uint32 on a word, so a length
//  of 4 GiB or more is rejected. Any prefix makes a bytes item a Solidity `bytes` when it is
//  ABI-encoded; this one is for content that has no prefix of its own
const _abiLengthItem = paddedWordLayout({ binary: "uint", size: 4 });
export interface AbiLengthItem extends Identity<typeof _abiLengthItem> {}
export const abiLengthItem: AbiLengthItem = _abiLengthItem;

export type AbiBytesItem<L extends Layout | undefined> =
  { readonly binary: "bytes", readonly size: AbiLengthItem, readonly layout: L };

type ContentOpts = Opts<{ layout: Layout }>;

const contentItem = <const L extends Layout | undefined>(layout: L): AbiBytesItem<L> =>
  ({ binary: "bytes", size: abiLengthItem, layout });

//a Solidity `bytes` whose content is raw bytes, or the serialization of `layout` if one is given
export const abiBytesItem = <
  const O extends ContentOpts = {},
>(...[opts]: OptionalArg<O>) =>
  contentItem(getOpt(opts, "layout"));

// ---- Signatures ----

export const signatureSize = 65;
export const signatureItem = { binary: "bytes", size: signatureSize } as const;

const vItem = { binary: "uint", size: 1 } as const;
//v is the recovery id in its legacy spelling, 27 + yParity
const vBase = 27;
const yParityBit = 0x80;

export const signatureLayout    = { r: hashItem, s: hashItem, v: vItem } as const;
export const abiSignatureLayout = { v: paddedWordLayout(vItem), r: hashItem, s: hashItem } as const;

export const abiSignatureItem = withCustom(abiSignatureLayout, {
  to:   (words): RoUint8Array     => serialize  (signatureLayout, words),
  from: (signature: RoUint8Array) => deserialize(signatureLayout, signature),
});

export const compactSignatureItem = withCustom({ r: hashItem, yParityAndS: hashItem }, {
  to: ({ r, yParityAndS }): RoUint8Array => {
    const s = Uint8Array.from(yParityAndS);
    s[0] = yParityAndS[0]! & ~yParityBit;
    const yParity = yParityAndS[0]! >= yParityBit ? 1 : 0;
    return serialize(signatureLayout, { r, s, v: vBase + yParity });
  },
  from: (signature: RoUint8Array) => {
    const { r, s, v } = deserialize(signatureLayout, signature);
    //the form has one bit for the parity: v must be that bit's legacy spelling, and s must
    //  leave the bit free, as a canonical (low) s does
    if (v !== vBase && v !== vBase + 1)
      throw new Error(`v must be ${vBase} or ${vBase + 1}, got ${v}`);

    if (s[0]! >= yParityBit)
      throw new Error("s has its top bit set (not a low s), so it has no compact form");

    const yParityAndS = Uint8Array.from(s);
    yParityAndS[0] = s[0]! | (v - vBase) * yParityBit;
    return { r, yParityAndS };
  },
});

// ---- Function selectors ----

//an event's topic0 is the hash of its signature, and a selector is that hash's first four bytes
export const sigHashOf = (funcSig: string) => keccak256(utf8.encode(funcSig));

export const selectorLength = 4;

export const selectorOf     =
  (funcSig: string) => sigHashOf(funcSig).subarray(0, selectorLength);

export const selectorIdOf   =
  (funcSig: string) => numSizeToPrimitive(bignum.fromBytes(selectorOf(funcSig)), selectorLength);

export const selectorItem   =
  (funcSig: string) => ({ binary: "bytes", fixed: selectorOf(funcSig) } as const);

export const selectorLayout =
  (funcSig: string) =>
    <const L extends Struct>(layout: L) => {
      assertDistinct("_selector", ...Object.keys(layout));
      return { _selector: selectorItem(funcSig), ...layout } as const;
    };

//the function name a signature starts with: `transfer` for `transfer(address,uint256)`. If S is
//  only known to be a string, so is the name
export type SigNameOf<S extends string> =
  S extends `${infer N}(${string}` ? N : string extends S ? string : never;

export const sigNameOf = <S extends string>(funcSig: S): SigNameOf<S> => {
  const open = funcSig.indexOf("(");
  if (open < 1)
    throw new Error(`not a function signature: ${funcSig}`);

  return funcSig.slice(0, open) as SigNameOf<S>;
};

//an enum over the selectors of a set of functions, each surfaced as its function's name:
//  what sigSwitchItem does, without the params.
//  As an ABI `bytes4` it is `bytesNItem(selectorEnumItem(...))`.
//`map` is called through a local, since on funcSigs itself it is the `map` of S's constraint:
//    funcSigs.map(sig => …) //sig: string
//    sigs.map(sig => …)     //sig: S[number]
export const selectorEnumItem = <const S extends RoTuple<string>>(funcSigs: S) => {
  const sigs: RoArray<S[number]> = funcSigs;
  return enumItem(sigs.map(sig => [sigNameOf(sig), selectorIdOf(sig)] as const), selectorLength);
};

// ---- Storage slots ----

//value-type keys only - string/bytes keys are hashed unpadded. The key's JS type says which
//  value type it is and so how Solidity pads it to the word: an integer (a negative one in two's
//  complement, i.e. sign-extended) and a bool right-aligned, an address right-aligned, a bytesN
//  left-aligned - a full word is itself
export type MappingKey = bigint | number | boolean | Address | RoUint8Array;

export const mappingSlot = (key: MappingKey, declareSlot: bigint): bigint => {
  const buf = new Uint8Array(2 * wordSize);
  if (typeof key === "bigint" || typeof key === "number") {
    const int = BigInt(key);
    if (int < -(1n << 255n) || int >= (1n << 256n))
      throw new Error(`mapping key ${int} does not fit a word`);

    buf.set(bignum.toBytes(int < 0n ? int + (1n << 256n) : int, wordSize));
  }
  else if (typeof key === "boolean")
    buf[wordSize - 1] = key ? 1 : 0;
  else if (typeof key === "string") {
    //viem's Address is any `0x${string}`, so a hex-spelled bytesN would otherwise pass for one
    const address = hex.decode(key);
    if (address.length !== addressSize)
      throw new Error(`a string mapping key is an address, got ${address.length} bytes - ` +
                      `pass a bytesN key as a Uint8Array`);

    buf.set(address, wordSize - addressSize);
  }
  else {
    if (key.length > wordSize)
      throw new Error("mapping key must not exceed one word");

    buf.set(key, 0);
  }
  buf.set(bignum.toBytes(declareSlot, wordSize), wordSize);
  return bignum.fromBytes(keccak256(buf));
};

export const keccakSlot = (slot: bigint): bigint =>
  bignum.fromBytes(keccak256(bignum.toBytes(slot, wordSize)));

import type { Address, Lamports } from "@solana/kit";
import type { Identity, RoArray, RoUint8Array, OptionalArg } from "@onrail-xyz/utils";
import { argOf, restOf, valueIndexEntries, utf8 } from "@onrail-xyz/utils";
import type { NumberSize, CustomizableBytes,
              Conversion, DefaultOptionItem, Item,
              Layout, Struct, DeriveType, UnwrapSingleton } from "@onrail-xyz/binary-layout";
import { customizableBytes, boolItem,
         enumItem, defaultOptionItem, setEndianness,
         unwrapSingleton, utf8Conversion, paddingItem,
         isItem, withCustom, deserialize, calcStaticSize } from "@onrail-xyz/binary-layout";
import type { KindWithAtomic } from "@onrail-xyz/amount";
import { amountItem, hashItem } from "@onrail-xyz/common";
import { base58 } from "./encoding.js";
import { type DiscriminatorType, discriminatorOf } from "./utils.js";
import { zeroAddress, addressSize } from "./constants.js";

export const littleEndian = <const L extends Layout>(layout: L) => setEndianness(layout, "little");

export const bumpItem = { binary: "uint", size: 1 } as const satisfies Item;

export const u64Item = { binary: "uint", size: 8, endianness: "little" } as const satisfies Item;

//annotated, not `satisfies`: only an annotation gives the value the `Conversion` reference as
//  its type, and that reference is what survives into every item embedding it
export const addressConversion: Conversion<RoUint8Array, Address> = {
  to:   (encoded: RoUint8Array) => base58.encode(encoded) as Address,
  from: (address: Address     ) => base58.decode(address),
};

const _addressItem = {
  binary: "bytes",
  size:   addressSize,
  custom: addressConversion,
} as const;
export interface AddressItem extends Identity<typeof _addressItem> {}
export const addressItem: AddressItem = _addressItem;

export const lamportsConversion: Conversion<bigint, Lamports> = {
  to:   (lamports: bigint  ) => lamports as Lamports,
  from: (lamports: Lamports) => lamports,
};

const kitLamportsItem = {
  ...u64Item,
  custom: lamportsConversion,
} as const satisfies Item;

//spread-override instead of littleEndian(): running SetEndianness over the (kind-conditional)
//  AmountItem type blows the instantiation depth in downstream DeriveTypes
const _svmAmountItem = <
  const K extends KindWithAtomic | undefined,
        S extends number,
>(...args: OptionalArg<K, OptionalArg<S>>) =>
  ({ ...amountItem((args[1] ?? 8) as S, argOf(args)), endianness: "little" } as const);
export const svmAmountItem:
  & typeof _svmAmountItem<undefined, 8>
  & (<const K extends KindWithAtomic | undefined>(...kind: OptionalArg<K>) =>
      ReturnType<typeof _svmAmountItem<K, 8>>)
  & typeof _svmAmountItem = _svmAmountItem;

export type LamportsItem<KS extends KindWithAtomic | undefined> =
  KS extends KindWithAtomic ? ReturnType<typeof svmAmountItem<KS>> : typeof kitLamportsItem;

const _lamportsItem = <
  const KS extends KindWithAtomic | undefined,
>(...[solKind]: OptionalArg<KS>): LamportsItem<KS> =>
  (solKind ? svmAmountItem(solKind) : kitLamportsItem) as any;
export const lamportsItem: typeof _lamportsItem<undefined> & typeof _lamportsItem = _lamportsItem;

const vecLengthItem = { binary: "uint", size: 4, endianness: "little" } as const;

export const vecBytesItem = <
  const P extends CustomizableBytes = undefined,
>(...spec: OptionalArg<P>) =>
  customizableBytes({ size: vecLengthItem }, ...spec);

export const vecArrayItem = <const L extends Layout>(layout: L) =>
  ({ binary: "array", length: vecLengthItem, layout } as const);

const discriminatorItem = (type: DiscriminatorType, name: string) => ({
  binary: "bytes",
  fixed:  discriminatorOf(type, name),
} as const);

//annotated, with S pinned by explicit instantiation: an inferred return here emits
//  unwrapSingleton's type machinery fully evaluated, and evaluated emit has no alias identity
//  for a consumer's checker to cache on. The explicit S matters too - left to inference it
//  binds the fresh object literal type, which is merely equivalent to the alias the annotation
//  names, not identical, and the mapped types inside unwrapSingleton only relate identical
//  instantiations (TS2719)
type Discriminator = ReturnType<typeof discriminatorItem>;
type DiscriminatedItemStruct<I extends Item> =
  { readonly _discriminator: Discriminator, readonly value: I };
type DiscriminatedItem<I extends Item> = UnwrapSingleton<DiscriminatedItemStruct<I>>;

const discriminatedItem = <const I extends Item>(
  type: DiscriminatorType,
  name: string,
  item: I,
): DiscriminatedItem<I> =>
  unwrapSingleton<DiscriminatedItemStruct<I>>(
    { _discriminator: discriminatorItem(type, name), value: item }
  );

const discriminatedStruct = <const S extends Struct>(
  type:   DiscriminatorType,
  name:   string,
  layout: S,
//a generated wire-only field leads with an underscore, which keeps it out of the namespace a
//  layout's own fields are spelled in
) => ({ _discriminator: discriminatorItem(type, name), ...layout } as const);

type DiscriminatedLayout<L extends Layout> =
  L extends Item
  ? DiscriminatedItem<L>
  : L extends Struct
  ? keyof L extends never //an empty struct degenerates to the bare discriminator
    ? Discriminator
    : ReturnType<typeof discriminatedStruct<L>>
  : never;
const discriminatedLayout = <const L extends Layout>(
  type:   DiscriminatorType,
  name:   string,
  layout: L,
): DiscriminatedLayout<L> => (
  isItem(layout)
  ? discriminatedItem(type, name, layout as Item)
  : Object.keys(layout).length === 0
  ? discriminatorItem(type, name)
  : discriminatedStruct(type, name, layout as Struct)
) as any;

const discriminatedLayoutOf =
  (type: DiscriminatorType) =>
    <const L extends Layout>(name: string, layout: L) =>
      discriminatedLayout(type, name, layout);

export const accountLayout     = discriminatedLayoutOf("account");
export const instructionLayout = discriminatedLayoutOf("instruction");
export const eventLayout       = discriminatedLayoutOf("event");

export const cEnumItem = <const E extends RoArray<string>>(names: E, size: NumberSize = 1) =>
  enumItem(valueIndexEntries(names), { size, endianness: "little" });

//see https://docs.rs/solana-program-option/latest/solana_program_option/enum.COption.html -
//  `#[repr(C)]`, hence the 4-byte tag, and packed as zeros when absent. spl-token's pack writes
//  only the tag on None, so a cleared field keeps its former body: hence permissive
const cOptionOpts = { size: 4, endianness: "little", permissive: true } as const;
export interface COptionItem<L extends Layout> extends DefaultOptionItem<L, typeof cOptionOpts> {}

export const cOptionItem = <const L extends Layout>(layout: L): COptionItem<L> => {
  const size = calcStaticSize(layout);
  if (size === null)
    throw new Error("COption: the body must be of static size");

  //sound: tsc can't relate DeriveType<L> to defaultOptionItem's parameter at an open L
  const zero = deserialize(layout, new Uint8Array(size));
  return defaultOptionItem(layout, zero as any, cOptionOpts);
};

export const cOptionAddressItem = cOptionItem(addressItem);

const _cOptionLamportsItem = <
  const KS extends KindWithAtomic | undefined,
>(...solKind: OptionalArg<KS>) =>
  cOptionItem(lamportsItem(...solKind));
export const cOptionLamportsItem:
  typeof _cOptionLamportsItem<undefined> & typeof _cOptionLamportsItem = _cOptionLamportsItem;

const _mintAccountLayout = <
  const KT extends KindWithAtomic | undefined,
>(...tokenKind: OptionalArg<KT>) => ({
  mintAuthority:   cOptionAddressItem,
  supply:          svmAmountItem(...tokenKind),
  decimals:        { binary: "uint", size: 1 },
  isInitialized:   boolItem(),
  freezeAuthority: cOptionAddressItem,
} as const);
export const mintAccountLayout:
  typeof _mintAccountLayout<undefined> & typeof _mintAccountLayout = _mintAccountLayout;

export type MintAccount<KT extends KindWithAtomic | undefined = undefined> =
  DeriveType<ReturnType<typeof mintAccountLayout<KT>>>;

//TODO implement support/layouts for token2022 mint extensions

export const initStates = ["Uninitialized", "Initialized"] as const;

export const tokenStates = [...initStates, "Frozen"] as const;

const _tokenAccountLayout = <
  const KT extends KindWithAtomic | undefined,
  const KS extends KindWithAtomic | undefined,
>(...kinds: OptionalArg<KT, OptionalArg<KS>>) => ({
  mint:            addressItem,
  owner:           addressItem,
  amount:          svmAmountItem(argOf(kinds)),
  delegate:        cOptionAddressItem,
  state:           cEnumItem(tokenStates),
  isNative:        cOptionLamportsItem(argOf(restOf(kinds))),
  delegatedAmount: svmAmountItem(argOf(kinds)),
  closeAuthority:  cOptionAddressItem,
} as const);
export const tokenAccountLayout = _tokenAccountLayout as
  & typeof _tokenAccountLayout<undefined, undefined>
  & (<const KT extends KindWithAtomic | undefined>(...tokenKind: OptionalArg<KT>) =>
      ReturnType<typeof _tokenAccountLayout<KT, undefined>>)
  & typeof _tokenAccountLayout;

export type TokenAccount<
  KT extends KindWithAtomic | undefined = undefined,
  KS extends KindWithAtomic | undefined = undefined,
> = DeriveType<ReturnType<typeof tokenAccountLayout<KT, KS>>>;

//see https://github.com/solana-program/system/blob/main/clients/js/src/generated/accounts/nonce.ts
//Rust's state is `Uninitialized | Initialized(Data)`, but the account is allocated at the
//  initialized size either way, so the three data fields read as zeros while the state is
//  Uninitialized - as Kit's own decoder reads them
const nonceVersion = ["Legacy", "Current"] as const;
const _durableNonceAccountLayout = <
  const KS extends KindWithAtomic | undefined,
>(...solKind: OptionalArg<KS>) => ({
  version:              cEnumItem(nonceVersion, 4),
  state:                cEnumItem(initStates,   4),
  authority:            addressItem,
  blockhash:            hashItem,
  lamportsPerSignature: lamportsItem(...solKind),
} as const satisfies Struct);
export const durableNonceAccountLayout:
  & typeof _durableNonceAccountLayout<undefined>
  & typeof _durableNonceAccountLayout = _durableNonceAccountLayout;

export type DurableNonceAccount<KS extends KindWithAtomic | undefined = undefined> =
  DeriveType<ReturnType<typeof durableNonceAccountLayout<KS>>>;

//see https://github.com/solana-program/address-lookup-table/blob/main/program/src/state.rs#L64
const assumeInitializedAltItem = {
  binary: "uint", size: 4, endianness: "little", fixed: 1,
} as const satisfies Item;

//see https://github.com/solana-program/address-lookup-table/blob/main/program/src/state.rs#L20
export const addressLookupTableLayout = {
  _state:                     assumeInitializedAltItem,
  deactivationSlot:           u64Item,
  lastExtendedSlot:           u64Item,
  lastExtendedSlotStartIndex: { binary: "uint", size: 1 },
  //bincode's Option in the fixed-size header: a 1-byte tag
  authority:                  defaultOptionItem(addressItem, zeroAddress),
  _alignmentPadding:          paddingItem(2),
  addresses:                  { binary: "array", layout: addressItem },
} as const satisfies Struct;

export type AddressLookupTable = DeriveType<typeof addressLookupTableLayout>;

//actual impl: https://github.com/anza-xyz/solana-sdk/blob/master/offchain-message/src/lib.rs#L162
//DO NOT TRUST THE OUTDATED PROPOSAL:
//  https://docs.solanalabs.com/proposals/off-chain-message-signing
//leading 0xff is a raw byte, not a codepoint — encoding the string via utf8 would yield 0xc3 0xbf
const signingDomain = Uint8Array.from([0xff, ...utf8.encode("solana offchain")]); //16 bytes
const messageFormats = ["RestrictedAscii", "LimitedUtf8", "ExtendedUtf8"] as const;
export type OffchainMessageFormat = (typeof messageFormats)[number];
const offchainMessageFrame = {
  signingDomain: { binary: "bytes", fixed: signingDomain },
  headerVersion: { binary: "uint", size: 1, fixed: 0 },
  messageFormat: enumItem(valueIndexEntries(messageFormats)),
  message:       { ...vecBytesItem(utf8Conversion),
                   size: { binary: "uint", size: 2, endianness: "little" } },
} as const;

type OffchainMessage = DeriveType<typeof offchainMessageFrame>;

//what the format admits, as the Rust decoder checks it: a message is never empty, the two
//  limited formats stop at what fits a ledger entry, RestrictedAscii is printable ASCII, and
//  ExtendedUtf8 stops where the two-byte length does, the frame's own 20 bytes deducted
const ledgerLimit = 1212;
const extendedLimit = 65535 - 20;
const checkOffchainMessage = (value: OffchainMessage): OffchainMessage => {
  const { messageFormat, message } = value;
  const size = utf8.encode(message).length;
  if (size === 0)
    throw new Error("offchain message must not be empty");

  const limit = messageFormat === "ExtendedUtf8" ? extendedLimit : ledgerLimit;
  if (size > limit)
    throw new Error(`${messageFormat} offchain message exceeds ${limit} bytes: ${size}`);

  if (messageFormat === "RestrictedAscii" && !/^[\x20-\x7e]*$/.test(message))
    throw new Error("RestrictedAscii offchain message must be printable ASCII");

  return value;
};

export const offchainMessageLayout =
  withCustom(offchainMessageFrame, { to: checkOffchainMessage, from: checkOffchainMessage });

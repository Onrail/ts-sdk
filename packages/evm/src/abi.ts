import type { Hex } from "viem";
import type { RoUint8Array, RoArray, RoPair, RoTriple,
              RoNeTuple, RoStrRecord, RoOfLength,
              Function, If, Extends, IsInteger, IsSigned } from "@onrail-xyz/utils";
import { hex, raise, assertDistinct, bytes, mapTo } from "@onrail-xyz/utils";
import type { Conversion, Layout,
              DeriveType, WithCustom, CodecItem } from "@onrail-xyz/binary-layout";
import { deserialize, isItem, arrayItem, withCustom, boolItem } from "@onrail-xyz/binary-layout";
import { hashItem } from "@onrail-xyz/common";
import { type AddressItem, wordSize, addressItem,
         stringItem, selectorLength, selectorOf, sigHashOf } from "./layouting.js";
import type { ShapeOf, AbiNode, NodeField } from "./abiEncoding.js";
import { isInline, checkEqual, sizeOf,
         minSizeOf, maxSizeOf, structNode, fieldsNode,
         memberNode, surfaces, loneNode, abiNode, abiCodec } from "./abiEncoding.js";

// ---- Shapes ----

//What a Solidity type says about its encoding. A word type says which side its padding is on,
//  and nothing about its width: `address`, `bool` and every `uintN` are the same shape. An
//  inline tuple has no parentheses of its own: its members stand among the members of the
//  tuple, or the params, that it is one of
export type AbiShape = Readonly<{ spelling: string } & (
  | { kind: "word";  padded: "left" | "right" }
  | { kind: "bytes" }
  | { kind: "array"; element: AbiShape; length: number | undefined }
  | { kind: "tuple"; members: RoArray<AbiShape>; inline: boolean }
)>;

//the types of a comma-separated list, split where no parenthesis is open
const splitTypes = (list: string): RoArray<string> => {
  const types: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; ++i) {
    const char = list[i];
    if (char === "(")
      ++depth;
    else if (char === ")")
      --depth;
    else if (char === "," && depth === 0) {
      types.push(list.slice(start, i));
      start = i + 1;
    }
  }
  return list === "" ? [] : [...types, list.slice(start)];
};

const tupleShape = (types: string, members: RoArray<AbiShape>, inline: boolean) =>
  ({ kind: "tuple", spelling: inline ? types : `(${types})`, members, inline }) as const;

//a list of types without parentheses around it - a function's params, or a param that spans
//  several of them - is an inline tuple
const parseTuple = (types: string, inline: boolean): ShapeOf<"tuple"> =>
  tupleShape(types, splitTypes(types).map(parseShape), inline);

//a length is held to its canonical spelling: Number would also read `01`, ` 2` and `0x2`, and
//  the type string goes into the signature as it is written
const lengthOf = (type: string, count: string) =>
  count === ""
  ? undefined
  : /^(0|[1-9]\d*)$/.test(count)
  ? Number(count)
  : raise(`${type}: an array's length is written in decimal digits alone`);

const parseShape = (type: string): AbiShape => {
  if (type === "")
    throw new Error("a type string is missing a type");

  if (splitTypes(type).length !== 1)
    return parseTuple(type, true);

  if (type.endsWith("]")) {
    const open = type.lastIndexOf("[");
    return {
      kind:     "array",
      spelling: type,
      element:  parseShape(type.slice(0, open)),
      length:   lengthOf(type, type.slice(open + 1, -1)),
    };
  }
  return type.startsWith("(") && type.endsWith(")")
    ? parseTuple(type.slice(1, -1), false)
    : elementaryType(type).shape;
};

// ---- Types ----

//A Solidity type together with one layout for its values. The layout does not follow from the
//  Solidity type: `uint256` over an integer item is a bigint, over an amount item an amount and
//  over a timestamp item a deadline, and each of the three is an AbiType of its own.
//spelled member by member rather than as Readonly<{...}>: an alias whose body is another alias
//  reference emits under the inner name, expanded
export type AbiType<
  T extends string = string,  //e.g. "address" or "(uint64[2],bool,(string,bytes16))"
  L extends Layout = Layout,
  //the type of the values, which is what DeriveType<L> comes to. It is a parameter of its own
  //  because DeriveType does not reduce while L has a type parameter that is still open, an
  //  amount's kind in a spec that is generic over it: a factory of such AbiTypes states V in
  //  its return type, as abiAmount does
  V                = unknown,
> = {
  readonly type:   T;
  readonly shape:  AbiShape;  //what `type` spells, parsed when the AbiType is made
  readonly layout: L;
  //never set, it only carries V. The `?` says that the property is absent at run time, not that
  //  V is optional: an AbiType is written with all three parameters or with none, so V is
  //  unknown in the bare AbiType alone.
  //The key is a string and not a symbol: a consumer's spread or Omit of an AbiType expands the
  //  alias, and an expanded private symbol cannot be named in their declarations
  readonly __V?:   V;
};

//not A["__V"]: indexing an optional member adds undefined, and taking it off again would also
//  take off the undefined of a value type that has one
type ValueOf<A extends AbiType> = A extends { __V?: infer V } ? V : never;

const shapedType = (shape: AbiShape, layout: Layout): AbiType =>
  ({ type: shape.spelling, shape, layout });

//a type whose layout does not fit its shape is rejected where the type is made: the node is
//  built for its throw alone
const fitted = <const A extends AbiType>(type: A): A => {
  abiNode(type.shape, type.layout);
  return type;
};

export const abiType = <
        T extends string,
  const L extends Layout,
>(type: T, layout: L): AbiType<T, L, DeriveType<L>> =>
  fitted({ type, shape: parseShape(type), layout });

//the N of every `uintN` and `intN`, with its number of bytes
type IntBytes = {
    8:  1;  16:  2;  24:  3;  32:  4;  40:  5;  48:  6;  56:  7;  64:  8;
   72:  9;  80: 10;  88: 11;  96: 12; 104: 13; 112: 14; 120: 15; 128: 16;
  136: 17; 144: 18; 152: 19; 160: 20; 168: 21; 176: 22; 184: 23; 192: 24;
  200: 25; 208: 26; 216: 27; 224: 28; 232: 29; 240: 30; 248: 31; 256: 32;
};
type IntBits    = keyof IntBytes;
type ByteCount  = IntBytes[IntBits];
type SignPrefix = "u" | "";

//the names of Solidity's types that are not built from other types
export type ElementaryType =
  | `${SignPrefix}int${IntBits}`
  | "address"
  | "bool"
  | `bytes${ByteCount}`
  | "bytes"
  | "string";

const boolByteItem = boolItem();

//the layout that the values of an elementary type have where none is stated
type DefaultItem<T extends ElementaryType> =
  T extends `${infer B extends SignPrefix}int${infer S extends IntBits}`
  ? { readonly binary: `${B}int`; readonly size: IntBytes[S] }
  : T extends "address"
  ? AddressItem
  : T extends "bool"
  ? typeof boolByteItem
  : T extends `bytes${infer S extends ByteCount}`
  ? { readonly binary: "bytes"; readonly size: S }
  : T extends "bytes"
  ? { readonly binary: "bytes" }
  : T extends "string"
  ? typeof stringItem
  : never;

//every elementary type, with its shape and its default layout, in DefaultItem's order
const elementaryType = (type: string): AbiType => {
  const [, base, digits] = /^(u?int|bytes)([1-9]\d*)$/.exec(type) ?? [];
  const width   = Number(digits);
  const word    = (padded: "left" | "right", layout: Layout) =>
    shapedType({ kind: "word", spelling: type, padded }, layout);
  const dynamic = (layout: Layout) => shapedType({ kind: "bytes", spelling: type }, layout);
  return (
    (base === "uint" || base === "int") && width % 8 === 0 && width <= 256
    ? word("left", { binary: base, size: width / 8 })
    : type === "address"
    ? word("left", addressItem)
    : type === "bool"
    ? word("left", boolByteItem)
    : base === "bytes" && width <= wordSize
    ? word("right", { binary: "bytes", size: width })
    : type === "bytes"
    ? dynamic({ binary: "bytes" })
    : type === "string"
    ? dynamic(stringItem)
    : raise(`${type} is not an elementary type`)
  );
};

//the type that an elementary type's name stands for
export type AbiElementary<T extends ElementaryType> =
  AbiType<T, DefaultItem<T>, DeriveType<DefaultItem<T>>>;

//names with their types, in Solidity's order: the params of a function, an event or an error,
//  or the members of a tuple
export type AbiParams = RoStrRecord<AbiType>;

export type ParamsRecord<P extends AbiParams> = { readonly [N in keyof P]: ValueOf<P[N]> };

type ParamsStruct<P extends AbiParams> = { readonly [N in keyof P]: P[N]["layout"] };

const typesOf = (params: AbiParams) =>
  Object.values(params).map(param => param.type).join(",");

//members that each fit leave one misfit: an inline member that is not static
const membersType = (members: AbiParams, inline: boolean): AbiType =>
  fitted(shapedType(
    tupleShape(typesOf(members), Object.values(members).map(member => member.shape), inline),
    Object.fromEntries(Object.entries(members).map(([name, member]) => [name, member.layout])),
  ));

//the members' types are joined in the record's order, which a type does not have, so the type
//  of the type string says only that it is a tuple
export type AbiTuple<P extends AbiParams> =
  AbiType<`(${string})`, ParamsStruct<P>, ParamsRecord<P>>;

export type AbiInline<P extends AbiParams> =
  AbiType<string, ParamsStruct<P>, ParamsRecord<P>>;

type ArrayOf<L extends Layout, C extends number | undefined> =
  { readonly binary: "array"; readonly layout: L } &
  (C extends number ? { readonly length: C } : {});

export type AbiArray<A extends AbiType, C extends number | undefined> =
  AbiType<
    `${A["type"]}[${C extends number ? C : ""}]`,
    ArrayOf<A["layout"], C>,
    RoOfLength<ValueOf<A>, C extends number ? C : number>
  >;

const arrayOf = ({ type, shape, layout }: AbiType, length?: number): AbiType =>
  isInline(shape)
  ? raise(`abi: ${type} is inline, and an array's element has no siblings`)
  : shapedType(
      { kind: "array", spelling: `${type}[${length ?? ""}]`, element: shape, length },
      length === undefined ? arrayItem(layout) : arrayItem(layout, length),
    );

export type AbiConverted<A extends AbiType, V> =
  AbiType<A["type"], Extract<WithCustom<A["layout"], V>, Layout>, V>;

const convertedOf = ({ shape, layout }: AbiType, custom: Conversion): AbiType =>
  shapedType(shape, withCustom(layout, custom) as Layout);

//The type of an event's indexed param is the param's type with a mark. Only the event parser
//  reads the mark: everything else encodes a marked type as it does the bare one, and a type
//  made from a marked one (an array of it, a conversion) is not marked
export type Indexed<A extends AbiType> = A & { readonly indexed: true };

const indexedOf = (type: AbiType) => ({ ...type, indexed: true });
const isIndexed = (type: AbiType) => (type as { indexed?: true }).indexed === true;

// ---- Encoded items ----

//what an encoded item is made from: a layout alone, which is encoded as its own structure reads
//  (abiNode has the rule), or a type, where that reading is not the encoding: 20 bytes alone are
//  left-padded as an address is, and are a `bytes20` only under that type
export type AbiEncodable = Layout | AbiType;

const isAbiType = (source: AbiEncodable): source is AbiType =>
  typeof (source as { type?: unknown }).type === "string";

//a list of types is the encoding's own top level; any other value stands in it alone
const typedNode = ({ shape, layout }: AbiType): AbiNode => {
  const node = abiNode(shape, layout);
  return isInline(shape) ? node : loneNode(node);
};

export type AbiEncodedItem<S extends AbiEncodable> =
  CodecItem<[S] extends [AbiType] ? ValueOf<S> : [S] extends [Layout] ? DeriveType<S> : never>;

const encodedCodec = (source: AbiEncodable): CodecItem =>
  abiCodec(
    isAbiType(source)
    ? typedNode(source)
    : isItem(source)
    ? loneNode(abiNode(undefined, source))
    : structNode(undefined, source)
  );

// ---- Parameters ----

export type ParamsItem<P extends AbiParams> = CodecItem<ParamsRecord<P>>;

//a name, and what the encoder reads of a type. Not the AbiType itself: a hashed topic has a
//  shape and a layout, and no type string
type Field = RoPair<string, Pick<AbiType, "shape" | "layout">>;

const fieldsOf = (fields: RoArray<Field>) =>
  fieldsNode(fields.map(([name, { shape, layout }]): NodeField =>
    [name, layout, memberNode(name, shape, layout)]
  ));

const paramsCodec = (params: AbiParams): CodecItem<object> =>
  abiCodec(fieldsOf(Object.entries(params)));

const signatureFor = (name: string, params: AbiParams) => `${name}(${typesOf(params)})`;

const prefixedItem = <Raw>(prefix: RoUint8Array, body: CodecItem<Raw>): CodecItem<Raw> => ({
  binary:   "codec",
  read:     (bytes, offset) => {
              checkEqual(prefix, bytes, offset);
              return body.read(bytes, offset + prefix.length);
            },
  write:    (raw, bytes, offset) => {
              bytes.set(prefix, offset);
              return body.write(raw, bytes, offset + prefix.length);
            },
  sizeOf:   raw => prefix.length + body.sizeOf(raw),
  minSize:  prefix.length + (body.minSize ?? 0),
  maxSize:  prefix.length + (body.maxSize ?? Infinity),
});

//a function's calldata: its selector, then its params
export type CallItem<P extends AbiParams> = ParamsItem<P>;

const callCodec = (name: string, params: AbiParams) =>
  prefixedItem(selectorOf(signatureFor(name, params)), paramsCodec(params));

// ---- Function rows ----

//A row of a contract spec: a function's name, its params and, where what it returns is to be
//  read, its output.
//  Solidity overloads share an ABI name, so a row whose method key must differ from it names
//  both, key first: `["safeTransferFromWithData", "safeTransferFrom"]`
export type FuncName = string | readonly [key: string, abiName: string];
export type FuncKey<N extends FuncName> =
  N extends RoPair<infer K extends string, string> ? K : N;

export type FuncSpec<
  N extends FuncName                 = FuncName,
  P extends AbiParams                = AbiParams,
  R extends AbiEncodable | undefined = AbiEncodable | undefined,
> = RoTriple<N, P, R>;

// ---- Signature variants: events, errors and calldata ----

//A variant is a name and its params: what a row is without its output. Its key, which is the
//  tag's value for it, comes from its name as a row's method key does
export type SigVariant<
  N extends FuncName  = FuncName,
  P extends AbiParams = AbiParams,
> = RoPair<N, P>;
export type SigVariants = RoNeTuple<SigVariant>;

//the params' values and the tag, whose value is the variant's key. A param may bear the tag's
//  name only if it surfaces no value (an omitted fixed item), so that key is always the tag's
type Tagged<T extends string, K, R> =
  { readonly [P in T | keyof R]: P extends T ? K : P extends keyof R ? R[P] : never };

type SigValue<T extends string, V> =
  V extends SigVariant<infer N, infer P> ? Tagged<T, FuncKey<N>, ParamsRecord<P>> : never;

export type SigSwitchValue<T extends string, V extends SigVariants> = SigValue<T, V[number]>;
export type SigSwitchItem <T extends string, V extends SigVariants> =
  CodecItem<SigSwitchValue<T, V>>;

export type SigSwitcher<T extends string> =
  <const V extends SigVariants>(variants: V) => SigSwitchItem<T, V>;

//the params' fields with their layouts, which the check against the tag reads, and their codec
type ParamsCoding = RoPair<RoArray<RoPair<string, Layout>>, CodecItem>;

const layoutsOf = (fields: RoArray<Field>): RoArray<RoPair<string, Layout>> =>
  fields.map(([name, { layout }]) => [name, layout]);

const paramsCoding = (params: AbiParams): ParamsCoding =>
  [layoutsOf(Object.entries(params)), paramsCodec(params)];

const variantRows = (
  tag:      string,
  variants: SigVariants,
  coding:   Function<[AbiParams], ParamsCoding>,
) => {
  const rows = variants.map(([name, params]) => {
    const [key, abiName] = typeof name === "string" ? [name, name] : name;
    const [fields, item] = coding(params);
    if (fields.some(([field, layout]) => field === tag && surfaces(layout)))
      throw new Error(`${key}: a param named '${tag}' collides with the tag`);

    return { key, abiName, funcSig: signatureFor(abiName, params), params, item };
  });
  assertDistinct(...rows.map(row => row.key));
  return rows;
};

//A switch over ids derived from signatures, which decodes the params of the matching variant.
//  The id is the leading idSize bytes of the signature's hash: 4 for custom errors and for
//  functions, whose revert data and calldata start with the selector. The tag's value is the
//  variant's key, a name in Solidity's capitalization unless the variant states another; a
//  consumer who wants uniform discriminants changes the case on their side. When encoding, the
//  tag's value selects the variant
export const sigSwitchItem = <T extends string>(idSize: number, tag: T): SigSwitcher<T> => {
  if (!Number.isInteger(idSize) || idSize < 1 || idSize > wordSize)
    throw new Error(`signature prefix size must be within [1, ${wordSize}], got ${idSize}`);

  return <const V extends SigVariants>(variants: V) => {
    const rows  = variantRows(tag, variants, paramsCoding).map(row =>
      ({ ...row, id: sigHashOf(row.funcSig).subarray(0, idSize) }));
    assertDistinct(...rows.map(row => hex.encode(row.id)));
    const byId  = new Map(rows.map(row => [hex.encode(row.id), row]));
    const byKey = new Map(rows.map(row => [row.key, row]));
    const rowOf = (value: any) => {
      const row = byKey.get(value[tag]);
      if (row === undefined)
        throw new Error(`unknown ${tag}: ${value[tag]}`);

      return row;
    };

    return {
      binary:  "codec",
      read:    (bytes, offset) => {
                 const id = bytes.subarray(offset, offset + idSize);
                 const row = byId.get(hex.encode(id));
                 if (row === undefined)
                   throw new Error(`unrecognized ${tag}: ${hex.encode(id, true)}`);

                 const [fields, end] = row.item.read(bytes, offset + idSize);
                 return [{ [tag]: row.key, ...fields }, end];
               },
      write:   (value, bytes, offset) => {
                 const row = rowOf(value);
                 bytes.set(row.id, offset);
                 return row.item.write(value, bytes, offset + idSize);
               },
      sizeOf:  value => idSize + rowOf(value).item.sizeOf(value),
      minSize: idSize + Math.min(...rows.map(row => row.item.minSize ?? 0)),
      maxSize: idSize + Math.max(...rows.map(row => row.item.maxSize ?? Infinity)),
    } as SigSwitchItem<T, V>;
  };
};

// ---- Names ----

//A name stands for a type: the name of an elementary type for that type over its default
//  layout, and any other name for the type that a vocabulary gives it. A vocabulary's name that
//  is also an elementary type's replaces that type's default layout. Either kind of name
//  followed by dimensions (`address[]`, `usdc[2][]`) stands for the array of that type. A name
//  is resolved by the function it is passed to, so the types, variants and rows these functions
//  return hold types only. `abiWith(vocabulary)` returns the functions that know a vocabulary's
//  names; the ones this module exports know the elementary names alone

export type AbiVocabulary = RoStrRecord<AbiType>;

type PlainName<Voc extends AbiVocabulary> = ElementaryType | (keyof Voc & string);

//the type of an array's name checks the element's name and that dimensions follow it. The
//  dimensions themselves are checked where the name is resolved: AbiTypeOf gives never for
//  dimensions that are not well-formed, and the function that is passed the name throws
export type AbiName      <Voc extends AbiVocabulary = {}> =
  PlainName<Voc> | `${PlainName<Voc>}[${string}]`;
export type AbiTypeLike  <Voc extends AbiVocabulary = {}> = AbiType | AbiName<Voc>;
export type AbiParamsLike<Voc extends AbiVocabulary = {}> = RoStrRecord<AbiTypeLike<Voc>>;

//`T[2][]` is an array of `T[2]`: the dimensions wrap the element one at a time, the leftmost
//  first. A length is a non-negative integer in its canonical spelling, which is what a number
//  literal type prints as
type ArraysOf<A, D extends string> =
  A extends AbiType
  ? D extends ""
    ? A
    : D extends `[]${infer R}`
    ? ArraysOf<AbiArray<A, undefined>, R>
    : D extends `[${infer C extends number}]${infer R}`
    ? [IsInteger<C>, IsSigned<C>] extends [true, false]
      ? ArraysOf<AbiArray<A, C>, R>
      : never
    : never
  : never;

export type AbiTypeOf<A, Voc> =
  A extends AbiType
  ? A
  : A extends keyof Voc
  ? Voc[A]
  : A extends ElementaryType
  ? AbiElementary<A>
  : A extends `${infer E}[${infer D}`
  ? ArraysOf<AbiTypeOf<E, Voc>, `[${D}`>
  : never;

//an element's name, which has no bracket, and what stands between its dimensions' outer brackets
const arrayName = /^([^[]*)\[(.*)\]$/s;

//The conditional is there for declarations. With it, a row is printed with the types it holds:
//    FuncSpec<"pay", { readonly amount: AbiAmount<"uint256", UsdcKind, 32> }, undefined>
//  A mapped type alone is printed by its alias, with the names and the whole vocabulary as its
//  arguments:
//    FuncSpec<"pay", AbiParamsOf<{ readonly amount: "usdc" }, { readonly usdc: … }>, undefined>
export type AbiParamsOf<P, Voc> =
  P extends unknown ? { readonly [N in keyof P]: AbiTypeOf<P[N], Voc> } : never;

export type AbiTypeValue<A extends AbiTypeLike<Voc>, Voc extends AbiVocabulary = {}> =
  ValueOf<AbiTypeOf<A, Voc>>;

export interface AbiWith<Voc extends AbiVocabulary> {
  //a tuple of the members' types, over the struct of their items
  abiTuple<const P extends AbiParamsLike<Voc>>(members: P): AbiTuple<AbiParamsOf<P, Voc>>;

  //an inline tuple: one value whose members stand among the members of the tuple, or the
  //  params, that it is one of, where they have to be static. Standing alone (an output,
  //  abiEncodedItem's source) it is the whole list, and they need not be
  abiInline<const P extends AbiParamsLike<Voc>>(members: P): AbiInline<AbiParamsOf<P, Voc>>;

  //a `T[]` of the element's type, or a `T[k]` given a length, over an array of the element's
  //  layout
  abiArray<
    const A extends AbiTypeLike<Voc>,
  >(element: A): AbiArray<AbiTypeOf<A, Voc>, undefined>;
  abiArray<
    const A extends AbiTypeLike<Voc>,
          C extends number,
  >(element: A, length: C): AbiArray<AbiTypeOf<A, Voc>, C>;

  //the type with a conversion on its values, which binary-layout's withCustom puts on its layout
  abiConverted<const A extends AbiTypeLike<Voc>, V>(
    type:   A,
    custom: Conversion<AbiTypeValue<A, Voc>, V>,
  ): AbiConverted<AbiTypeOf<A, Voc>, V>;

  //the type marked as an indexed param, which the event parser reads from the topics
  indexed<const A extends AbiTypeLike<Voc>>(type: A): Indexed<AbiTypeOf<A, Voc>>;

  paramsItem<const P extends AbiParamsLike<Voc>>(params: P): ParamsItem<AbiParamsOf<P, Voc>>;

  signatureOf(name: string, params: AbiParamsLike<Voc>): string;

  callItem<
    const P extends AbiParamsLike<Voc>,
  >(name: string, params: P): CallItem<AbiParamsOf<P, Voc>>;

  sigVariant<
    const N extends FuncName,
    const P extends AbiParamsLike<Voc>,
  >(name: N, params: P): SigVariant<N, AbiParamsOf<P, Voc>>;

  //`abi.encode` of a struct's fields, or of one value: an item, or a layout under its type.
  //  A name has a signature of its own, here and as a row's output, because a conditional type
  //  that tells a layout from a name stays unresolved while the layout has an open type
  //  parameter (an amount item whose kind is one)
  abiEncodedItem<const S extends AbiEncodable>(source: S): AbiEncodedItem<S>;
  abiEncodedItem<A extends AbiName<Voc>>(name: A): AbiEncodedItem<AbiTypeOf<A, Voc>>;

  //a row without an output has a signature of its own, instead of an optional output of type
  //  `R extends AbiEncodable | undefined = undefined`, because TypeScript drops the default as
  //  soon as the surrounding code expects a type:
  //    const row = abiFunction("f", {});               //R = undefined, the default
  //    contractFromSpec(addr, [abiFunction("f", {})]); //R = AbiEncodable | undefined
  //  contractFromSpec expects FuncSpecs, a FuncSpec's R is `AbiEncodable | undefined`, and
  //  TypeScript infers R from that instead of using the default
  abiFunction<
    const N extends FuncName,
    const P extends AbiParamsLike<Voc>,
  >(name: N, params: P): FuncSpec<N, AbiParamsOf<P, Voc>, undefined>;
  abiFunction<
    const N extends FuncName,
    const P extends AbiParamsLike<Voc>,
    const R extends AbiEncodable,
  >(name: N, params: P, output: R): FuncSpec<N, AbiParamsOf<P, Voc>, R>;
  abiFunction<
    const N extends FuncName,
    const P extends AbiParamsLike<Voc>,
          R extends AbiName<Voc>,
  >(name: N, params: P, output: R): FuncSpec<N, AbiParamsOf<P, Voc>, AbiTypeOf<R, Voc>>;
}

//with the widest vocabulary every string is a name, which is what the implementations take
type AnyType   = AbiTypeLike<AbiVocabulary>;
type AnyParams = AbiParamsLike<AbiVocabulary>;

export const abiWith = <const Voc extends AbiVocabulary>(vocabulary: Voc): AbiWith<Voc> => {
  const toType = (type: AnyType): AbiType =>
    typeof type !== "string"
    ? type
    : Object.hasOwn(vocabulary, type)
    ? vocabulary[type]!
    : arrayName.test(type)
    ? toArrays(type)
    : elementaryType(type);
  const toArrays = (name: string): AbiType => {
    const [, element, dimensions] = arrayName.exec(name)!;
    return dimensions!.split("][").reduce(
      (type, count) => arrayOf(type, lengthOf(name, count)),
      toType(element!),
    );
  };
  const toTypes = (params: AnyParams): AbiParams =>
    Object.fromEntries(Object.entries(params).map(([name, type]) => [name, toType(type)]));
  const resolved = <const S extends AbiEncodable | undefined>(source: S | string) =>
    typeof source === "string" ? toType(source) : source;

  return {
    abiTuple:       (members: AnyParams) => membersType(toTypes(members), false),
    abiInline:      (members: AnyParams) => membersType(toTypes(members), true),
    abiArray:       (element: AnyType, length?: number) => arrayOf(toType(element), length),
    abiConverted:   (type: AnyType, custom: Conversion) => convertedOf(toType(type), custom),
    indexed:        (type: AnyType) => indexedOf(toType(type)),
    paramsItem:     (params: AnyParams) => paramsCodec(toTypes(params)),
    signatureOf:    (name: string, params: AnyParams) => signatureFor(name, toTypes(params)),
    callItem:       (name: string, params: AnyParams) => callCodec(name, toTypes(params)),
    sigVariant:     (name: FuncName, params: AnyParams): SigVariant => [name, toTypes(params)],
    abiEncodedItem: (source: Layout | AnyType) => encodedCodec(resolved(source)),
    abiFunction:    (name: FuncName, params: AnyParams, output?: Layout | AnyType): FuncSpec =>
                      [name, toTypes(params), resolved(output)],
  } as AbiWith<Voc>;
};

export const {
  abiTuple, abiInline, abiArray, abiConverted, indexed, paramsItem,
  signatureOf, callItem, sigVariant, abiEncodedItem, abiFunction,
} = abiWith({});

// ---- Parsing: reverts, calldata and logs ----

//required minimum for both viem's Log and RpcLog
export type ViemLog = Readonly<{ topics: RoArray<Hex>; data: Hex }>;

const errorSwitchItem = sigSwitchItem(selectorLength, "error");

export type ParsedError<V extends SigVariants> = SigSwitchValue<"error", V>;

export const buildParseError = <const V extends SigVariants>(errorDefs: V) => {
  const item = errorSwitchItem(errorDefs);
  return (revertData: RoUint8Array): ParsedError<V> => deserialize(item, revertData);
};

const callSwitchItem = sigSwitchItem(selectorLength, "function");

type CallValue<F> =
  F extends FuncSpec<infer N, infer P> ? Tagged<"function", FuncKey<N>, ParamsRecord<P>> : never;

export type ParsedCall<S extends RoNeTuple<FuncSpec>> = CallValue<S[number]>;

//reads the calldata of any function of a contract spec: the row's key, and the params' values
export const buildParseCall = <const S extends RoNeTuple<FuncSpec>>(spec: S) => {
  //mapped at the constraint: the item's type, built over S, would stay unresolved
  const rows: RoNeTuple<FuncSpec> = spec;
  const item = callSwitchItem(mapTo(rows)(([name, params]): SigVariant => [name, params]));
  return (calldata: RoUint8Array) => deserialize(item, calldata) as ParsedCall<S>;
};

//Solidity's rule for indexed params: the topic of a value type is the value's word. The topic
//  of a reference type (bytes, string, an array, a struct) is a hash of the value, so the log
//  does not contain the value itself
type IsHashedInTopic<T extends string> =
  Extends<T, "bytes" | "string" | `${string}]` | `(${string}`>;

const isHashedInTopic = (type: string) =>
  type === "bytes" || type === "string" || type.endsWith("]") || type.startsWith("(");

//a hashed topic is a word whatever the param's type
const hashedTopic = { shape: parseShape("bytes32"), layout: hashItem } as const;

//an event's indexed params, which are a log's topics, each as it is in its topic
const topicsOf = (params: AbiParams): RoArray<Field> =>
  Object.entries(params)
    .filter(([, param]) => isIndexed(param))
    .map(([name, param]) => [name, isHashedInTopic(param.type) ? hashedTopic : param]);

const dataOf = (params: AbiParams): RoArray<Field> =>
  Object.entries(params).filter(([, param]) => !isIndexed(param));

//the topics come before the data. They are a tuple of their own, so offsets in the data count
//  from the data's start
const logCodec = (params: AbiParams): CodecItem<object> => {
  const topics = fieldsOf(topicsOf(params));
  const data   = fieldsOf(dataOf(params));
  return {
    binary:   "codec",
    read:     (bytes, offset) => {
                const [indexedValues, mid] = topics.read(bytes, offset) as [object, number];
                const [dataValues,    end] =   data.read(bytes, mid)    as [object, number];
                return [{ ...indexedValues, ...dataValues }, end];
              },
    write:    (value, bytes, offset) =>
                data.write(value, bytes, topics.write(value, bytes, offset)),
    sizeOf:   value => sizeOf(topics, value) + sizeOf(data, value),
    minSize:  minSizeOf(topics) + minSizeOf(data),
    maxSize:  maxSizeOf(topics) + maxSizeOf(data),
  };
};

const logCoding = (params: AbiParams): ParamsCoding =>
  [layoutsOf([...topicsOf(params), ...dataOf(params)]), logCodec(params)];

type LoggedValue<A extends AbiType> =
  A extends { indexed: true }
  ? If<IsHashedInTopic<A["type"]>, RoUint8Array, ValueOf<A>>
  : ValueOf<A>;

type LoggedRecord<P extends AbiParams> = { readonly [N in keyof P]: LoggedValue<P[N]> };

type LogValue<V> =
  V extends SigVariant<infer N, infer P> ? Tagged<"event", FuncKey<N>, LoggedRecord<P>> : never;

export type ParsedEvent<V extends SigVariants> = LogValue<V[number]>;

//A log's topics are topic0 and the words of the indexed params. Two events can share a
//  signature and index different params (ERC-20's `Transfer` and ERC-721's), so a log's variant
//  is found by topic0 and the number of topics. `sigSwitchItem` reads one sequence of bytes and
//  does not see where the topics end
export const buildParseEvent = <const V extends SigVariants>(eventDefs: V) => {
  const tag  = "event";
  const rows = variantRows(tag, eventDefs, logCoding).map(row => ({
    ...row,
    topic0:     hex.encode(sigHashOf(row.funcSig), true),
    topicCount: 1 + minSizeOf(fieldsOf(topicsOf(row.params))) / wordSize,
  }));
  assertDistinct(...rows.map(row => `${row.funcSig} with ${row.topicCount} topics`));
  const byTopic0 = Map.groupBy(rows, (row): string => row.topic0);
  return (log: ViemLog): ParsedEvent<V> => {
    const [topic0, ...topics] = log.topics;
    if (topic0 === undefined)
      throw new Error("anonymous event: no topic0 to switch on");

    const count = log.topics.length;
    const sharing = byTopic0.get(topic0.toLowerCase()) ?? raise(`unrecognized ${tag}: ${topic0}`);
    const { key, item } = sharing.find(row => row.topicCount === count) ?? raise(
      `${tag} ${sharing[0]!.abiName}: expected ` +
      `${sharing.map(row => row.topicCount).join(" or ")} topics, got ${count}`
    );
    const encoded = bytes.concat(...topics.map(topic => hex.decode(topic)), hex.decode(log.data));
    return { [tag]: key, ...deserialize(item, encoded) } as ParsedEvent<V>;
  };
};

import type { Function, RoUint8Array, RoArray } from "@onrail-xyz/utils";
import { hex, bytes, raise } from "@onrail-xyz/utils";
import type { Layout, Struct, Item, ArrayItem, CodecItem } from "@onrail-xyz/binary-layout";
import { serialize, deserialize, calcSize, calcStaticSize,
         setEndianness, isItem, isOmitted, hasFixed, fixedOf,
         surfaceFixed, customTo, customFrom, readNum, writeNum } from "@onrail-xyz/binary-layout";
import { wordSize, paddedWordLayout, bytesNItem } from "./layouting.js";
import type { AbiShape } from "./abi.js";

// ---- Shapes ----

export type ShapeOf<K extends AbiShape["kind"]> = Extract<AbiShape, { kind: K }>;

export const isInline = (shape: AbiShape) => shape.kind === "tuple" && shape.inline;

// ---- Nodes ----

//`abiNode` turns a layout, and the Solidity type stated for it if there is one, into a tree of
//  nodes, each of which reads and writes the ABI encoding of one value. The leaves encode what
//  binary-layout serializes a layout to. `fixedNode` wraps the node of an item that has a `fixed`
//  value, `convertedNode` applies a conversion. Apart from these two wrappers only tuples have
//  children: the fields of a struct and the elements of a `T[k]` (`tupleNode`), and the
//  elements of a `T[]` behind the word that holds their count (`arrayNode`). A tuple's encoding
//  is a head followed by a tail: a static child is encoded in the head, a dynamic child in the
//  tail, with a word in the head that holds its offset from the tuple's start

//a static node's encoding always has the same size and sits in its tuple's head; the size of a
//  dynamic node's encoding depends on the value
type Static  = { size: number };
type Dynamic = { minSize: number; maxSize: number; sizeOf: Function<[any], number> };

export type AbiNode = Readonly<(Static | Dynamic) & {
  read:  (bytes: RoUint8Array, offset: number) => [unknown, number];
  write: (value: any, bytes: Uint8Array, offset: number) => number;
}>;

const createNode = (
  sizes: Static | Dynamic,
  read:  AbiNode["read"],
  write: AbiNode["write"],
): AbiNode => ({ ...sizes, read, write });

const isStatic = (node: AbiNode): node is Extract<AbiNode, Static> => "size" in node;

export const minSizeOf = (node: AbiNode) => isStatic(node) ? node.size : node.minSize;
export const maxSizeOf = (node: AbiNode) => isStatic(node) ? node.size : node.maxSize;
export const sizeOf    = (node: AbiNode, value: unknown) =>
                                            isStatic(node) ? node.size : node.sizeOf(value);

// ---- Words: padding, bounds and counts ----

const paddingSizeOf = (dataSize: number) => (wordSize - dataSize % wordSize) % wordSize;
const wordsSize     = (dataSize: number) => dataSize + paddingSizeOf(dataSize);

const checkBounds = (bytes: RoUint8Array, offset: number, size: number) => {
  if (offset + size > bytes.length)
    throw new Error(`abi: ${size} bytes at ${offset} overrun the ${bytes.length} encoded`);
};

export const checkEqual = (expected: RoUint8Array, encoded: RoUint8Array, offset: number) => {
  checkBounds(encoded, offset, expected.length);
  const actual = encoded.subarray(offset, offset + expected.length);
  if (!bytes.equals(expected, actual))
    throw new Error(
      `abi: expected ${hex.encode(expected, true)} at ${offset}, got ${hex.encode(actual, true)}`
    );
};

const isZero = (bytes: RoUint8Array, start: number, end: number) => {
  for (let i = start; i < end; ++i)
    if (bytes[i] !== 0)
      return false;

  return true;
};

//An offset or a length is a uint32 on a word, as `abiLengthItem` is. The two functions spell the
//  word out because a value with many dynamic members has many of them: through the item,
//  encoding and decoding such a value take about twice as long
const countSize    = 4;
const countPadding = wordSize - countSize;

//neither an offset nor a length can exceed the number of bytes in the encoding
const readCount = (bytes: RoUint8Array, offset: number): number => {
  checkBounds(bytes, offset, wordSize);
  const at = offset + countPadding;
  if (!isZero(bytes, offset, at))
    throw new Error(`abi: the offset or length at ${offset} exceeds ${countSize} bytes`);

  const [count] = readNum(bytes, at, countSize);
  if (count > bytes.length)
    throw new Error(`abi: ${count} at ${offset} exceeds the ${bytes.length} bytes encoded`);

  return count;
};

const writeCount = (count: number, bytes: Uint8Array, offset: number) => {
  const at = offset + countPadding;
  bytes.fill(0, offset, at);
  writeNum(count, bytes, at, countSize);
};

// ---- Leaves ----

//A leaf encodes the bytes that binary-layout serializes a layout to. There are four:
//  - `wordLeaf`, under a word type (`uint256`, `address`, `bytes4`): the bytes on one word,
//    padded on the side the type says
//  - `bytesLeaf`, under `bytes` or `string`: the bytes as the content of a Solidity `bytes`
//  - `staticLeaf`, under a static tuple or array type: the bytes as they are, where the item
//    has to be exactly as long as the type's encoding
//  - without a type, `leafNode` picks from the item: `bytesLeaf` if its size depends on the
//    value, and `wordsLeaf` if it does not - the bytes as they are on whole words, left-padded
//    to one word if they are shorter

//the ABI's words are big-endian, so an integer or a `packed` item is encoded big-endian whatever
//  byte order it declares. The content of a bytes item keeps the byte order its layout declares
const bigEndian = (item: Item): Item =>
  item.binary === "uint" || item.binary === "int" || item.binary === "packed"
  ? setEndianness(item, "big")
  : item;

const serializedNode = (layout: Layout, size: number): AbiNode =>
  createNode(
    { size },
    (bytes, offset) => {
      checkBounds(bytes, offset, size);
      const end = offset + size;
      return [deserialize(layout, bytes.subarray(offset, end)), end];
    },
    (value, bytes, offset) => offset + serialize(layout, value, bytes.subarray(offset)),
  );

const wordsLeaf = (item: Item, size: number): AbiNode => {
  //an item narrower than a word is left-padded to one, the way the ABI pads an integer. A wider
  //  item has to fill whole words as it is: where its padding goes is for the layout to say
  if (size > wordSize && size % wordSize !== 0)
    throw new Error(`a static item of ${size} bytes fills no whole number of words`);

  const ordered = bigEndian(item);
  return serializedNode(
    size >= wordSize ? ordered : paddedWordLayout(ordered),
    Math.max(size, wordSize),
  );
};

//one word under a word type: the layout's serialization, padded on the side the type says
const wordLeaf = (shape: ShapeOf<"word">, layout: Layout): AbiNode => {
  const size = calcStaticSize(layout);
  if (size === null || size > wordSize)
    throw new Error(`abi: ${shape.spelling} needs a layout of a static size within one word`);

  const item = bigEndian(isItem(layout) ? layout : { binary: "bytes", layout });
  return serializedNode(
    size === wordSize ? item : shape.padded === "left" ? paddedWordLayout(item) : bytesNItem(item),
    wordSize,
  );
};

//a word holding the length, then the item's serialized bytes, zero-padded to whole words. A
//  length prefix of the item's own is not encoded, since the length word holds the same number
const bytesLeaf = (layout: Layout): AbiNode => {
  const content: Layout =
    isItem(layout) && layout.binary === "bytes" && typeof layout.size === "object"
    ? { ...layout, size: undefined }
    : layout;
  const staticSize = calcStaticSize(content);
  const leafSize = (contentSize: number) => wordSize + wordsSize(contentSize);

  return createNode(
    {
      minSize: leafSize(staticSize ?? 0),
      maxSize: staticSize !== null ? leafSize(staticSize) : Infinity,
      sizeOf:  value => leafSize(staticSize ?? calcSize(content, value)),
    },
    (bytes, offset) => {
      const start = offset + wordSize;
      const size  = readCount(bytes, offset);
      const end   = start + wordsSize(size);
      checkBounds(bytes, start, end - start);
      if (!isZero(bytes, start + size, end))
        throw new Error(`abi: nonzero padding behind the ${size} bytes at ${start}`);

      return [deserialize(content, bytes.subarray(start, start + size)), end];
    },
    (value, bytes, offset) => {
      const start = offset + wordSize;
      const size  = serialize(content, value, bytes.subarray(start));
      const end   = start + wordsSize(size);
      writeCount(size, bytes, offset);
      bytes.fill(0, start + size, end);
      return end;
    },
  );
};

//the size a type is encoded in if it is static, NaN if it is dynamic
const staticSizeOf = (shape: AbiShape): number =>
  shape.kind === "word"
  ? wordSize
  : shape.kind === "bytes"
  ? NaN
  : shape.kind === "array"
  ? (shape.length ?? NaN) * staticSizeOf(shape.element)
  : shape.members.reduce((size, member) => size + staticSizeOf(member), 0);

const staticLeaf = (shape: ShapeOf<"tuple" | "array">, item: Item): AbiNode => {
  const size = staticSizeOf(shape);
  if (calcStaticSize(item) !== size)
    throw new Error(`abi: ${shape.spelling} over a ${item.binary} item`);

  return serializedNode(bigEndian(item), size);
};

//a bytes item with a length prefix is a `bytesLeaf` even if its content has a static size, in
//  which case calcStaticSize calls the whole item static: the prefix is how a layout asks for
//  Solidity's `bytes`
const leafNode = (item: Item): AbiNode => {
  const size = item.binary === "bytes" && typeof item.size === "object"
    ? null
    : calcStaticSize(item);
  return size !== null ? wordsLeaf(item, size) : bytesLeaf(item);
};

// ---- Tuples ----

const headSizeOf = (nodes: RoArray<AbiNode>) =>
  nodes.reduce((size, node) => size + (isStatic(node) ? node.size : wordSize), 0);

const tupleSize = (
  nodes:      RoArray<AbiNode>,
  tailSizeOf: (node: Extract<AbiNode, Dynamic>, i: number) => number,
) =>
  nodes.reduce(
    (size, node, i) => size + (isStatic(node) ? 0 : tailSizeOf(node, i)),
    headSizeOf(nodes),
  );

//only the canonical encoding is read: each tail has to start where the one before it ended.
//  Bytes that decode are therefore exactly the bytes their decoded value encodes to
const readTuple = (
  nodes:  RoArray<AbiNode>,
  bytes:  RoUint8Array,
  start:  number,
): [unknown[], number] => {
  let head = start;
  let tail = start + headSizeOf(nodes);
  const values = nodes.map(node => {
    if (isStatic(node)) {
      const [value, next] = node.read(bytes, head);
      head = next;
      return value;
    }
    const at = readCount(bytes, head);
    if (at !== tail - start)
      throw new Error(`abi: a tail at offset ${at} where it canonically sits at ${tail - start}`);

    head += wordSize;
    const [value, end] = node.read(bytes, tail);
    tail = end;
    return value;
  });
  return [values, tail];
};

const writeTuple = (
  nodes:  RoArray<AbiNode>,
  values: RoArray,
  bytes:  Uint8Array,
  start:  number,
): number => {
  let head = start;
  let tail = start + headSizeOf(nodes);
  nodes.forEach((node, i) => {
    if (isStatic(node))
      head = node.write(values[i], bytes, head);
    else {
      writeCount(tail - start, bytes, head);
      head += wordSize;
      tail = node.write(values[i], bytes, tail);
    }
  });
  return tail;
};

const tupleNode = (
  nodes: RoArray<AbiNode>,
  split: Function<[any], RoArray>,
  join:  Function<[RoArray]>,
): AbiNode =>
  createNode(
    nodes.every(isStatic)
    ? { size: headSizeOf(nodes) }
    : (() => {
        const minSize = tupleSize(nodes, node => node.minSize);
        const maxSize = tupleSize(nodes, node => node.maxSize);
        const sizeOf = minSize === maxSize
          ? () => minSize
          : (value: unknown) => {
              const values = split(value);
              return tupleSize(nodes, (node, i) => node.sizeOf(values[i]));
            };
        return { minSize, maxSize, sizeOf };
      })(),
    (bytes, offset) => {
      const [values, end] = readTuple(nodes, bytes, offset);
      return [join(values), end];
    },
    (value, bytes, offset) => writeTuple(nodes, split(value), bytes, offset),
  );

export type NodeField = readonly [key: string, layout: Layout, node: AbiNode];

export const surfaces = (layout: Layout) => !(isItem(layout) && isOmitted(layout));

export const fieldsNode = (fields: RoArray<NodeField>): AbiNode =>
  tupleNode(
    fields.map(([, , node]) => node),
    value => fields.map(([key]) => value[key]),
    values => Object.fromEntries(fields.flatMap(([key, layout], i) =>
      surfaces(layout) ? [[key, values[i]]] : []
    )),
  );

//An inline member is encoded by a tuple node of its own. For static members that is the
//  encoding they have among their siblings, since a static tuple is its members' words in the
//  head. A dynamic tuple is an offset to a tail of its own, so it is rejected
export const memberNode = (name: string, shape: AbiShape | undefined, layout: Layout): AbiNode => {
  const node = abiNode(shape, layout);
  if (shape !== undefined && isInline(shape) && !isStatic(node))
    throw new Error(`abi: ${name} spans the types ${shape.spelling}, which must all be static`);

  return node;
};

export const structNode = (shape: ShapeOf<"tuple"> | undefined, struct: Struct): AbiNode => {
  const fields = Object.entries(struct);
  if (shape !== undefined && shape.members.length !== fields.length)
    throw new Error(`abi: ${shape.spelling} over a struct of ${fields.length} fields`);

  return fieldsNode(fields.map(([key, layout], i) =>
    [key, layout, memberNode(key, shape?.members[i], layout)]
  ));
};

//a bytes item over a layout, without a length prefix, is that layout with a conversion on it:
//  binary-layout serializes the two alike
const isWrapper = (item: Item): item is Extract<Item, { binary: "bytes" }> & { layout: Layout } =>
  item.binary === "bytes" && item.layout !== undefined && typeof item.size !== "object";

const convertedNode = (item: Item, node: AbiNode): AbiNode =>
  createNode(
    isStatic(node)
    ? { size: node.size }
    : { minSize: node.minSize,
        maxSize: node.maxSize,
        sizeOf:  value => node.sizeOf(customFrom(item, value)) },
    (bytes, offset) => {
      const [raw, end] = node.read(bytes, offset);
      return [customTo(item, raw), end];
    },
    (value, bytes, offset) => node.write(customFrom(item, value), bytes, offset),
  );

// ---- Arrays ----

//the type says whether the array is `T[k]` or `T[]`; without one, the item's `length` does
const arrayNode = (shape: ShapeOf<"array"> | undefined, item: ArrayItem): AbiNode => {
  const element = abiNode(shape?.element, item.layout);
  const own     = typeof item.length === "number" ? item.length : undefined;
  const length  = shape !== undefined ? shape.length : own;
  const count   = length ?? own;
  if (own !== undefined && own !== count)
    throw new Error(`abi: ${shape!.spelling} over an array item of length ${own}`);

  const checked  = (raw: RoArray) =>
    count === undefined || raw.length === count
    ? raw
    : raise(`abi: ${raw.length} elements for an array of ${count}`);
  const toRaw    = (value: unknown): RoArray => checked(customFrom(item, value));
  const fromRaw  = (raw: RoArray) => customTo(item, checked(raw));
  const elements = (count: number) => Array<AbiNode>(count).fill(element);

  return length !== undefined
    ? tupleNode(elements(length), toRaw, fromRaw)
    : createNode(
        {
          minSize: wordSize,
          maxSize: Infinity,
          sizeOf:  value => {
            const raw = toRaw(value);
            return wordSize + tupleSize(elements(raw.length), (node, i) => node.sizeOf(raw[i]));
          },
        },
        (bytes, offset) => {
          const count = readCount(bytes, offset);
          const [raw, end] = readTuple(elements(count), bytes, offset + wordSize);
          return [fromRaw(raw), end];
        },
        (value, bytes, offset) => {
          const raw = toRaw(value);
          writeCount(raw.length, bytes, offset);
          return writeTuple(elements(raw.length), raw, bytes, offset + wordSize);
        },
      );
};

// ---- Fixed items ----

//`fixed` restricts an item's value, not its ABI type: the constant is encoded once by the node
//  of the item without its `fixed`, and reading compares the bytes found against that encoding.
//  Comparing bytes is comparing values, since a value has only one encoding that decodes
const fixedNode = (shape: AbiShape | undefined, item: Item): AbiNode => {
  const node    = abiNode(
    shape,
    { ...item, fixed: undefined, as: undefined, custom: undefined } as Item,
  );
  const fixed   = fixedOf(item);
  const encoded = new Uint8Array(sizeOf(node, fixed));
  node.write(fixed, encoded, 0);
  const value = surfaceFixed(item);
  const size  = encoded.length;
  return createNode(
    isStatic(node) ? { size } : { minSize: size, maxSize: size, sizeOf: () => size },
    (bytes, offset) => {
      checkEqual(encoded, bytes, offset);
      return [value, offset + size];
    },
    (_, bytes, offset) => {
      bytes.set(encoded, offset);
      return offset + size;
    },
  );
};

// ---- Encoding a layout ----

const ofKind = <K extends AbiShape["kind"]>(shape: AbiShape | undefined, kind: K, what: string) =>
  shape === undefined || shape.kind === kind
  ? shape as ShapeOf<K> | undefined
  : raise(`abi: ${shape.spelling} over ${what}`);

//A stated type decides the shape and the layout supplies the content: a word type or `bytes`
//  takes any layout's serialization, a tuple type needs a struct and an array type an array
//  item. A static tuple or array type also takes any other item that serializes to exactly the
//  type's words. Without a type the layout's own structure is read: a struct is a tuple, an
//  array item is `T[k]` if its length is a number and `T[]` otherwise, and any other item is a
//  leaf
export const abiNode = (shape: AbiShape | undefined, layout: Layout): AbiNode =>
  isItem(layout) && hasFixed(layout)
  ? fixedNode(shape, layout)
  : shape?.kind === "word"
  ? wordLeaf(shape, layout)
  : shape?.kind === "bytes"
  ? bytesLeaf(layout)
  : !isItem(layout)
  ? structNode(ofKind(shape, "tuple", "a struct"), layout)
  : layout.binary === "array"
  ? arrayNode(ofKind(shape, "array", "an array item"), layout)
  : isWrapper(layout)
  ? convertedNode(layout, abiNode(shape, layout.layout))
  : shape === undefined
  ? leafNode(layout)
  : staticLeaf(shape, layout);

//a codec item, since no layout can describe the encoding: a dynamic value is not encoded where
//  its field stands but behind the heads of all its siblings, with an offset word in its place
export const abiCodec = <Raw>(node: AbiNode): CodecItem<Raw> => ({
  binary:  "codec",
  read:    node.read as CodecItem<Raw>["read"],
  write:   node.write,
  sizeOf:  value => sizeOf(node, value),
  minSize: minSizeOf(node),
  maxSize: maxSizeOf(node),
});

export const loneNode = (node: AbiNode): AbiNode =>
  tupleNode([node], value => [value], ([value]) => value);

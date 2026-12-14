# @onrail-xyz/evm

[![npm version](https://img.shields.io/npm/v/@onrail-xyz/evm.svg)](https://www.npmjs.com/package/@onrail-xyz/evm)

A way to implement contract SDKs and query chain state that is more expressive and reusable than what [viem](https://www.npmjs.com/package/viem) provides while staying compatible with it, plus common EVM utilities. Interfaces are declared using [`binary-layout`](https://github.com/Onrail/ts-sdk/tree/main/packages/binary-layout) — no ABI JSON, no code generation. Transport and signing stay with viem.

- [Contract Specs](#contract-specs) – types, functions, events and errors
- [ABI Encoding](#abi-encoding) – how a type and its layout become an ABI encoding
- [ERC20](#erc20) – read/write ERC20 methods via spec
- [ERC721](#erc721) – the NFT standard via spec, with its events and its two optional extensions
- [EIP-2612 Permit](#eip-2612-permit) – on-chain permit calls and off-chain message composition
- [EIP-3009 Authorizations](#eip-3009-authorizations) – transfers by signed authorization, on-chain calls and message composition
- [Multicall3](#multicall3) – the batching contract via spec, its reads of the block and of ETH balances included
- [Batched Queries](#batched-queries) – Multicall3-based read batching with block-consistent results
- [EVM Layout Primitives](#evm-layout-primitives) – word-aligned binary layouts, function selectors, storage slot computation
- [Hashing](#hashing) – keccak256

## In a Nutshell

WETH9 is an ERC-20 that wraps and unwraps ether. The ERC-20 side ships with the package, as rows and event variants to spread, so only what WETH9 adds to it is declared:

```ts
import { Eth, eth } from "@onrail-xyz/common";
import {
  abiFunction, abiAmount, sigVariant, indexed, erc20Spec, erc20Events,
} from "@onrail-xyz/evm";

const wad = abiAmount("uint256", Eth); //an Amount<EthKind>, coming and going

const wethSpec = [
  ...erc20Spec(Eth),
  abiFunction("deposit",  {}),
  abiFunction("withdraw", { wad }),
] as const;

const wethEvents = [
  ...erc20Events(Eth),
  sigVariant("Deposit",    { dst: indexed("address"), wad }),
  sigVariant("Withdrawal", { src: indexed("address"), wad }),
] as const;
```

The spec becomes a contract object, whose methods return calls. Given viem's `publicClient` and `walletClient`, a batching query runs calls and reads what they return, viem sends one as a transaction, and logs parse into the values the types declare:

```ts
import { isAddressEqual } from "viem";
import { contractFromSpec, createQuery, toViemTx, buildParseEvent } from "@onrail-xyz/evm";

const wethAddress = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const me    = walletClient.account.address;
const weth  = contractFromSpec(wethAddress, wethSpec);
const query = createQuery(publicClient);

//both reads travel in one Multicall3 request and are answered from the same block
const [[balance, supply], blockNumber] = await query([
  weth.balanceOf({ owner: me }),
  weth.totalSupply(),
]); //=> an Amount<EthKind> each

//deposit is payable: the call is its target and calldata, and the ether rides along as the value
const hash = await walletClient.sendTransaction(toViemTx({ ...weth.deposit(), value: eth(1) }));

const parseEvent = buildParseEvent(wethEvents);
const { logs } = await publicClient.waitForTransactionReceipt({ hash });
const events = logs.filter(log => isAddressEqual(log.address, wethAddress)).map(parseEvent);
//=> [{ event: "Deposit", dst: me, wad }] //wad is eth(1), an Amount<EthKind> again
```

In short, a contract's interface is spelled once: selectors, encoding, argument and result types, and the log parser all derive from it.

## Install

```bash
npm install @onrail-xyz/evm \
  @onrail-xyz/utils @onrail-xyz/binary-layout @onrail-xyz/common @onrail-xyz/amount \
  @noble/hashes viem
```

The `@onrail-xyz/*` packages, `viem`, and `@noble/hashes`, which backs the hash re-export, are peer dependencies — install them alongside `evm` (recent pnpm/npm auto-install peers; Yarn does not). Peering keeps a single shared `utils` (which anchors the SDK's branded types) and a single `viem` across the consuming app. `@noble/hashes` is accepted at `^1.8 || ^2`: the function used is the same in both majors, so the copy viem pins serves. Node and TypeScript floors are [SDK-wide](https://github.com/Onrail/ts-sdk#requirements).

## Contract Specs

A spec is a tuple of `abiFunction(name, params, output?)` rows, one per function, and `contractFromSpec(address, spec)` turns it into an object with a method per row. This is the row behind the nutshell's `weth.balanceOf`:

```ts
abiFunction("balanceOf", { owner: "address" }, abiAmount("uint256", Eth))
//          name         params                output
```

- The **name** is the function's ABI name, and the method's.
- The **params** are a record that gives each param's name its type, in the order Solidity declares them. With the function's name, the types spell its signature, and hence its selector. The method takes its arguments under the same names.
- The **output** says how to read what the function returns. It is a type, as a param's is — here an amount on a `uint256`, the nutshell's `wad` — or a layout, such as a struct that holds several return values; [ABI Encoding](#abi-encoding) says how each is read. A function that is only ever sent needs none: a transaction's receipt holds nothing of what it returned.

A module usually exports a function of the address, and `ContractMethods<typeof spec>` is the type to annotate it with:

```ts
export const wethAt = (address: Address): ContractMethods<typeof wethSpec> =>
  contractFromSpec(address, wethSpec);
```

### Params

A param is a name and a type. An elementary type is given by its Solidity name:

```ts
const setApprovalForAll =
  abiFunction("setApprovalForAll", { operator: "address", approved: "bool" });
```

| Name | Value |
|------|-------|
| `uintN`, `intN` | a `number` up to 48 bits, a `bigint` above |
| `address` | an `Address` |
| `bool` | a `boolean` |
| `bytesN`, `bytes` | bytes |
| `string` | a `string` |

Any other type is made by `abiType`, from the Solidity type that the signature spells and the layout of the type's values:

```ts
const deadline = abiType("uint256", deadlineItem); //a Date | "infinity"
const path     = abiType("(address,uint24)[]", {   //an array of structs
  binary: "array",
  layout: { token: addressItem, fee: { binary: "uint", size: 3 } },
});

const swap = abiFunction("swap", { owner: "address", deadline, path });
```

- The **type string** is what the signature spells. It also decides the shape of the [encoding](#abi-encoding): a word, a `bytes`, an array, a tuple. It is parsed when the type is made, so a string that is no Solidity type is rejected there.
- The **layout** is the value's own `binary-layout` layout, an item or a struct, and supplies the content. The type's value is what the layout derives, its [`DeriveType`](https://github.com/Onrail/ts-sdk/tree/main/packages/binary-layout#derivetype).
- **An elementary type's name** stands for that type over a default layout, the one that derives the value in the table: `"address"` is `abiType("address", addressItem)`. A name is taken wherever a type is and resolved there, so a row holds types, never names. Names are checked as literals, so a record of params that is kept in a variable needs `as const`, as a spec does.
- **An array's name** is its element's name and its dimensions: `"address[]"` is an array of addresses and `"uint8[2][]"` a `T[]` of `uint8[2]`. The element's name is checked as a literal; malformed dimensions (`"uint8[02]"`) are rejected when the name is resolved, with a throw where the spec is defined.
- **The param's name** is its key in the record, so one type serves under as many names as needed. The ABI knows no param names, since a signature carries types only, so any name serves. The exception is one that reads as a non-negative integer (`"0"`): JavaScript moves such keys to the front of a record, and the record's order is the params'.

### Ready-Made Types

Four types that many contracts share come ready-made:

| Type | Value |
|------|-------|
| `abiAmount(type, kind?, size?)` | an `Amount<K>` given a kind, a `bigint` otherwise (a `number` at a size of 6 bytes or less) |
| `abiTimestamp` | a `Date`, on a `uint256` of unix seconds as `block.timestamp` is |
| `abiDeadline` | a `Date`, or `"infinity"` for a signed message that never expires: the `deadline` above |
| `abiSignature` | a 65-byte signature, over the three params `uint8 v, bytes32 r, bytes32 s` |

```ts
const usdcAmount = abiAmount("uint256", Usdc);
const settle     = abiFunction("settle", { fee: usdcAmount, refund: usdcAmount });
```

- **An amount's size is its range**, and the type string only says how the word is spelled. An amount the contract stores as a `uint64` and takes as a `uint256` is `abiAmount("uint256", kind, 8)`: an 8-byte item on a `uint256` word. It rejects a value the contract could not store, which a word-wide item would let through.
- **A project's own types are made the same way.** Each of the four is `abiType` over an item and uses nothing the package does not export (`src/abiExtensions.ts`).
- **A value type the layout cannot derive is stated.** `DeriveType` does not reduce while a type parameter is still open — an amount's kind inside a spec that is generic over it, as `erc20Spec`'s is. `abiAmount` therefore states the type of its values itself, as `AmountOr<K, NumSizeToPrimitive<S>>`, and a type of your own over such a layout does the same with a cast to `AbiType<T, L, V>`.

### Structs and Arrays

Structs and arrays are built from other types:

```ts
const identity = abiTuple({ firstName: "string", lastName: "string" });
const message  = abiTuple({ sender: identity, recipient: identity, text: "string" });

const send = abiFunction("send", { message, cc: abiArray(identity) });
//send(((string,string),(string,string),string),(string,string)[])
```

- **`abiTuple(members)`** takes its members as params are given, a record of names and types, and its value is the record of their values.
- **`abiArray(element, length?)`** is a `T[]`, or a `T[k]` given a length. It is for an element that has no name; one that has is written as the array's name (`"address[]"`).
- **`abiType` under a tuple or an array type string**, as `path` above, states the same kind of type over a layout that already exists, where these two build their type string and their layout from their parts.
- **`abiConverted(type, { to, from })`** puts a conversion on a type's values, a composed type's included, as `binary-layout`'s `withCustom` does on a layout.
- **`abiInline(members)`** is one value over several params: a tuple without parentheses of its own, whose members stand among the params, or among the members of the tuple, that it is one of. A signature's `(v, r, s)` is three params in Solidity and one value here, and `abiSignature` is such a type. A type string that joins several types with commas (`"uint8,bytes32,bytes32"`) is an inline tuple over a struct with a field for each. As a param or a tuple's member, its own members have to be static; standing alone (an output, or what `abiEncodedItem` is given) it is the whole list, and they need not be (Multicall3's `aggregate` returns a `bytes[]` in one). It cannot be an array's element, which has no siblings.

### Vocabularies

`abiWith` gives a project's types names of their own, next to the elementary ones:

```ts
const types = { usdc: usdcAmount } as const;

const { abiFunction, sigVariant, abiTuple } = abiWith(types);

const refund = abiFunction("refund", { payees: "address[]", amounts: "usdc[]" });
```

- **`abiWith(vocabulary)`** returns every function that takes a type — the ones of an [`AbiWith`](#exports) — and these know the vocabulary's names. A project exports them from one module, and its specs import them from there.
- **A vocabulary is a plain record.** A project exports it next to the functions, and a project that builds on it adds its own names: `abiWith({ ...types, fee: abiAmount("uint64", Usdc) })`. A name in both is the later one's, and a name that is also an elementary type's replaces that type's default layout.
- **The package's own functions** are the ones of an empty vocabulary. A spec that uses a project's name does not compile against them, so it cannot be loaded without the module that holds the vocabulary.
- **A type that depends on a type parameter** — the amount of a spec that is generic over its kind, as `erc20Spec`'s is — has no name and stays a constant.
- **A library that publishes declarations** gives the vocabulary's type a name (`Identity` is from `@onrail-xyz/utils`), because the declaration of each exported function otherwise spells the whole vocabulary out. A spec's declarations hold the types its names stand for and are the same either way.

  ```ts
  interface Types extends Identity<typeof types> {}
  export const { abiFunction, sigVariant }: AbiWith<Types> = abiWith(types);
  ```

### Functions

A method returns a call, which goes to the query function from [`createQuery`](#batched-queries) to be run, or to viem to be sent:

```ts
const call = weth.balanceOf({ owner: me });                         //{ to, data, output }
const tx   = weth.transfer({ to: "0xd8dA...6045", value: eth(1) }); //{ to, data }

await walletClient.sendTransaction(toViemTx(tx));
```

- **A method takes the params' values in one record**, under the params' names; a function without params is called without an argument. There is no positional form: a wrapper that wants one is a one-line function over the method.
- **A call** is its target and its calldata, `{ to, data }`. Who sends it is the transaction's business, so no sender is taken.
- **A row with an output** adds it to the call: `output`, the ABI encoding of what the function returns, which a query reads the result through. The type says which it is: a `ContractCall<R>` has the `output` of a row whose output is `R`, a `ContractCall<undefined>` has none, and the bare `ContractCall` is either. The call is the same thing otherwise, so a function that is both run for what it returns and sent for what it does (a batch function of [Multicall3](#multicall3)'s) needs one row. Nothing keeps a `view` function's call from being sent, which costs gas and does nothing.
- **`toViemTx`** converts a `ContractTx` — a call, optionally carrying a `from`, a `value` and an access list — into viem's transaction parameters (a `ViemTx`): call data as hex, the value as an atomic `bigint`, and the sender under viem's name for it, `account`.

Solidity overloads share an ABI name, so a row whose method key must differ names both, key first. The key names the method on the generated interface; the ABI name goes into the selector:

```ts
abiFunction("safeTransferFrom", { from, to, tokenId }),
abiFunction(["safeTransferFromWithData", "safeTransferFrom"], { from, to, tokenId, data }),
```

### Events, Errors and Calldata

Events and errors are the variants of a parser, spelled from the params a function would take:

```ts
const parseEvent = buildParseEvent(wethEvents);
parseEvent(log);
//=> { event: "Deposit", dst, wad } | { event: "Transfer", from, to, value } | ...

//ERC-6093's errors, for a token that reverts with them
const parseError = buildParseError([
  sigVariant("ERC20InsufficientBalance",
    { sender: "address", balance: usdcAmount, needed: usdcAmount }),
]);
parseError(revertData);
//=> { error: "ERC20InsufficientBalance", sender, balance, needed }

//calldata needs no variants: the spec's rows are its functions
const parseCall = buildParseCall(wethSpec);
parseCall(weth.withdraw({ wad: eth(1) }).data);
//=> { function: "withdraw", wad }
```

- **A variant** is a name and its params, what a row is without its output: `sigVariant(name, params)`. Its signature follows from the two and is never written out.
- **An event's indexed params** have their type marked, `indexed(type)`. They are read from the topics, which come before the data. An indexed `bytes`, `string`, array or tuple is in its topic as the keccak of the encoding Solidity defines for indexed params, not of its ABI encoding (a `string`'s is its UTF-8 bytes alone), so the parser yields that hash and not the value. Only the event parser reads the mark: anywhere else (a function's or an error's params, a tuple's members) a marked type is the type it marks.
- **The variant's key** surfaces under the tag (`event`, `error`), so no param may bear the tag's name. The key is the variant's name unless it states another, as an overload has to and as a row does: `sigVariant(["TransferWithData", "Transfer"], params)`.
- **The parsers** read a `ViemLog`, the `topics` and `data` of a viem log (`buildParseEvent`), revert data (`buildParseError`), and calldata (`buildParseCall`, from a contract spec, with the row's key under `function`). They throw on a signature that is none of theirs.
- **A log has to be indexed as its variant is.** The signature does not say which params are indexed, so two events can share it: ERC-721's `Transfer` indexes the token id that ERC-20's carries as data. The event parser goes by the signature and the number of topics. It throws on a log whose number fits no variant of its signature, instead of reading the token id as an amount, and it can hold both events as two variants with two keys.

### Exports

The pieces a spec is made of are exported too:

| Name | What it is |
|------|------------|
| `FuncSpec`, `AbiEncodable` | a row, and what its output is once a name is resolved, which is also what `abiEncodedItem` takes: a layout or a type |
| `FuncName`, `FuncKey<N>` | the name a row or a variant has — a string, or a `[key, abiName]` pair — and the key it yields: a row's method, a variant's value under the tag |
| `AbiType` | a type; an `AbiAmount` from `abiAmount`, an `AbiTuple` from `abiTuple`, an `AbiInline` from `abiInline`, an `AbiArray` from `abiArray`, an `AbiConverted` from `abiConverted`, an `Indexed` from `indexed`. Its `shape` is the parsed type string, an `AbiShape` |
| `ElementaryType`, `AbiElementary<T>` | the names of the elementary types, and the type one of them stands for |
| `AbiVocabulary`, `AbiWith<Voc>` | a record of names and their types, and the functions `abiWith` returns for it: `abiTuple`, `abiInline`, `abiArray`, `abiConverted`, `indexed`, `paramsItem`, `signatureOf`, `callItem`, `sigVariant`, `abiEncodedItem`, `abiFunction` |
| `AbiTypeLike<Voc>`, `AbiParamsLike<Voc>` | what these functions take: a type or a name (an `AbiName<Voc>`: an elementary type's, the vocabulary's, or an array's over either), and a record of them |
| `AbiTypeOf<A, Voc>`, `AbiParamsOf<P, Voc>` | what they resolve it to: the type itself or the one its name stands for, and the record of those |
| `AbiTypeValue<A>` | the type of a type's values |
| `AbiParams` | a record of names and their types |
| `ParamsRecord<P>` | the record of the params' values, which a method takes |
| `paramsItem(params)` | the encoding of the params, a `ParamsItem<P>` |
| `callItem(name, params)` | the calldata, selector first, a `CallItem<P>` |
| `signatureOf(name, params)` | the signature string a spec derives; `sigNameOf` / `SigNameOf<S>` read the name back |
| `ContractSpec`, `ContractMethods<S>`, `ContractCall<R>` | a spec, a tuple of rows; the interface `contractFromSpec` generates for it; and what its methods return |
| `SigVariant<N, P>`, `SigVariants` | a variant, a `[name, params]` pair, and a non-empty tuple of them |
| `ParsedEvent<V>`, `ParsedError<V>`, `ParsedCall<S>` | what the parsers yield |
| `sigSwitchItem(idSize, tag)` | the codec the error and call parsers run on, keyed by the leading bytes of a signature's hash (4 for both); the factory it returns is a `SigSwitcher`, making a `SigSwitchItem` that derives a `SigSwitchValue` |

## ABI Encoding

An ABI encoding has a shape and a content. The shape is what the Solidity type says: one word, a `bytes`, an array, a tuple. The content is the value's bytes, and those come from its `binary-layout` layout, the same one that serializes the value outside the ABI. A type pairs the two, and a spec encodes its params and outputs from their types, so writing a spec needs none of this section. What follows matters for choosing a type's layout, and for `abiEncodedItem`, which gives the encoding where no row does — a payload a contract builds with `abi.encode` and passes on as `bytes`, say:

```ts
//what a contract reads with abi.decode(data, (address, uint256))
const payload = abiEncodedItem({ recipient: addressItem, amount: evmAmountItem(Usdc) });
const data    = serialize(payload, { recipient, amount: usdc(5) }); //two words

//the same payload as a param: a `bytes` whose content is that encoding
const relay = abiFunction("relay", { data: abiType("bytes", payload) });
```

What comes back is not a layout but one codec item, an `AbiEncodedItem` deriving what the layout or the type derives: a dynamic value is not encoded where its field stands but behind the heads of all its siblings, so the encoding does not decompose item by item.

### Under a Type

- **A word type** (`address`, `bool`, `uintN`, `intN`, `bytesN`) takes any layout of a static size up to a word. What the layout serializes to is padded to the word, on the right under a `bytesN` and on the left under every other type, with an `int` item sign-extended. An integer or a `packed` item is big-endian there, whatever byte order it declares. The type does not check the width: `uint256` over an 8-byte item is an 8-byte value on a word.
- **`bytes` and `string`** take any layout: a word holding the length, then what the layout serializes to, zero-padded to whole words. A length prefix of a bytes item's own is not encoded, since the length word holds the same number.
- **A tuple type** takes a struct, whose fields are the tuple's members in order, nested to any depth. A struct that carries a conversion — `withCustom(struct, …)`, which is a bytes item over the struct — is a tuple all the same.
- **An array type** takes an array item, and says whether it is `T[k]` or `T[]`. An array item that states a numeric `length` is held to it either way, and a length prefix of its own is not encoded.
- **A static tuple or array type** also takes any other item that serializes to exactly the type's words, and encodes it as those words. So a switch whose variants each fill the same two words is a `"bool,uint256"`: the first word decides how the second is read.

So one layout encodes in as many ways as there are types for it:

```ts
const half = { binary: "uint", size: 16 } as const;
const pair = { hi: half, lo: half } as const;

abiType("bytes32",           pair); //one word
abiType("bytes",             pair); //a length word, then the 32 bytes
abiType("(uint128,uint128)", pair); //a tuple: two words
```

A type and a layout that do not fit — a tuple type of three members over a struct of two fields, an array type over a struct, a word type over a layout of no static size — are rejected when the type is made.

### Without a Type

A layout alone — `abiEncodedItem(layout)`, a row's output, the inside of a struct whose type is not stated — is read by its own structure:

- **A struct is a tuple**, nested to any depth. At the top it is `abi.encode` of its fields, a parameter or return list, and an item alone is `abi.encode` of that one value.
- **A bytes item over a layout, without a length prefix, is that layout** with the item's conversion applied: `binary-layout` serializes the two alike. So `{ binary: "bytes", layout: struct }` alone is `abi.encode` of one tuple — a function returning one struct.
- **An array is `T[k]`** if its `length` is a number and **`T[]`** otherwise.
- **Any other item of a static size** is encoded in place: left-padded to a word if it is shorter than one, an `int` sign-extended, and as it is if it fills whole words. An item longer than a word that does not fill whole words is rejected.
- **Any other item** is a `bytes`: a bytes item without a `size`, say, and `stringItem`, UTF-8 text of any length. A bytes item with a length prefix is always a `bytes`, also over content of a static size.

Where that reading is not the encoding, state the type: `abiEncodedItem(abiType("bytes32", layout))` is one value under its type, and under a list of types (`"uint256,bytes"` over a struct) the list its fields make. Inside a layout, where no type can be stated, three items say it:

| Item | What it is |
|------|------------|
| `abiBytesItem({ layout? })` | a `bytes` over raw bytes, or over what a layout serializes to, of a static size or not (an `AbiBytesItem<L>`) |
| `abiLengthItem` | the ABI's length word, the length prefix that makes `abiBytesItem` a `bytes` (an `AbiLengthItem`) |
| `bytesNItem(N)` | a `bytesN` on its word, padded on the right |

**A fixed item** keeps the type it would have without `fixed` and encodes its constant: `{ ...stringItem, fixed }` is still a `string`, and without a type a fixed bytes item is a word only if it states a `size`. Reading checks the bytes and surfaces what the item does.

**Decoding is strict.** Bytes decode only if they are what the decoded value encodes to: every tail where the one before it ended, padding zeroed, nothing trailing. A compiler's encoder always produces that, but an on-chain decoder tolerates more, so return, revert or log data assembled by hand may fail to decode here though a contract would accept it. Offsets and lengths are read as four bytes, so one of 4 GiB or more is rejected.

## ERC20

`erc20(address, kind?)` provides `name`, `symbol`, `decimals`, `totalSupply`, `balanceOf`, `transfer`, `transferFrom`, `approve` and `allowance`:

```ts
import { createPublicClient, http } from "viem";
import { mainnet } from "viem/chains";
import { Usdc, usdc } from "@onrail-xyz/common";
import { erc20, createQuery } from "@onrail-xyz/evm";

const client = createPublicClient({ chain: mainnet, transport: http() });
const query = createQuery(client);
const token = erc20("0xA0b8...eB48", Usdc);

//reads go into a query
const [[name, decimals, balance]] = await query([
  token.name(),
  token.decimals(),
  token.balanceOf({ owner: "0xd8dA...6045" }), //=> Amount<UsdcKind>
]);

//writes are calls for viem to send
const approveTx  = token.approve({ spender: spenderAddr, value: usdc(1000) });
const transferTx = token.transfer({ to: toAddr, value: usdc(500) });
```

- **The kind** types amounts as `Amount`s of it (`@onrail-xyz/amount`). Without one they are `bigint`s.
- **`erc20Spec(kind?)`** is the spec behind `erc20`, for a contract that is an ERC-20 and more to spread into its own, as the [nutshell](#in-a-nutshell) does.
- **`erc20Events(kind?)`** lists `Transfer` and `Approval` as variants for `buildParseEvent`.
- **`allowanceAdjusters(address, kind?)`** provides `increaseAllowance` and `decreaseAllowance`, with `allowanceAdjustersSpec` behind it. The two are OpenZeppelin's extension and not ERC-20's, hence a spec of their own: OpenZeppelin 5.0 dropped them, while USDC and most tokens built on earlier releases implement them.

## ERC721

`erc721(address, idLayout?)` provides `balanceOf`, `ownerOf`, `safeTransferFromWithData` (the overload of `safeTransferFrom` that takes `data`), `safeTransferFrom`, `transferFrom`, `approve`, `setApprovalForAll`, `getApproved` and `isApprovedForAll`, with `erc721Spec(idLayout?)` behind it. The ERC's two optional extensions have contracts and specs of their own: `erc721Metadata` (`name`, `symbol`, `tokenURI`) and `erc721Enumerable` (`totalSupply`, `tokenByIndex`, `tokenOfOwnerByIndex`), over `erc721MetadataSpec` and `erc721EnumerableSpec`.

```ts
import { erc721, erc721Events, erc20Events, buildParseEvent, toViemTx } from "@onrail-xyz/evm";

const nft = erc721(collection);

const [[owner, approved]] = await query([
  nft.ownerOf({ tokenId: 42n }),
  nft.getApproved({ tokenId: 42n }),
]);

const hash = await walletClient.sendTransaction(
  toViemTx(nft.safeTransferFrom({ from: me, to: recipient, tokenId: 42n })));

//ids that are counted up from zero fit a number
const numbered = erc721(collection, { binary: "uint", size: 4 });
numbered.ownerOf({ tokenId: 42 });
```

- **A token id** is a `uint256` and a bigint. A collection whose ids are something more specific gives them a layout, a narrower integer or an item with a conversion, and every id goes in and comes out through it. All the functions above and `erc721Events` take that layout.
- **`erc721Events`** lists `Transfer`, `Approval` and `ApprovalForAll` as variants for `buildParseEvent`. The first two have the signatures of ERC-20's and index one param more, so one parser can hold both standards' events once one side has keys of its own:

```ts
const [transfer, approval, approvalForAll] = erc721Events();
const parseEvent = buildParseEvent([
  ...erc20Events(Usdc),
  [["NftTransfer", transfer[0]], transfer[1]],
  [["NftApproval", approval[0]], approval[1]],
  approvalForAll,
]);
parseEvent(log);
//=> { event: "Transfer", from, to, value } | { event: "NftTransfer", from, to, tokenId } | ...
```

## EIP-2612 Permit

### On-Chain Calls

`permit(address, kind?)` provides `permit`, `nonces` and `DOMAIN_SEPARATOR`, with `permitSpec(kind?)` as the spec behind it:

```ts
import { permit } from "@onrail-xyz/evm";

const p = permit("0xA0b8...eB48", Usdc);

//the domain separator and the nonce, read in one query
const [[domainSeparator, nonce]] = await query([
  p.DOMAIN_SEPARATOR(),
  p.nonces({ owner: ownerAddr }),
]);

//the permit, as a call for viem to send
const tx = p.permit({
  owner: ownerAddr, spender: spenderAddr, value: usdc(1000),
  deadline: new Date("2030-01-01"), signature,
});
```

- **`deadline`** is a `Date` or `"infinity"`. The latter encodes as uint32's max, the end of the unix-seconds range, and not as uint256's, so that a narrower deadline field can carry it too; on decoding, it and everything above it (the maxed out uint256 included) mean "never expires".
- **`signature`** is the 65 packed bytes a signer returns (`hex.decode(await walletClient.signTypedData(...))`); the spec spreads them over the `v`, `r`, `s` words the Solidity signature takes, so nothing is split by hand.

The items behind the two, and their relatives, serve other specs as well:

| Item | What it is |
|------|------------|
| `deadlineItem` | a word-wide timestamp saturating at `"infinity"` (a `Deadline`) |
| `evmTimestampItem` | the same word without the sentinel |
| `abiSignatureItem` | a signature on the `v`, `r`, `s` words |
| `signatureItem` | the 65 packed bytes as they are |
| `compactSignatureItem` | EIP-2098's 64-byte form |
| `signatureLayout`, `abiSignatureLayout` | the structs behind the items — `r`, `s`, `v` packed, and `v`, `r`, `s` on words |
| `signatureSize` | those 65 bytes |

All three signature items type the signature as the packed bytes.

### Off-Chain Message Composition

A permit is signed against the token's EIP-712 domain, which is recovered from the chain, composed into a message and handed to viem for signing:

```ts
import { composePermitMsg, guessEip712Domain, toViemTypedData } from "@onrail-xyz/evm";

const domain = guessEip712Domain(
  tokenName, contractAddress, chainId, domainSeparator,
);

const permitData = composePermitMsg(
  owner, spender, amount, domain, nonce,
  deadline, //optional, defaults to "infinity"
);

const signature = await walletClient.signTypedData(toViemTypedData(permitData));
```

- **`guessEip712Domain`** reconstructs the EIP-712 domain from on-chain data by trying version guesses against the domain separator hash — `"1"`, `"2"` and `"0"` unless a list is passed as the last argument — and throws if none matches. It takes the chain id as a `number` (viem's `getChainId()`) or a `bigint`, and the domain it returns carries it as the `uint256` word, a `bigint`. It covers the `{ name, chainId, verifyingContract }` domain with an optional version, i.e. tokens following EIP-2612's reference implementation.
- **`composePermitMsg`** builds an EIP-2612 permit. Only EIP-2612 is covered — DAI-style permits (`nonce`/`expiry`/`allowed` instead of `value`/`deadline`, and hence a different struct and selector) need their own spec.
- **`toViemTypedData`** hands a composed message to viem, which wants `bytes32` values (the domain's `salt`, an EIP-3009 `nonce`) as hex where a composed message keeps them as byte arrays. viem also takes `types.EIP712Domain` as the exact list of the domain's fields. A composed message's list is filtered at run time, so its type cannot say which fields are present; it is withheld from the result's type (the value keeps it), and viem accepts the domain as it is. A list typed as a tuple is passed on, and viem checks the domain against it.

A message is an `Eip712Message<F>`, the object its `Eip712Field` list describes, and a composed one an `Eip712Data` (`Eip2612Message`/`Eip2612Data` for a permit) with an `Eip712Domain`; `toViemTypedData` returns a `ViemTypedData<T>`, and `eip712DomainType(domain)` is the domain's field list as viem derives it.

### `encodeData` as a Layout

`eip712EncodeDataLayout(fields)` spells a struct's `encodeData` as a layout, an `Eip712EncodeDataLayout<F>`: each atomic field (`bool`, `address`, `uintN`, `intN`, `bytesN`) on a word, in field order.

```ts
const transferLayout = eip712EncodeDataLayout([
  { name: "to",    type: "address" },
  { name: "value", type: "uint256" },
]);

const encoded = serialize(transferLayout, { to, value: 5n }); //two words
const message = deserialize(transferLayout, encoded);         //=> { to, value: 5n }
```

Serializing a message through it yields the bytes `hashStruct` hashes after the type hash, and deserializing derives a message from any data that already has a word-per-field layout — a command a contract also accepts through its ABI, say — so the message need not be composed by hand. It is atomic-only: a dynamic, array or struct-typed field takes a word holding a hash rather than the value, which the layout does not compute, so a field list with one is rejected.

## EIP-3009 Authorizations

[EIP-3009](https://eips.ethereum.org/EIPS/eip-3009) moves tokens on the holder's signature alone: whoever submits the authorization pays the gas, and the receiving variant additionally requires the submitter to be the recipient. `erc3009(address, kind?)` provides `authorizationState`, `transferWithAuthorization`, `receiveWithAuthorization` and `cancelAuthorization`, with `erc3009Spec(kind?)` as the spec behind it; USDC implements the standard.

```ts
import { hex } from "@onrail-xyz/utils";
import {
  erc3009, composeTransferWithAuthorizationMsg, composeCancelAuthorizationMsg,
  randomAuthorizationNonce, toViemTypedData,
} from "@onrail-xyz/evm";

const nonce = randomAuthorizationNonce();
const authorization = composeTransferWithAuthorizationMsg(
  holder, recipient, amount, domain, nonce,
  validBefore, //optional, defaults to "infinity"
  validAfter,  //optional, defaults to the epoch, i.e. valid immediately
);
const signature = await walletClient.signTypedData(toViemTypedData(authorization));

const a = erc3009("0xA0b8...eB48", Usdc);
const tx = a.transferWithAuthorization({
  from: holder, to: recipient, value: amount, validAfter, validBefore, nonce,
  signature: hex.decode(signature),
});

//a pending authorization is revoked by its holder through a second signature
const cancellation = composeCancelAuthorizationMsg(holder, domain, nonce);
```

`composeReceiveWithAuthorizationMsg` is the receiving variant's twin, taking the same arguments; the messages are `Eip3009AuthorizationMessage` and `Eip3009CancelMessage`.

Nonces are 32 random bytes rather than a counter, so several authorizations can stand at once and composing one needs no chain state; `authorizationState({ authorizer, nonce })` reads whether a nonce has been used or canceled, and `erc3009Events` lists the standard's `AuthorizationUsed` / `AuthorizationCanceled` for `buildParseEvent`. The standard leaves revert reasons to implementations, so none are listed.

## Multicall3

`multicall3({ address?, nativeKind?, gasKind? })` provides every function of [Multicall3](https://www.multicall3.com/): the six that batch calls, from `aggregate` to `aggregate3Value`, and its reads of the block and of the chain, such as `getEthBalance`, `getBasefee` and `getCurrentBlockTimestamp`. `multicall3Spec({ nativeKind?, gasKind? })` is the spec behind it.

```ts
import { Usdc, Eth, Gas, gas } from "@onrail-xyz/common";
import { createQuery, erc20, multicall3 } from "@onrail-xyz/evm";

const query = createQuery(client);
const token = erc20("0xA0b8...eB48", Usdc);
const chain = multicall3({ nativeKind: Eth, gasKind: Gas });

//Multicall3's own reads go into a query like any other: ETH next to a token, from one block
const [[tokens, ether, baseFee]] = await query([
  token.balanceOf({ owner }),           //=> Amount<UsdcKind>
  chain.getEthBalance({ addr: owner }), //=> Amount<EthKind>
  chain.getBasefee(),                   //=> Rate<EthKind, GasKind>
]);
const burned = gas(21_000).mul(baseFee); //=> Amount<EthKind>
```

- **`address`** defaults to `multicall3Address`, where the contract sits on nearly every chain.
- **`nativeKind` and `gasKind`** are the kinds of the chain's native token and of gas: `Eth` and `Gas` from `@onrail-xyz/common`, unless you keep kinds per chain. A value is typed where every kind it involves is given, and is a `bigint` otherwise. A balance or a call's value is an `Amount` of the native kind and a gas limit an `Amount` of the gas kind; the base fee, a price, is a `Rate` of the one over the other and takes both. The timestamp is a `Date`.
- **A wrapper** that passes options on constrains them to `Multicall3Opts`, or to `Multicall3SpecOpts` for the spec.
- **`multicall3Vocabulary(nativeKind?)`** holds the contract's structs (`Call`, `Call3`, `Call3Value`, `Result`) for a [vocabulary](#vocabularies) of your own to spread in.

Of the six batch functions, `aggregate3` and `aggregate3Value` are the ones to call. The four before them are the interfaces of Multicall and Multicall2, which the contract keeps for callers written against those, and they are in the spec so that calldata sent to them reads back too. What they return beyond the results, the block's number, a batch gets from `getBlockNumber` as one of its calls. The `blockHash` that `blockAndAggregate` and `tryBlockAndAggregate` return is always zero: the EVM has no hash for the block it is executing.

A batch function serves two uses. Run in an `eth_call`, which is what a query does with `aggregate3`, it is read for what it returns; sent as a transaction it batches what its calls do, and nobody reads what it returns, since a receipt holds none of it. Its call serves both, and calldata reads back into the batch:

```ts
const calls = [{ target: tokenAddr, allowFailure: false, callData }];

const batch = chain.aggregate3({ calls });
await walletClient.sendTransaction(toViemTx(batch));

const parseCall = buildParseCall(multicall3Spec());
parseCall(batch.data);
//=> { function: "aggregate3", calls }
```

A transaction's calls reach their targets from Multicall3 as a query's do, so a batch cannot act for its sender: a token approved to Multicall3 is anyone's to take.

## Batched Queries

`createQuery(client)` returns a `query` function that batches arbitrary calls into a single [Multicall3](https://www.multicall3.com/) request and returns the results together with the block they were read from — so all reads come from the same point in time. The request goes to the address that the client's chain config states for Multicall3, and to `multicall3Address` where it states none.

Consistency is not merely a matter of batching: the block tag is first resolved to a block hash, and the batch is then executed against that hash with `requireCanonical`, so a reorg fails the query (and is retried) instead of silently mixing states. This requires an RPC that supports [EIP-1898](https://eips.ethereum.org/EIPS/eip-1898) block hash parameters, plus archive state for blocks beyond the pruning window.

Every call reaches its target from Multicall3, so a function that looks at its caller sees Multicall3's address as `msg.sender`, never yours. A query therefore cannot rehearse a transaction of your own.

```ts
import { createPublicClient, http } from "viem";
import { mainnet } from "viem/chains";
import { createQuery, erc20 } from "@onrail-xyz/evm";

const client = createPublicClient({ chain: mainnet, transport: http() });
const query = createQuery(client);

const token = erc20("0xA0b8...eB48", Usdc);

const [[balance, allowance], blockNumber, blockHash, blockTime] = await query(
  [
    token.balanceOf({ owner: "0xd8dA...6045" }),
    token.allowance({ owner: "0xd8dA...6045", spender: "0xBEEF...0000" }),
  ],
  "latest",
);
```

The block can also be given as a number, as `"finalized"`, or as a block hash — the latter pins the query directly and hence yields the results only, without the block meta tuple. The types follow: the block is a `BlockSpec`, the results a `QueryResult` or `QueryResultWithMeta`, and `Query` is the function `createQuery` returns.

A call is a `QueryCall`: a target and calldata, as a spec's method returns it or written by hand, where `callItem(name, params)` is the calldata's layout. Without an `output` the result is the returned bytes. With one it is what the returned bytes deserialize to through that layout. The bytes are an ABI encoding, so the layout is an `abiEncodedItem(…)` unless a plain one already reads them, as an item that fills a word does.

```ts
const balanceOf = callItem("balanceOf", { owner: "address" });
const data      = serialize(balanceOf, { owner });

const [[rawBytes, amount]] = await query(
  [
    { to: tokenAddr, data },                              //the returned bytes
    { to: tokenAddr, data, output: evmAmountItem(Usdc) }, //read through the output
  ],
  "latest",
);
```

A reverting call fails the whole query unless it opts into `allowFailure`, which turns its result into a `{ success, data }` pair — with the raw revert data on failure — while the rest of the batch is unaffected:

```ts
const allowance = callItem("allowance", { owner: "address", spender: "address" });

const [[maybeAllowance]] = await query([
  { to: tokenAddr, data: serialize(allowance, { owner, spender }),
    output: evmAmountItem(Usdc), allowFailure: true },
]);
if (maybeAllowance.success)
  console.log(maybeAllowance.data);
```

## EVM Layout Primitives

The plumbing that the rest of the package is built on. Layout items for EVM's 32-byte word-aligned world, function selector helpers, and storage slot computation — all plugging into `@onrail-xyz/binary-layout`.

```ts
import { boolItem } from "@onrail-xyz/binary-layout";
import {
  uint256Item, addressItem, bytesNItem, selectorOf, selectorEnumItem,
  selectorLayout, mappingSlot, paddedWordLayout, paddedFields,
} from "@onrail-xyz/evm";

//a 4-byte function selector; the signature must be canonical: no parameter names, no
//  whitespace, and no type aliases (`uint256`, not `uint`)
const sel = selectorOf("transfer(address,uint256)");

//a struct behind a function selector
const transferLayout = selectorLayout("transfer(address,uint256)")({
  to:    paddedWordLayout(addressItem),
  value: uint256Item,
});

//the ABI's bytes4 on its word: right-padded, unlike everything else on one
const tag = bytesNItem(4);

//...or with content: an item of 4 bytes in place of the width, here selectors named by function
const op = bytesNItem(selectorEnumItem(["pause()", "unpause(uint256)"])); //"pause" | "unpause"

//the storage slot of a Solidity mapping's value
const slot = mappingSlot(key, declarationSlot);

//every field of a struct on a word of its own: the ABI's static parameter list
const staticParams = paddedFields({ to: addressItem, value: uint256Item, flag: boolItem() });
```

**Storage slots:** `mappingSlot(key, slot)` hashes `key . slot` for a value-type key, padded to the word the way Solidity pads its type, which the key's JS type (a `MappingKey`) names:

| Key | Padded as |
|-----|-----------|
| `bigint`, `number` | an integer, right-aligned, a negative one sign-extended |
| `boolean` | a bool, right-aligned |
| `Address` | an address, right-aligned |
| `Uint8Array` | a `bytesN`, left-aligned, so a full word is itself |

Chain the calls for nested mappings; `string`/`bytes` keys are hashed unpadded and are not covered. `keccakSlot(slot)` yields the first element's slot of a dynamic array.

**More items:**

| Item | What it is |
|------|------------|
| `addressItem` | an address as its 20 bytes (an `AddressItem`), surfacing the EIP-55 checksummed spelling viem's decoders return — a lowercase one would make the same word decode to two strings that compare unequal. Either spelling is accepted on the way in; `addressConversion` is the conversion it carries |
| `uint256Item` | a `uint256` as a `bigint` |
| `evmAmountItem(kind?)` | an amount on a word: an `Amount<K>` given a kind, a `bigint` otherwise. A narrower amount is `amountItem(size, kind)` from `@onrail-xyz/common` |
| `stringItem` | UTF-8 text of any length as a `string` |
| `abiAddressItem`, `abiBoolItem` | an address and a bool on their words, for a word layout built by hand; under `abiEncodedItem`, and so in a spec, `addressItem` and `boolItem()` are padded for you |
| `sigHashOf(sig)` | the hash of a signature: an event's topic0, and a selector is its first four bytes |
| `selectorItem(sig)` | a selector as a fixed constant |
| `selectorIdOf(sig)` | a selector as the big-endian integer it is on the wire |
| `selectorEnumItem(sigs)` | an enum over 4-byte selectors that surfaces each by its function's name, so overloads, sharing a name, are rejected |
| `paddedWordLayout(item)` | the item on a word, a `PaddedWordLayout<T>` — for a signed one a `SignedWordItem`, sign-extended onto the word |
| `paddedFields(struct)` | every field on a word of its own, a `PaddedFields<S>` |
| `bytesNItem(N)`, `bytesNItem(item)` | a `BytesNItem<N>`, and a `RightPaddedItem<I>` over an item's content (read in wire order, so an integer item in it must be big-endian, as the default is) |

**Constants:** `wordSize` (32), `addressSize` (20), `selectorLength` (4).

## Hashing

`keccak256` is re-exported from [@noble/hashes](https://github.com/paulmillr/noble-hashes), bytes in and bytes out, where viem's own speaks hex:

```ts
import { keccak256 } from "@onrail-xyz/evm";
```

It is the pre-standardization padding Ethereum uses, not SHA3-256 — the two disagree on every input.

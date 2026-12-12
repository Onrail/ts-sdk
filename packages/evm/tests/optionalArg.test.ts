import { describe, it } from "node:test";
import type { Address } from "viem";
import type { RoUint8Array, OptionalArg } from "@onrail-xyz/utils";
import type { DeriveType } from "@onrail-xyz/binary-layout";
import type { Amount, KindWithAtomic } from "@onrail-xyz/amount";
import type { AmountItem } from "@onrail-xyz/common";
import { Usdc, Eth, Gas } from "@onrail-xyz/common";
import type { AbiAmount, ContractMethods, Multicall3Opts } from "../src/index.js";
import { abiBytesItem, abiAmount, evmAmountItem, erc20Spec, erc20,
         erc20Events, allowanceAdjustersSpec, allowanceAdjusters,
         permitSpec, permit, erc3009Spec, erc3009,
         erc721Spec, erc721, erc721Events, erc721MetadataSpec,
         erc721Metadata, erc721EnumerableSpec, erc721Enumerable,
         multicall3Vocabulary, multicall3Spec, multicall3 } from "../src/index.js";
import { pinEq, typeOnly } from "./typeAssert.js";

type UsdcKind = typeof Usdc;
type EthKind  = typeof Eth;
type GasKind  = typeof Gas;
type BothKinds = { nativeKind: EthKind; gasKind: GasKind };

const uint8 = { binary: "uint", size: 1 } as const;

describe("options and kinds that may be absent", () => {
  //regression: `{ layout: maybeLayout }` inferred the layout without its undefined wherever `?`
  //  re-added it, and the payload claimed the layout's type while arriving as raw bytes
  it("abiBytesItem types either payload", () => {
    const maybe = abiBytesItem({ layout: undefined as typeof uint8 | undefined });
    const given = abiBytesItem({ layout: uint8 }), raw = abiBytesItem();
    pinEq<DeriveType<typeof maybe>, number | RoUint8Array>(true);
    pinEq<DeriveType<typeof given>, number>(true);
    pinEq<DeriveType<typeof raw>,   RoUint8Array>(true);
    const declared = abiBytesItem({} as { layout?: typeof uint8 });
    pinEq<DeriveType<typeof declared>, number | RoUint8Array>(true);
  });
  it("abiAmount types the union the kind may yield", () => {
    const maybe = abiAmount("uint256", undefined as UsdcKind | undefined);
    const given = abiAmount("uint256", Usdc);
    pinEq<DeriveType<typeof maybe.layout>, Amount<UsdcKind> | bigint>(true);
    pinEq<DeriveType<typeof given.layout>, Amount<UsdcKind>>(true);
  });
  it("multicall3 types the union a kind in its options may yield", () => {
    type Balance<T extends { getEthBalance: (...args: any) => { output: any } }> =
      DeriveType<ReturnType<T["getEthBalance"]>["output"]>;
    const maybe    = multicall3({ nativeKind: undefined as EthKind | undefined });
    const declared = multicall3({} as { nativeKind?: EthKind });
    const given    = multicall3({ nativeKind: Eth });
    const unset    = multicall3({ nativeKind: undefined }), none = multicall3();
    pinEq<Balance<typeof maybe>,    Amount<EthKind> | bigint>(true);
    pinEq<Balance<typeof declared>, Amount<EthKind> | bigint>(true);
    pinEq<Balance<typeof given>,    Amount<EthKind>>(true);
    pinEq<Balance<typeof unset>,    bigint>(true);
    pinEq<typeof unset, typeof none>(true);
    pinEq<typeof none, ReturnType<typeof multicall3<{}>>>(true);
  });
});

//regression: the kind had a default, which tsc chooses only where it has no candidate, and the
//  call's expected type yields one. So K came from the annotation while the call passed no kind:
//    const token: ReturnType<typeof erc20<UsdcKind>> =
//      erc20(address); //typechecked; the token's amounts are bigints
//  A function that declares its return type and forgets the kind in its body is the same thing
describe("a kind left out under an annotation", () => {
  const address = "0x0000000000000000000000000000000000000001" as Address;
  type Id = typeof uint8;

  it("is rejected by the amount type and item", () => {
    typeOnly(() => {
      // @ts-expect-error - without a kind the value is a bigint
      const type: AbiAmount<"uint256", UsdcKind, 32> = abiAmount("uint256");
      // @ts-expect-error
      const item: AmountItem<32, UsdcKind> = evmAmountItem();
    });
  });
  it("is rejected by the specs and events", () => {
    typeOnly(() => {
      // @ts-expect-error
      const a: ReturnType<typeof erc20Spec<UsdcKind>> = erc20Spec();
      // @ts-expect-error
      const b: ReturnType<typeof erc20Events<UsdcKind>> = erc20Events();
      // @ts-expect-error
      const c: ReturnType<typeof allowanceAdjustersSpec<UsdcKind>> = allowanceAdjustersSpec();
      // @ts-expect-error
      const d: ReturnType<typeof permitSpec<UsdcKind>> = permitSpec();
      // @ts-expect-error
      const e: ReturnType<typeof erc3009Spec<UsdcKind>> = erc3009Spec();
      // @ts-expect-error
      const f: ReturnType<typeof multicall3Vocabulary<EthKind>> = multicall3Vocabulary();
      // @ts-expect-error
      const g: ReturnType<typeof multicall3Spec<BothKinds>> = multicall3Spec();
      // @ts-expect-error - nor does it supply the second of two
      const h: ReturnType<typeof multicall3Spec<BothKinds>> = multicall3Spec({ nativeKind: Eth });
    });
  });
  it("is rejected by the contracts", () => {
    typeOnly(() => {
      // @ts-expect-error
      const a: ReturnType<typeof erc20<UsdcKind>> = erc20(address);
      // @ts-expect-error
      const b: ReturnType<typeof allowanceAdjusters<UsdcKind>> = allowanceAdjusters(address);
      // @ts-expect-error
      const c: ReturnType<typeof permit<UsdcKind>> = permit(address);
      // @ts-expect-error
      const d: ReturnType<typeof erc3009<UsdcKind>> = erc3009(address);
      // @ts-expect-error
      const e: ReturnType<typeof multicall3<BothKinds>> = multicall3();
      // @ts-expect-error
      const f: ReturnType<typeof multicall3<BothKinds>> = multicall3({ address, nativeKind: Eth });
      const declared = (): ReturnType<typeof erc20<UsdcKind>> =>
        // @ts-expect-error - the body forgot the kind
        erc20(address);
    });
  });
  it("is rejected for a token id's layout as well", () => {
    typeOnly(() => {
      // @ts-expect-error - without a layout an id is a bigint
      const a: ReturnType<typeof erc721Spec<Id>> = erc721Spec();
      // @ts-expect-error
      const b: ReturnType<typeof erc721Events<Id>> = erc721Events();
      // @ts-expect-error
      const c: ReturnType<typeof erc721MetadataSpec<Id>> = erc721MetadataSpec();
      // @ts-expect-error
      const d: ReturnType<typeof erc721EnumerableSpec<Id>> = erc721EnumerableSpec();
      // @ts-expect-error
      const e: ReturnType<typeof erc721<Id>> = erc721(address);
      // @ts-expect-error
      const f: ReturnType<typeof erc721Metadata<Id>> = erc721Metadata(address);
      // @ts-expect-error
      const g: ReturnType<typeof erc721Enumerable<Id>> = erc721Enumerable(address);
    });
  });
  //abiBytesItem keeps a default: its opts cannot be inferred from the call's expected type
  it("is rejected by a factory that defaults its opts", () => {
    typeOnly(() => {
      // @ts-expect-error - without a layout the payload is bytes
      const item: ReturnType<typeof abiBytesItem<{ layout: Id }>> = abiBytesItem();
    });
  });
  it("leaves the three results as they were", () => {
    const none = erc20(address), given = erc20(address, Usdc);
    const maybe = erc20(address, undefined as UsdcKind | undefined);
    type Value<T extends { transfer: (...args: any) => unknown }> =
      Parameters<T["transfer"]>[0]["value"];
    pinEq<Value<typeof none>,  bigint>(true);
    pinEq<Value<typeof given>, Amount<UsdcKind>>(true);
    pinEq<Value<typeof maybe>, Amount<UsdcKind> | bigint>(true);
    pinEq<typeof none, ContractMethods<ReturnType<typeof erc20Spec<undefined>>>>(true);
  });
  it("leaves a wrapper its kind, forwarded whole", () => {
    const wrapped = <const K extends KindWithAtomic | undefined>(...kind: OptionalArg<K>) =>
      erc20(address, ...kind);
    const given = wrapped(Usdc);
    pinEq<typeof given, ReturnType<typeof erc20<UsdcKind>>>(true);
  });
  it("leaves a wrapper multicall3's options, forwarded whole", () => {
    const forward = <const O extends Multicall3Opts>(...opts: OptionalArg<O>) =>
      [multicall3Spec(...opts), multicall3(...opts)] as const;
    const [spec, contract] = forward({ address, nativeKind: Eth });
    pinEq<typeof spec, ReturnType<typeof multicall3Spec<{ nativeKind: EthKind }>>>(true);
    pinEq<typeof contract, ReturnType<typeof multicall3<{ nativeKind: EthKind }>>>(true);
  });
  it("keeps the kindless types inside a literal that has an expected type", () => {
    const alone = evmAmountItem();
    const inLiteral = { amount: evmAmountItem() } satisfies { amount: object };
    pinEq<typeof inLiteral.amount, typeof alone>(true);
  });
});

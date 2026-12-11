import { describe, it } from "node:test";
import type { Address, Lamports } from "@solana/kit";
import { createSolanaRpc } from "@solana/kit";
import type { OptionalArg } from "@onrail-xyz/utils";
import type { Layout, DeriveType } from "@onrail-xyz/binary-layout";
import type { Amount, KindWithAtomic } from "@onrail-xyz/amount";
import { Usdc, Sol } from "@onrail-xyz/common";
import type { Client, AccountInfo, BoundClient, AccountGetter,
              MintAccount, TokenAccount, DurableNonceAccount, LamportsItem } from "../src/index.js";
import { svmAmountItem, lamportsItem, cOptionLamportsItem,
         vecBytesItem, mintAccountLayout,
         tokenAccountLayout, durableNonceAccountLayout,
         minimumBalanceForRentExemption, getAccountInfo,
         getBalance, getMint, getTokenAccount,
         getTokenBalance, getDurableNonceAccount, bindClient } from "../src/index.js";
import { pinEq, typeOnly } from "./typeAssert.js";

type UsdcKind = typeof Usdc;
type SolKind  = typeof Sol;

//the kind parameters forward through every layer as OptionalArg, so a concrete kind stays exact
//  and one that may be absent yields the union the runtime returns
describe("kinds forwarded through svm", () => {
  it("svmAmountItem", () => {
    const given = svmAmountItem(Usdc), maybe = svmAmountItem(undefined as UsdcKind | undefined);
    pinEq<DeriveType<typeof given>, Amount<UsdcKind>>(true);
    pinEq<DeriveType<typeof maybe>, Amount<UsdcKind> | bigint>(true);
  });
  it("tokenAccountLayout takes two", () => {
    const both   = tokenAccountLayout(Usdc, Sol);
    const maybeS = tokenAccountLayout(Usdc, undefined as SolKind | undefined);
    pinEq<DeriveType<typeof both>["amount"], Amount<UsdcKind>>(true);
    pinEq<DeriveType<typeof maybeS>["amount"], Amount<UsdcKind>>(true);
    pinEq<DeriveType<typeof maybeS>["isNative"], Amount<SolKind> | Lamports | undefined>(true);
  });
  //regression: the signature for one kind took it as a plain parameter, which a forwarded
  //  `...kind` does not fit. The call went to the signature for a kind and the parameter after
  //  it, which had nothing to infer that parameter from: mintAccountLayout's supply had
  //  `size: number`, and without a kind derived `number | bigint`
  it("a kind forwarded alone leaves the parameter after it left out", () => {
    const forward = <const K extends KindWithAtomic | undefined>(...kind: OptionalArg<K>) =>
      [svmAmountItem(...kind), tokenAccountLayout(...kind)] as const;
    const [item, layout] = forward(Usdc);
    pinEq<typeof item, ReturnType<typeof svmAmountItem<UsdcKind, 8>>>(true);
    pinEq<typeof layout, ReturnType<typeof tokenAccountLayout<UsdcKind, undefined>>>(true);
    const plain = mintAccountLayout(), mint = mintAccountLayout(Usdc);
    pinEq<typeof mint.supply.size, 8>(true);
    pinEq<DeriveType<typeof plain>["supply"], bigint>(true);
    pinEq<DeriveType<typeof mint>["supply"], Amount<UsdcKind>>(true);
  });
  it("a bound client keeps a concrete token kind exact", () => {
    //never called: building the getters is all the pins need
    const client = bindClient(createSolanaRpc("http://localhost:8899"), Sol);
    const getter = client.getTokenAccount(Usdc);
    type Account = Awaited<ReturnType<typeof getter<Address>>>;
    pinEq<Account, TokenAccount<UsdcKind, SolKind> | undefined>(true);
    const maybeGetter = client.getTokenAccount(undefined as UsdcKind | undefined);
    type MaybeAccount = Awaited<ReturnType<typeof maybeGetter<Address>>>;
    pinEq<MaybeAccount, TokenAccount<UsdcKind | undefined, SolKind> | undefined>(true);
  });
});

//regression: the kind had a default, which tsc chooses only where it has no candidate, and the
//  call's expected type yields one. So KS came from the annotation while the call passed no kind:
//    const balance: Promise<Amount<SolKind> | undefined> =
//      getBalance(client, address); //typechecked; it resolves to lamports
describe("a kind left out under an annotation", () => {
  const client  = undefined as unknown as Client;
  const address = "11111111111111111111111111111111" as Address;

  it("is rejected by the items and layouts", () => {
    typeOnly(() => {
      // @ts-expect-error - without a kind the item has no conversion
      const a: ReturnType<typeof svmAmountItem<UsdcKind>> = svmAmountItem();
      // @ts-expect-error - nor does it supply the size
      const b: ReturnType<typeof svmAmountItem<UsdcKind, 4>> = svmAmountItem(Usdc);
      // @ts-expect-error
      const c: LamportsItem<SolKind> = lamportsItem();
      // @ts-expect-error
      const d: ReturnType<typeof cOptionLamportsItem<SolKind>> = cOptionLamportsItem();
      // @ts-expect-error
      const e: ReturnType<typeof mintAccountLayout<UsdcKind>> = mintAccountLayout();
      // @ts-expect-error
      const f: ReturnType<typeof tokenAccountLayout<UsdcKind, SolKind>> = tokenAccountLayout();
      // @ts-expect-error - nor does it supply the second of two
      const g: ReturnType<typeof tokenAccountLayout<UsdcKind, SolKind>> = tokenAccountLayout(Usdc);
      // @ts-expect-error
      const h: ReturnType<typeof durableNonceAccountLayout<SolKind>> = durableNonceAccountLayout();
      // @ts-expect-error
      const i: Amount<SolKind> = minimumBalanceForRentExemption(8);
    });
  });
  it("is rejected by the client's functions", () => {
    typeOnly(() => {
      // @ts-expect-error
      const a: Promise<AccountInfo<SolKind> | undefined> = getAccountInfo(client, address);
      // @ts-expect-error
      const b: Promise<Amount<SolKind> | undefined> = getBalance(client, address);
      // @ts-expect-error
      const c: Promise<MintAccount<UsdcKind> | undefined> = getMint(client, address);
      // @ts-expect-error
      const d: Promise<TokenAccount<UsdcKind, SolKind> | undefined> =
        getTokenAccount(client, address);
      // @ts-expect-error
      const e: Promise<TokenAccount<UsdcKind, SolKind> | undefined> =
        getTokenAccount(client, address, Usdc);
      // @ts-expect-error
      const f: Promise<Amount<UsdcKind> | undefined> = getTokenBalance(client, address);
      // @ts-expect-error
      const g: Promise<DurableNonceAccount<SolKind> | undefined> =
        getDurableNonceAccount(client, address);
      // @ts-expect-error
      const h: BoundClient<SolKind> = bindClient(client);
    });
  });
  it("leaves the results as they were", () => {
    typeOnly(() => {
      const none = getBalance(client, address), given = getBalance(client, address, Sol);
      const maybe = getBalance(client, address, undefined as SolKind | undefined);
      const many = getBalance(client, [address, address]);
      pinEq<typeof none,  Promise<Lamports | undefined>>(true);
      pinEq<typeof given, Promise<Amount<SolKind> | undefined>>(true);
      pinEq<typeof maybe, Promise<Amount<SolKind> | Lamports | undefined>>(true);
      pinEq<typeof many,  Promise<readonly [Lamports | undefined, Lamports | undefined]>>(true);
      const token = getTokenAccount(client, address, Usdc);
      pinEq<typeof token, Promise<TokenAccount<UsdcKind> | undefined>>(true);
      const balance = getTokenBalance(client, address);
      pinEq<typeof balance, Promise<bigint | undefined>>(true);
      const bound = bindClient(client);
      pinEq<typeof bound, BoundClient>(true);
    });
    const none = svmAmountItem(), sized = svmAmountItem(Usdc, 4);
    pinEq<typeof none.size,  8>(true);
    pinEq<typeof sized.size, 4>(true);
    type TokenOnly = DeriveType<ReturnType<typeof tokenAccountLayout<UsdcKind>>>;
    pinEq<TokenOnly, TokenAccount<UsdcKind>>(true);
  });
  //an export asserted as `Kindless & typeof _f` is unchecked: the intersection is assignable to
  //  `typeof _f`, so any first signature passes. The ones not pinned above are pinned here against
  //  the generic signature at undefined
  it("gives an asserted export's signature without a kind the generic one's result", () => {
    typeOnly(() => {
      const info  = getAccountInfo(client, address);
      const token = getTokenAccount(client, address);
      const nonce = getDurableNonceAccount(client, address);
      pinEq<typeof info,  ReturnType<typeof getAccountInfo<Address, undefined>>>(true);
      pinEq<typeof token, ReturnType<typeof getTokenAccount<Address, undefined, undefined>>>(true);
      pinEq<typeof nonce, ReturnType<typeof getDurableNonceAccount<Address, undefined>>>(true);
    });
    const layout = tokenAccountLayout();
    pinEq<typeof layout, ReturnType<typeof tokenAccountLayout<undefined, undefined>>>(true);
  });
  //regression: inside a literal that has an expected type the size was inferred from that
  //  type, `number`, and with a kind the item's type came out `never`
  it("keeps svmAmountItem's size inside a literal that has an expected type", () => {
    const layout = { plain: svmAmountItem(), usdc: svmAmountItem(Usdc) } satisfies Layout;
    const plain = svmAmountItem(), usdc = svmAmountItem(Usdc);
    pinEq<typeof layout.plain, typeof plain>(true);
    pinEq<typeof layout.usdc,  typeof usdc>(true);
    pinEq<DeriveType<typeof layout>["usdc"], Amount<UsdcKind>>(true);
  });
  //these keep a default. vecBytesItem's opts cannot be inferred from the call's expected type.
  //  A bound client's token getters reject the annotation when called at once or held under
  //  the `AccountGetter` alias
  it("is rejected where a default remains", () => {
    const bound = undefined as unknown as BoundClient<SolKind>;
    typeOnly(async () => {
      // @ts-expect-error
      const a: ReturnType<typeof vecBytesItem<{ binary: "uint", size: 1 }>> = vecBytesItem();
      // @ts-expect-error
      const b: AccountGetter<Amount<UsdcKind>> = bound.getTokenBalance();
      // @ts-expect-error
      const c: Amount<UsdcKind> | undefined = await bound.getTokenBalance()(address);
      // @ts-expect-error
      const d: MintAccount<UsdcKind> | undefined = await bound.getMint()(address);
      // @ts-expect-error
      const e: AccountGetter<TokenAccount<UsdcKind, SolKind>> = bound.getTokenAccount();
    });
  });
  //a known hole, left open: closing it costs `bindClient`'s literal of members its contextual
  //  typing. An error on `getter` means the hole is closed and this pin can go
  it("is supplied to a bound token getter by a hand-written function type", () => {
    const bound = undefined as unknown as BoundClient<SolKind>;
    typeOnly(() => {
      type Getter = (tokenAcc: Address) => Promise<Amount<UsdcKind> | undefined>;
      const getter: Getter = bound.getTokenBalance();
    });
  });
});

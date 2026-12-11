import { describe, it } from "node:test";
import type { Address } from "@solana/kit";
import type { Amount } from "@onrail-xyz/amount";
import { Usdc, Sol } from "@onrail-xyz/common";
import type { ForkSvm } from "../src/index.js";
import { createCurried } from "../src/index.js";
import { pinEq, typeOnly } from "./typeAssert.js";

type UsdcKind = typeof Usdc;
type SolKind  = typeof Sol;

//regression: the kind had a default, which tsc chooses only where it has no candidate, and the
//  call's expected type yields one. So KS came from the annotation while the call passed no kind:
//    const toolkit: ReturnType<typeof createCurried<SolKind>> =
//      createCurried(forkSvm); //typechecked; its balances are lamports
describe("a kind left out under an annotation", () => {
  const forkSvm = undefined as unknown as ForkSvm;
  const address = "11111111111111111111111111111111" as Address;

  it("is rejected by createCurried and its token balance getter", () => {
    typeOnly(() => {
      // @ts-expect-error
      const toolkit: ReturnType<typeof createCurried<SolKind>> = createCurried(forkSvm);
      const curried = createCurried(forkSvm, Sol);
      // @ts-expect-error
      const getter: (tokenAcc: Address) => Promise<Amount<UsdcKind>> = curried.getTokenBalance();
    });
  });
  it("leaves the results as they were", () => {
    typeOnly(() => {
      const plain = createCurried(forkSvm), curried = createCurried(forkSvm, Sol);
      pinEq<typeof plain,   ReturnType<typeof createCurried<undefined>>>(true);
      pinEq<typeof curried, ReturnType<typeof createCurried<SolKind>>>(true);
      const balance = curried.getBalance(address);
      const atomic  = curried.getTokenBalance()(address);
      const usdc    = curried.getTokenBalance(Usdc)(address);
      pinEq<typeof balance, Promise<Amount<SolKind>>>(true);
      pinEq<typeof atomic,  Promise<bigint>>(true);
      pinEq<typeof usdc,    Promise<Amount<UsdcKind>>>(true);
    });
  });
});

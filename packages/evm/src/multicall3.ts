import type { Address } from "viem";
import type { OptionalArg } from "@onrail-xyz/utils";
import { argOf, restOf } from "@onrail-xyz/utils";
import type { Kind, KindWithAtomic, SymbolsOf } from "@onrail-xyz/amount";
import { type RateItem, rateItem } from "@onrail-xyz/common";
import { wordSize, uint256Item, evmAmountItem } from "./layouting.js";
import { abiTuple, abiWith } from "./abi.js";
import { abiAmount, abiTimestamp } from "./abiExtensions.js";
import { type ContractMethods, contractFromSpec } from "./contract.js";

//Multicall3's deterministic deployment puts it at this address on nearly every chain; a few
//  (zkSync and friends) deviate
export const multicall3Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

//the base fee is a price, the native token's atomic unit per unit of gas. A rate takes both
//  kinds, so where either one is missing the price is the integer
type BaseFeeItem<K extends KindWithAtomic | undefined, G extends KindWithAtomic | undefined> =
  K extends Kind
  ? G extends Kind
    ? RateItem<typeof wordSize, K, G>
    : typeof uint256Item
  : typeof uint256Item;

const baseFeeItem = <
  const K extends KindWithAtomic | undefined,
  const G extends KindWithAtomic | undefined,
>(kind: K, gasKind: G) => (
  kind && gasKind
  ? rateItem(evmAmountItem(kind), gasKind, "atomic" as SymbolsOf<NonNullable<G>>)
  : uint256Item
) as BaseFeeItem<K, G>;

//the contract's structs under their Solidity names; the kind is that of the chain's native token
const _multicall3Vocabulary = <const K extends KindWithAtomic | undefined>(
  ...kind: OptionalArg<K>
) => {
  const value = abiAmount("uint256", ...kind);
  return {
    Call:       abiTuple({ target: "address",                              callData: "bytes" }),
    Call3:      abiTuple({ target: "address", allowFailure: "bool",        callData: "bytes" }),
    Call3Value: abiTuple({ target: "address", allowFailure: "bool", value, callData: "bytes" }),
    Result:     abiTuple({ success: "bool", returnData: "bytes" }),
  };
};
export const multicall3Vocabulary:
  typeof _multicall3Vocabulary<undefined> & typeof _multicall3Vocabulary = _multicall3Vocabulary;

//the kinds are the native token's and that of gas
const _multicall3Spec = <
  const K extends KindWithAtomic | undefined,
  const G extends KindWithAtomic | undefined,
>(...kinds: OptionalArg<K, OptionalArg<G>>) => {
  const kind       = argOf(kinds);
  const gasKind    = argOf(restOf(kinds));
  const amountItem = evmAmountItem(kind);
  const gasItem    = evmAmountItem(gasKind);
  const baseFee    = baseFeeItem(kind, gasKind);

  const { abiFunction, abiInline } = abiWith(multicall3Vocabulary(kind));

  const [blockData, blockResults] = [
    abiInline({ blockNumber: "uint256",                       returnData: "bytes[]"  }),
    abiInline({ blockNumber: "uint256", blockHash: "bytes32", returnData: "Result[]" }),
  ] as const;

  return [
    abiFunction("aggregate",            { calls: "Call[]" },                         blockData   ),
    abiFunction("tryAggregate",         { requireSuccess: "bool", calls: "Call[]" }, "Result[]"  ),
    abiFunction("tryBlockAndAggregate", { requireSuccess: "bool", calls: "Call[]" }, blockResults),
    abiFunction("blockAndAggregate",    { calls: "Call[]" },                         blockResults),
    abiFunction("aggregate3",           { calls: "Call3[]" },                        "Result[]"  ),
    abiFunction("aggregate3Value",      { calls: "Call3Value[]" },                   "Result[]"  ),

    abiFunction("getBlockHash",              { blockNumber: "uint256" }, "bytes32"   ),
    abiFunction("getBlockNumber",            {},                         "uint256"   ),
    abiFunction("getCurrentBlockCoinbase",   {},                         "address"   ),
    abiFunction("getCurrentBlockDifficulty", {},                         "uint256"   ),
    abiFunction("getCurrentBlockGasLimit",   {},                         gasItem     ),
    abiFunction("getCurrentBlockTimestamp",  {},                         abiTimestamp),
    abiFunction("getEthBalance",             { addr: "address" },        amountItem  ),
    abiFunction("getLastBlockHash",          {},                         "bytes32"   ),
    abiFunction("getBasefee",                {},                         baseFee     ),
    abiFunction("getChainId",                {},                         "uint256"   ),
  ] as const;
};
export const multicall3Spec:
  & typeof _multicall3Spec<undefined, undefined>
  & (<const K extends KindWithAtomic | undefined>(...kind: OptionalArg<K>) =>
      ReturnType<typeof _multicall3Spec<K, undefined>>)
  & typeof _multicall3Spec = _multicall3Spec;

const _multicall3 = <
  const K extends KindWithAtomic | undefined,
  const G extends KindWithAtomic | undefined,
>(contract: Address = multicall3Address,
  ...kinds: OptionalArg<K, OptionalArg<G>>
): ContractMethods<ReturnType<typeof multicall3Spec<K, G>>> =>
  contractFromSpec(contract, multicall3Spec(...kinds));
export const multicall3:
  & typeof _multicall3<undefined, undefined>
  & (<const K extends KindWithAtomic | undefined>(contract?: Address, ...kind: OptionalArg<K>) =>
      ReturnType<typeof _multicall3<K, undefined>>)
  & typeof _multicall3 = _multicall3;

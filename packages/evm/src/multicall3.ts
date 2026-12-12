import type { Address } from "viem";
import type { Opts, OptionalArg } from "@onrail-xyz/utils";
import { getOpt } from "@onrail-xyz/utils";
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
>(nativeKind: K, gasKind: G) => (
  nativeKind && gasKind
  ? rateItem(evmAmountItem(nativeKind), gasKind, "atomic" as SymbolsOf<NonNullable<G>>)
  : uint256Item
) as BaseFeeItem<K, G>;

//the contract's structs under their Solidity names
const _multicall3Vocabulary = <const K extends KindWithAtomic | undefined>(
  ...nativeKind: OptionalArg<K>
) => {
  const value = abiAmount("uint256", ...nativeKind);
  return {
    Call:       abiTuple({ target: "address",                              callData: "bytes" }),
    Call3:      abiTuple({ target: "address", allowFailure: "bool",        callData: "bytes" }),
    Call3Value: abiTuple({ target: "address", allowFailure: "bool", value, callData: "bytes" }),
    Result:     abiTuple({ success: "bool", returnData: "bytes" }),
  };
};
export const multicall3Vocabulary:
  typeof _multicall3Vocabulary<undefined> & typeof _multicall3Vocabulary = _multicall3Vocabulary;

//nativeKind: the kind of the chain's native token, gasKind: that of gas
export type Multicall3SpecOpts = Opts<{ nativeKind: KindWithAtomic, gasKind: KindWithAtomic }>;

const _multicall3Spec = <
  const O extends Multicall3SpecOpts,
>(...[opts]: OptionalArg<O>) => {
  const nativeKind = getOpt(opts, "nativeKind");
  const gasKind    = getOpt(opts, "gasKind");
  const amountItem = evmAmountItem(nativeKind);
  const gasItem    = evmAmountItem(gasKind);
  const baseFee    = baseFeeItem(nativeKind, gasKind);

  const { abiFunction, abiInline } = abiWith(multicall3Vocabulary(nativeKind));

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
export const multicall3Spec = _multicall3Spec as
  (() => ReturnType<typeof _multicall3Spec<{}>>) & typeof _multicall3Spec;

//address: where the contract sits - multicall3Address without one
export type Multicall3Opts = Multicall3SpecOpts & Opts<{ address: Address }>;

const _multicall3 = <const O extends Multicall3Opts>(
  ...opts: OptionalArg<O>
): ContractMethods<ReturnType<typeof multicall3Spec<O>>> =>
  contractFromSpec(opts[0]?.address ?? multicall3Address, multicall3Spec(...opts));
export const multicall3 = _multicall3 as
  (() => ReturnType<typeof _multicall3<{}>>) & typeof _multicall3;

import type { Address } from "viem";
import type { OptionalArg } from "@onrail-xyz/utils";
import type { KindWithAtomic } from "@onrail-xyz/amount";
import { abiFunction, sigVariant, indexed } from "./abi.js";
import { abiAmount } from "./abiExtensions.js";
import { type ContractMethods, contractFromSpec } from "./contract.js";

export const erc20Spec = <const K extends KindWithAtomic | undefined = undefined>(
  ...kind: OptionalArg<K>
) => {
  const value = abiAmount("uint256", ...kind);
  return [
    abiFunction("name",         {},                                         "string"),
    abiFunction("symbol",       {},                                         "string"),
    abiFunction("decimals",     {},                                         "uint8" ),
    abiFunction("totalSupply",  {},                                         value   ),
    abiFunction("balanceOf",    { owner:   "address" },                     value   ),
    abiFunction("transfer",     { to:      "address", value }                       ),
    abiFunction("transferFrom", { from:    "address", to: "address", value }        ),
    abiFunction("approve",      { spender: "address", value }                       ),
    abiFunction("allowance",    { owner:   "address", spender: "address" }, value   ),
  ] as const;
};

export const erc20 = <const K extends KindWithAtomic | undefined = undefined>(
  contract: Address,
  ...kind:  OptionalArg<K>
): ContractMethods<ReturnType<typeof erc20Spec<K>>> =>
  contractFromSpec(contract, erc20Spec(...kind));

//`Transfer` and `Approval` as `buildParseEvent` variants; `allowanceAdjusters` emits the latter
export const erc20Events = <const K extends KindWithAtomic | undefined = undefined>(
  ...kind: OptionalArg<K>
) => {
  const value = abiAmount("uint256", ...kind);
  const party = indexed("address");
  return [
    sigVariant("Transfer", { from:  party, to:      party, value }),
    sigVariant("Approval", { owner: party, spender: party, value }),
  ] as const;
};

export const allowanceAdjustersSpec = <const K extends KindWithAtomic | undefined = undefined>(
  ...kind: OptionalArg<K>
) => {
  const value = abiAmount("uint256", ...kind);
  return [
    abiFunction("increaseAllowance", { spender: "address", addedValue:      value }),
    abiFunction("decreaseAllowance", { spender: "address", subtractedValue: value }),
  ] as const;
};

export const allowanceAdjusters = <const K extends KindWithAtomic | undefined = undefined>(
  contract: Address,
  ...kind:  OptionalArg<K>
): ContractMethods<ReturnType<typeof allowanceAdjustersSpec<K>>> =>
  contractFromSpec(contract, allowanceAdjustersSpec(...kind));

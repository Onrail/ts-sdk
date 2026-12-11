import type { Address } from "viem";
import type { OptionalArg } from "@onrail-xyz/utils";
import type { KindWithAtomic } from "@onrail-xyz/amount";
import { abiFunction, sigVariant, indexed } from "./abi.js";
import { abiAmount } from "./abiExtensions.js";
import { type ContractMethods, contractFromSpec } from "./contract.js";

const _erc20Spec = <const K extends KindWithAtomic | undefined>(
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
export const erc20Spec: typeof _erc20Spec<undefined> & typeof _erc20Spec = _erc20Spec;

const _erc20 = <const K extends KindWithAtomic | undefined>(
  contract: Address,
  ...kind:  OptionalArg<K>
): ContractMethods<ReturnType<typeof erc20Spec<K>>> =>
  contractFromSpec(contract, erc20Spec(...kind));
export const erc20: typeof _erc20<undefined> & typeof _erc20 = _erc20;

//`Transfer` and `Approval` as `buildParseEvent` variants; `allowanceAdjusters` emits the latter
const _erc20Events = <const K extends KindWithAtomic | undefined>(
  ...kind: OptionalArg<K>
) => {
  const value = abiAmount("uint256", ...kind);
  const party = indexed("address");
  return [
    sigVariant("Transfer", { from:  party, to:      party, value }),
    sigVariant("Approval", { owner: party, spender: party, value }),
  ] as const;
};
export const erc20Events: typeof _erc20Events<undefined> & typeof _erc20Events = _erc20Events;

const _allowanceAdjustersSpec = <const K extends KindWithAtomic | undefined>(
  ...kind: OptionalArg<K>
) => {
  const value = abiAmount("uint256", ...kind);
  return [
    abiFunction("increaseAllowance", { spender: "address", addedValue:      value }),
    abiFunction("decreaseAllowance", { spender: "address", subtractedValue: value }),
  ] as const;
};
export const allowanceAdjustersSpec:
  & typeof _allowanceAdjustersSpec<undefined>
  & typeof _allowanceAdjustersSpec = _allowanceAdjustersSpec;

const _allowanceAdjusters = <const K extends KindWithAtomic | undefined>(
  contract: Address,
  ...kind:  OptionalArg<K>
): ContractMethods<ReturnType<typeof allowanceAdjustersSpec<K>>> =>
  contractFromSpec(contract, allowanceAdjustersSpec(...kind));
export const allowanceAdjusters:
  typeof _allowanceAdjusters<undefined> & typeof _allowanceAdjusters = _allowanceAdjusters;

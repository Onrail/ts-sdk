import type { Address } from "viem";
import type { OptionalArg } from "@onrail-xyz/utils";
import { argOf } from "@onrail-xyz/utils";
import type { Layout } from "@onrail-xyz/binary-layout";
import { uint256Item } from "./layouting.js";
import { abiType, abiFunction, sigVariant, indexed } from "./abi.js";
import { type ContractMethods, contractFromSpec } from "./contract.js";

//A token id is a `uint256`, and a bigint unless the collection's ids are given a layout of
//  their own: a narrower integer for ids that are counted up, or an item with a conversion
type TokenIdLayout<L extends Layout | undefined> = L extends Layout ? L : typeof uint256Item;

const tokenIdType = <const L extends Layout | undefined>(...idLayout: OptionalArg<L>) =>
  abiType("uint256", (argOf(idLayout) ?? uint256Item) as TokenIdLayout<L>);

const _erc721Spec = <const L extends Layout | undefined>(
  ...idLayout: OptionalArg<L>
) => {
  const tokenId  = tokenIdType(...idLayout);
  const transfer = { from: "address", to: "address", tokenId } as const;
  return [
    abiFunction("balanceOf",         { owner: "address" },                      "uint256"),
    abiFunction("ownerOf",           { tokenId },                               "address"),
    abiFunction(["safeTransferFromWithData", "safeTransferFrom"],
                                     { ...transfer, data: "bytes" }                      ),
    abiFunction("safeTransferFrom",  transfer                                            ),
    abiFunction("transferFrom",      transfer                                            ),
    abiFunction("approve",           { approved: "address", tokenId }                    ),
    abiFunction("setApprovalForAll", { operator: "address", approved: "bool" }           ),
    abiFunction("getApproved",       { tokenId },                               "address"),
    abiFunction("isApprovedForAll",  { owner: "address", operator: "address" }, "bool"   ),
  ] as const;
};
export const erc721Spec: typeof _erc721Spec<undefined> & typeof _erc721Spec = _erc721Spec;

const _erc721 = <const L extends Layout | undefined>(
  contract:    Address,
  ...idLayout: OptionalArg<L>
): ContractMethods<ReturnType<typeof erc721Spec<L>>> =>
  contractFromSpec(contract, erc721Spec(...idLayout));
export const erc721: typeof _erc721<undefined> & typeof _erc721 = _erc721;

//`Transfer`, `Approval` and `ApprovalForAll` as `buildParseEvent` variants
const _erc721Events = <const L extends Layout | undefined>(
  ...idLayout: OptionalArg<L>
) => {
  const tokenId = indexed(tokenIdType(...idLayout));
  const party   = indexed("address");
  return [
    sigVariant("Transfer",       { from:  party, to:       party, tokenId          }),
    sigVariant("Approval",       { owner: party, approved: party, tokenId          }),
    sigVariant("ApprovalForAll", { owner: party, operator: party, approved: "bool" }),
  ] as const;
};
export const erc721Events: typeof _erc721Events<undefined> & typeof _erc721Events = _erc721Events;

//the ERC's two optional extensions

const _erc721MetadataSpec = <const L extends Layout | undefined>(
  ...idLayout: OptionalArg<L>
) => [
  abiFunction("name",     {},                                    "string"),
  abiFunction("symbol",   {},                                    "string"),
  abiFunction("tokenURI", { tokenId: tokenIdType(...idLayout) }, "string"),
] as const;
export const erc721MetadataSpec:
  typeof _erc721MetadataSpec<undefined> & typeof _erc721MetadataSpec = _erc721MetadataSpec;

const _erc721Metadata = <const L extends Layout | undefined>(
  contract:    Address,
  ...idLayout: OptionalArg<L>
): ContractMethods<ReturnType<typeof erc721MetadataSpec<L>>> =>
  contractFromSpec(contract, erc721MetadataSpec(...idLayout));
export const erc721Metadata:
  typeof _erc721Metadata<undefined> & typeof _erc721Metadata = _erc721Metadata;

const _erc721EnumerableSpec = <const L extends Layout | undefined>(
  ...idLayout: OptionalArg<L>
) => {
  const tokenId = tokenIdType(...idLayout);
  return [
    abiFunction("totalSupply",         {},                                     "uint256"),
    abiFunction("tokenByIndex",        { index: "uint256" },                   tokenId  ),
    abiFunction("tokenOfOwnerByIndex", { owner: "address", index: "uint256" }, tokenId  ),
  ] as const;
};
export const erc721EnumerableSpec:
  typeof _erc721EnumerableSpec<undefined> & typeof _erc721EnumerableSpec = _erc721EnumerableSpec;

const _erc721Enumerable = <const L extends Layout | undefined>(
  contract:    Address,
  ...idLayout: OptionalArg<L>
): ContractMethods<ReturnType<typeof erc721EnumerableSpec<L>>> =>
  contractFromSpec(contract, erc721EnumerableSpec(...idLayout));
export const erc721Enumerable:
  typeof _erc721Enumerable<undefined> & typeof _erc721Enumerable = _erc721Enumerable;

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

export const erc721Spec = <const L extends Layout | undefined = undefined>(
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

export const erc721 = <const L extends Layout | undefined = undefined>(
  contract:    Address,
  ...idLayout: OptionalArg<L>
): ContractMethods<ReturnType<typeof erc721Spec<L>>> =>
  contractFromSpec(contract, erc721Spec(...idLayout));

//`Transfer`, `Approval` and `ApprovalForAll` as `buildParseEvent` variants
export const erc721Events = <const L extends Layout | undefined = undefined>(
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

//the ERC's two optional extensions

export const erc721MetadataSpec = <const L extends Layout | undefined = undefined>(
  ...idLayout: OptionalArg<L>
) => [
  abiFunction("name",     {},                                    "string"),
  abiFunction("symbol",   {},                                    "string"),
  abiFunction("tokenURI", { tokenId: tokenIdType(...idLayout) }, "string"),
] as const;

export const erc721Metadata = <const L extends Layout | undefined = undefined>(
  contract:    Address,
  ...idLayout: OptionalArg<L>
): ContractMethods<ReturnType<typeof erc721MetadataSpec<L>>> =>
  contractFromSpec(contract, erc721MetadataSpec(...idLayout));

export const erc721EnumerableSpec = <const L extends Layout | undefined = undefined>(
  ...idLayout: OptionalArg<L>
) => {
  const tokenId = tokenIdType(...idLayout);
  return [
    abiFunction("totalSupply",         {},                                     "uint256"),
    abiFunction("tokenByIndex",        { index: "uint256" },                   tokenId  ),
    abiFunction("tokenOfOwnerByIndex", { owner: "address", index: "uint256" }, tokenId  ),
  ] as const;
};

export const erc721Enumerable = <const L extends Layout | undefined = undefined>(
  contract:    Address,
  ...idLayout: OptionalArg<L>
): ContractMethods<ReturnType<typeof erc721EnumerableSpec<L>>> =>
  contractFromSpec(contract, erc721EnumerableSpec(...idLayout));

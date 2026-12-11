import type { OptionalArg } from "@onrail-xyz/utils";
import type { NumSizeToPrimitive } from "@onrail-xyz/binary-layout";
import type { KindWithAtomic } from "@onrail-xyz/amount";
import type { AmountOr, AmountItem } from "@onrail-xyz/common";
import { amountItem } from "@onrail-xyz/common";
import { wordSize, evmTimestampItem, deadlineItem, abiSignatureItem } from "./layouting.js";
import { type AbiType, abiType } from "./abi.js";

//The types that come ready-made. Each one is `abiType` over an item and takes nothing that this
//  package does not export, so a project's own types are built the same way

//DeriveType of the item does not reduce while the kind is still a type parameter, as it is in a
//  spec that is generic over its kind, so the type of the values is stated
export type AbiAmount<
  T extends string,
  K extends KindWithAtomic | undefined,
  S extends number,
> = AbiType<T, AmountItem<S, K>, AmountOr<K, NumSizeToPrimitive<S>>>;

//the item's size is the range of the amount, which the ABI type need not match: an amount the
//  contract stores as a uint64 can be passed as a `uint256`, and then it is the 8-byte item
//  that rejects a value the contract could not store. Without a kind the value is the integer
//  type of that size, the same as DeriveType of the item.
//we have to overload here instead of defaulting the size (`S extends number = typeof wordSize`),
//  for the same reason as abiFunction:
//    const wad = abiAmount("uint256");               //S = 32, the default
//    abiFunction("f", { wad: abiAmount("uint256") }); //S = number
export function abiAmount<
  T extends string,
>(type: T): AbiAmount<T, undefined, typeof wordSize>;
export function abiAmount<
        T extends string,
  const K extends KindWithAtomic | undefined,
>(type: T, ...kind: OptionalArg<K>): AbiAmount<T, K, typeof wordSize>;
export function abiAmount<
        T extends string,
  const K extends KindWithAtomic | undefined,
        S extends number,
>(type: T, kind: K, size: S): AbiAmount<T, K, S>;
export function abiAmount(
  type:  string,
  kind?: KindWithAtomic,
  size:  number = wordSize,
): AbiType {
  return abiType(type, amountItem(size, kind));
}

//a point in time in unix seconds, as `block.timestamp` is
export const abiTimestamp = abiType("uint256", evmTimestampItem);

//the deadline of a signed message, as EIP-2612 and EIP-3009 pass it
export const abiDeadline = abiType("uint256", deadlineItem);

//v, r and s, three params in Solidity, as the one 65-byte signature they are
export const abiSignature = abiType("uint8,bytes32,bytes32", abiSignatureItem);

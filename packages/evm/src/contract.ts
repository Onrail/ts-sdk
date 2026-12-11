import type { Address, AccessList, Hex } from "viem";
import type { RoUint8Array, RoTuple, Function } from "@onrail-xyz/utils";
import { hex } from "@onrail-xyz/utils";
import { serialize } from "@onrail-xyz/binary-layout";
import type { KindWithAtomic } from "@onrail-xyz/amount";
import { type AmountOrAtomic, toAtomicIfAmount } from "@onrail-xyz/common";
import type { AbiParams, AbiEncodable, AbiEncodedItem,
              ParamsRecord, FuncName, FuncKey, FuncSpec } from "./abi.js";
import { abiEncodedItem, callItem } from "./abi.js";

//the default spans the whole domain, so the bare `ContractTx` takes an amount of any kind
export type ContractTx<K extends KindWithAtomic | undefined = KindWithAtomic | undefined> = {
  to:          Address;
  from?:       Address;
  value?:      AmountOrAtomic<K>;
  data:        RoUint8Array;
  accessList?: AccessList;
};

export type ViemTx = {
  readonly to:          Address;
  readonly data:        Hex;
  readonly account?:    Address;
  readonly value?:      bigint;
  readonly accessList?: AccessList;
};

//viem spells call data as hex and values as bigint where this package speaks bytes and amounts,
//  and calls the sender `account` because it also accepts a whole Account: every field is
//  converted so that consumers hand the result straight to sendTransaction/estimateGas
export const toViemTx = (tx: ContractTx): ViemTx => ({
  to:   tx.to,
  data: hex.encode(tx.data, true),
  ...(tx.from       !== undefined && { account:    tx.from                    }),
  ...(tx.value      !== undefined && { value:      toAtomicIfAmount(tx.value) }),
  ...(tx.accessList !== undefined && { accessList: tx.accessList              }),
});

// ---- Contracts from specs ----
// A spec is a tuple of `abiFunction` rows. `contractFromSpec` gives each row a method that takes
//   the params' values under the params' names; the signature and the calldata item (`callItem`)
//   derive from the params.
// A method returns the call: its target and its calldata, and with them the item that reads what
//   the function returns where the row has an output. Whether the call is run in a query or sent
//   in a transaction is its user's business, not the spec's.

export type ContractSpec = RoTuple<FuncSpec>;

type Call = Readonly<{ to: Address; data: Uint8Array }>;

//what a method returns, by its row's output. The default spans both, so the bare
//  `ContractCall` is any method's call
export type ContractCall<R extends AbiEncodable | undefined = AbiEncodable | undefined> =
  R extends AbiEncodable ? Call & { readonly output: AbiEncodedItem<R> } : Call;

//a function without params is called without an argument
type ParamsArg<P extends AbiParams> =
  keyof P extends never ? [params?: ParamsRecord<P>] : [params: ParamsRecord<P>];

type ContractMethodOf<P extends AbiParams, R extends AbiEncodable | undefined> =
  (...args: ParamsArg<P>) => ContractCall<R>;

//`in out`: tsc measures S as contravariant, which ignores the outputs. Without the annotation
//  a contract whose method returns bigints is assignable to one whose method returns amounts
export type ContractMethods<in out S extends ContractSpec> = {
  readonly [E in S[number] as E extends FuncSpec<infer N> ? FuncKey<N> : never]:
    E extends FuncSpec<FuncName, infer P, infer R>
    ? ContractMethodOf<P, R>
    : never;
};

export const contractFromSpec = <const S extends ContractSpec>(
  contract: Address,
  spec:     S,
): ContractMethods<S> => {
  const result: Record<string, Function<any>> = {};
  for (const [name, params, outputSpec] of spec) {
    const [key, abiName] = typeof name === "string" ? [name, name] : name;
    const call = callItem(abiName, params);
    const output = outputSpec !== undefined ? { output: abiEncodedItem(outputSpec) } : {};
    if (Object.hasOwn(result, key))
      throw new Error(`duplicate method key: ${key}`);

    result[key] = (values: object = {}) => ({
      to:   contract,
      data: serialize(call, values as any),
      ...output,
    });
  }
  return result as any;
};

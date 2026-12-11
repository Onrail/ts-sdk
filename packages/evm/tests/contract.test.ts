import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Address, Hex } from "viem";
import { encodeFunctionData, parseAbi } from "viem";
import { hex } from "@onrail-xyz/utils";
import { Amount, kind } from "@onrail-xyz/amount";
import { Usdc } from "@onrail-xyz/common";
import { wordSize, addressItem, uint256Item, evmAmountItem, selectorOf } from "../src/layouting.js";
import type { FuncSpec, FuncKey } from "../src/abi.js";
import { abiType, abiFunction } from "../src/abi.js";
import { abiAmount } from "../src/abiExtensions.js";
import { type ContractCall, contractFromSpec, toViemTx } from "../src/contract.js";
import { pinEq, typeOnly } from "./typeAssert.js";

const to    = abiType("address", addressItem);
const value = abiAmount("uint256");

const contract = "0x3333333333333333333333333333333333333333" as Address;
const alice    = "0x1111111111111111111111111111111111111111" as Address;

//an overloaded pair: the second row keeps the ABI name and names its method key separately
const spec = [
  abiFunction("mint",                { to }       ),
  abiFunction(["mintValue", "mint"], { to, value }),
] as const;

const methods = contractFromSpec(contract, spec);

type Keys = keyof typeof methods;
pinEq<Keys, "mint" | "mintValue">(true);

//a method's call is named by its row's output, and the bare name takes either
const balanceOf = abiFunction("balanceOf", { owner: to }, value);
const reader    = contractFromSpec(contract, [balanceOf]);
pinEq<ReturnType<typeof methods.mint>,     ContractCall<undefined>>(true);
pinEq<ReturnType<typeof reader.balanceOf>, ContractCall<typeof value>>(true);
const anyCalls: ContractCall[] =
  [methods.mint({ to: contract }), reader.balanceOf({ owner: contract })];
void anyCalls;
type OutputOf<C> = C extends ContractCall<infer R> ? R : never;
pinEq<OutputOf<ReturnType<typeof reader.balanceOf>>, typeof value>(true);

//regression: `ContractMethods<A>` was assignable to `ContractMethods<B>` whenever B was assignable
//  to A. An item with a conversion is assignable to the plain item, so a contract whose method
//  returns bigints was accepted for one whose method returns amounts
describe("ContractMethods", () => {
  const plainSpec  = [abiFunction("supply", {}, evmAmountItem())    ] as const;
  const kindedSpec = [abiFunction("supply", {}, evmAmountItem(Usdc))] as const;
  const plain  = contractFromSpec(contract, plainSpec);
  const kinded = contractFromSpec(contract, kindedSpec);

  it("is of its own spec only", () => {
    typeOnly(() => {
      // @ts-expect-error - supply returns a bigint
      const a: typeof kinded = plain;
      // @ts-expect-error - and here an amount
      const b: typeof plain = kinded;
    });
  });

  //canary: the mapped type without `in out`. tsc measures S as contravariant, where the output
  //  makes it invariant (the methods are not assignable, the contracts are); an error on
  //  `accepted` means it no longer does and the annotation can go. Whether upstream counts this
  //  as a bug is unknown: no issue found on 2026-12-10. The smallest case found:
  //    type M<S extends readonly (readonly [string, unknown])[]> =
  //      { [E in S[number] as E[0]]: () => E[1] };
  //    const m: M<[["f", 1]]> = {} as M<[["f", number]]>; //no error
  it("needs its variance stated", () => {
    type Measured<S extends readonly FuncSpec[]> = {
      readonly [E in S[number] as E extends FuncSpec<infer N> ? FuncKey<N> : never]:
        E extends FuncSpec<any, any, infer R> ? () => ContractCall<R> : never;
    };
    const measured = plain as Measured<typeof plainSpec>;
    const accepted: Measured<typeof kindedSpec> = measured;
    typeOnly(() => {
      // @ts-expect-error
      const supply: Measured<typeof kindedSpec>["supply"] = measured.supply;
    });
    void accepted;
  });
});

describe("contractFromSpec generated fields", () => {
  //the generated selector field led as `selector`, so a param of that name displaced it
  it("keeps the selector prefix under a param named selector", () => {
    const spec = [abiFunction("pick", { selector: abiType("uint256", uint256Item) })] as const;
    const { data } = contractFromSpec(contract, spec).pick({ selector: 7n });
    assert.deepStrictEqual(data.subarray(0, 4), selectorOf("pick(uint256)"));
    assert.strictEqual(data.length, 4 + wordSize);
  });

  it("rejects a repeated method key", () => {
    const spec = [
      abiFunction("mint", { to }),
      abiFunction(["mint", "burn"], { to }),
    ] as const;
    assert.throws(() => contractFromSpec(contract, spec), /duplicate method key: mint/);
  });
});

describe("contractFromSpec overloads", () => {
  it("keys the overload by its own name, the plain row by the ABI name", () => {
    assert.deepStrictEqual(Object.keys(methods).sort(), ["mint", "mintValue"]);
  });

  it("selects each overload's own selector from the ABI name and its params", () => {
    const plain = methods.mint({ to: alice });
    const withValue = methods.mintValue({ to: alice, value: 5n });
    assert.strictEqual(plain.to, contract);
    assert.deepStrictEqual(plain.data.subarray(0, 4), selectorOf("mint(address)"));
    assert.deepStrictEqual(withValue.data.subarray(0, 4), selectorOf("mint(address,uint256)"));
    assert.strictEqual(plain.data.length, 4 + wordSize);
    assert.strictEqual(withValue.data.length, 4 + 2 * wordSize);
  });
});

describe("contractFromSpec dynamic params", () => {
  const bytes32 = abiType("bytes32", { binary: "bytes", size: 32 });
  const uint256 = abiType("uint256", uint256Item);
  const spec = [
    //Uniswap v4 PositionManager's entry point: the bytes leads
    abiFunction("modifyLiquidities", { unlockData: "bytes", deadline: uint256 }),
    //TimelockController's: the bytes amid the list
    abiFunction("schedule", {
      target: "address", value: uint256, data: "bytes",
      predecessor: bytes32, salt: bytes32, delay: uint256,
    }),
  ] as const;
  const dynamic = contractFromSpec(contract, spec);
  const abi = parseAbi([
    "function modifyLiquidities(bytes unlockData, uint256 deadline)",
    "function schedule(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt, uint256 delay)",
  ]);
  const word = (fill: number) => new Uint8Array(wordSize).fill(fill);

  for (const size of [0, 1, 32, 33])
    it(`places the tail after the whole head wherever the param sits, ${size} bytes`, () => {
      const data = Uint8Array.from({ length: size }, (_, i) => i + 1);
      assert.strictEqual(
        hex.encode(dynamic.modifyLiquidities({ unlockData: data, deadline: 60n }).data, true),
        encodeFunctionData({ abi, functionName: "modifyLiquidities",
          args: [hex.encode(data, true) as Hex, 60n] }),
      );
      assert.strictEqual(
        hex.encode(dynamic.schedule({
          target: alice, value: 5n, data, predecessor: word(2), salt: word(3), delay: 60n,
        }).data, true),
        encodeFunctionData({ abi, functionName: "schedule",
          args: [alice, 5n, hex.encode(data, true) as Hex,
                 hex.encode(word(2), true) as Hex, hex.encode(word(3), true) as Hex, 60n] }),
      );
    });
});

const Eth = kind(
  "Eth",
  [ { symbols: [{ symbol: "wei" }]          },
    { symbols: [{ symbol: "ETH" }], oom: 18 } ],
  { human: "ETH", atomic: "wei" },
);

describe("toViemTx", () => {
  it("hex encodes the call data and keeps the target", () => {
    const tx = toViemTx(methods.mint({ to: alice }));
    assert.deepStrictEqual(tx, {
      to:   contract,
      data: hex.encode(methods.mint({ to: alice }).data, true),
    });
  });

  it("converts an amount value to atomic and renames the sender to viem's `account`", () => {
    const tx = toViemTx({
      ...methods.mint({ to: alice }),
      from:       alice,
      value:      Amount.from(1.5, Eth, "ETH"),
      accessList: [{ address: contract, storageKeys: [] }],
    });
    assert.strictEqual(tx.account, alice);
    assert.strictEqual(tx.value, 1_500_000_000_000_000_000n);
    assert.deepStrictEqual(tx.accessList, [{ address: contract, storageKeys: [] }]);
  });

  it("passes an atomic value through and omits the fields the transaction does not carry", () => {
    const tx = toViemTx({ ...methods.mint({ to: alice }), value: 7n });
    assert.strictEqual(tx.value, 7n);
    assert.deepStrictEqual(Object.keys(tx).sort(), ["data", "to", "value"]);
  });
});

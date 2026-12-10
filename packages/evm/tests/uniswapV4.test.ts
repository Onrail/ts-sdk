import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Abi, Address } from "viem";
import { encodeFunctionData, parseAbi, toFunctionSelector } from "viem";
import { hex } from "@onrail-xyz/utils";
import { uint256Item, selectorOf } from "../src/layouting.js";
import { abiType, abiFunction } from "../src/abi.js";
import { contractFromSpec } from "../src/contract.js";
import { pinEq } from "./typeAssert.js";

const int24Item  = { binary: "int",  size: 3  } as const;
const int256Item = { binary: "int",  size: 32 } as const;
const uint24Item = { binary: "uint", size: 3  } as const;
const uint160Item= { binary: "uint", size: 20 } as const;
const addrItem   = { binary: "bytes", size: 20 } as const;
const b32Item    = { binary: "bytes", size: 32 } as const;
const boolItm    = { binary: "uint", size: 1 } as const;

const POOL_KEY = "(address,address,uint24,int24,address)";
const MODLIQ   = "(int24,int24,int256,bytes32)";
const SWAPP    = "(bool,int256,uint160)";

//the tuple types put every member on a word of its own, so the structs state no padding
const key = abiType(POOL_KEY, {
  currency0: addrItem, currency1: addrItem, fee: uint24Item,
  tickSpacing: int24Item, hooks: addrItem,
});

const modParams = abiType(MODLIQ, {
  tickLower: int24Item, tickUpper: int24Item, liquidityDelta: int256Item, salt: b32Item,
});

const swapParams = abiType(SWAPP, {
  zeroForOne: boolItm, amountSpecified: int256Item, sqrtPriceLimitX96: uint160Item,
});

const uint256  = abiType("uint256", uint256Item);
const hookData = "bytes";

const spec = [
  abiFunction("initialize",      { key, sqrtPriceX96: abiType("uint160", uint160Item) }),
  abiFunction("modifyLiquidity", { key, params: modParams,  hookData }),
  abiFunction("swap",            { key, params: swapParams, hookData }),
  abiFunction("donate",          { key, amount0: uint256, amount1: uint256, hookData }),
] as const;

const pm = "0x000000000004444c5dc75cB358380D2e3dE08A90" as Address;
const c = contractFromSpec(pm, spec);

const v4Abi: Abi = parseAbi([
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
  "struct ModifyLiquidityParams { int24 tickLower; int24 tickUpper; int256 liquidityDelta; bytes32 salt; }",
  "struct SwapParams { bool zeroForOne; int256 amountSpecified; uint160 sqrtPriceLimitX96; }",
  "function initialize(PoolKey key, uint160 sqrtPriceX96)",
  "function modifyLiquidity(PoolKey key, ModifyLiquidityParams params, bytes hookData)",
  "function swap(PoolKey key, SwapParams params, bytes hookData)",
  "function donate(PoolKey key, uint256 amount0, uint256 amount1, bytes hookData)",
]);

const A0 = "0x0000000000000000000000000000000000000000" as Address;
const A1 = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" as Address;
const HK = "0x0000000000000000000000000000000000002080" as Address;
const bytesOf = (a: Address) => hex.decode(a);

const poolKey = { currency0: A0, currency1: A1, fee: 3000, tickSpacing: 60, hooks: HK };
const ourKey  = { currency0: bytesOf(A0), currency1: bytesOf(A1), fee: 3000,
                  tickSpacing: 60, hooks: bytesOf(HK) };

describe("Uniswap v4: static structs and the selector", () => {
  for (const [name, sig] of [
    ["initialize",      `initialize(${POOL_KEY},uint160)`],
    ["modifyLiquidity", `modifyLiquidity(${POOL_KEY},${MODLIQ},bytes)`],
    ["swap",            `swap(${POOL_KEY},${SWAPP},bytes)`],
    ["donate",          `donate(${POOL_KEY},uint256,uint256,bytes)`],
  ] as const)
    it(`recovers the canonical selector for ${name}`, () => {
      assert.strictEqual(
        hex.encode(selectorOf(sig), true),
        toFunctionSelector(sig as `${string}(${string})`),
      );
    });

  it("initialize: full calldata matches viem (all values positive)", () => {
    assert.strictEqual(
      hex.encode(
        c.initialize({ key: ourKey, sqrtPriceX96: 79228162514264337593543950336n }).data, true),
      encodeFunctionData({ abi: v4Abi, functionName: "initialize",
        args: [poolKey, 79228162514264337593543950336n] }),
    );
  });

  it("swap: full calldata matches viem, positive amountSpecified", () => {
    assert.strictEqual(
      hex.encode(c.swap({
        key:      ourKey,
        params:   { zeroForOne: 1, amountSpecified: 1000n, sqrtPriceLimitX96: 4295128740n },
        hookData: new Uint8Array(0),
      }).data, true),
      encodeFunctionData({ abi: v4Abi, functionName: "swap",
        args: [poolKey, { zeroForOne: true, amountSpecified: 1000n,
                          sqrtPriceLimitX96: 4295128740n }, "0x"] }),
    );
  });

  it("modifyLiquidity: negative ticks sign-extend, matching viem", () => {
    assert.strictEqual(
      hex.encode(c.modifyLiquidity({
        key:      ourKey,
        params:   { tickLower: -887220, tickUpper: 887220, liquidityDelta: 10n ** 18n,
                    salt: new Uint8Array(32) },
        hookData: new Uint8Array(0),
      }).data, true),
      encodeFunctionData({ abi: v4Abi, functionName: "modifyLiquidity",
        args: [poolKey, { tickLower: -887220, tickUpper: 887220, liquidityDelta: 10n ** 18n,
                          salt: `0x${"00".repeat(32)}` }, "0x"] }),
    );
  });

  it("donate: a static tuple ahead of the trailing bytes places the offset correctly", () => {
    assert.strictEqual(
      hex.encode(
        c.donate({ key: ourKey, amount0: 1n, amount1: 2n, hookData: new Uint8Array([9]) }).data,
        true,
      ),
      encodeFunctionData({ abi: v4Abi, functionName: "donate",
        args: [poolKey, 1n, 2n, "0x09"] }),
    );
  });

  it("a signed item's own conversion survives the widening", () => {
    //a tick spelled as a domain type: the conversion speaks the declared int24 width, and the
    //  word's widening has to wrap it rather than replace it
    const tickItem = { binary: "int", size: 3, custom: {
      to:   (n: number) => ({ tick: n }),
      from: (t: { tick: number }) => t.tick,
    } } as const;
    //the param shares its name with the domain object's key: a positional call could not tell
    //  the two apart, which is why the param was once named `lower`
    const tickSpec = [abiFunction("poke", { tick: abiType("int24", tickItem) })] as const;
    const poked = contractFromSpec(pm, tickSpec);

    assert.strictEqual(
      hex.encode(poked.poke({ tick: { tick: -887220 } }).data, true),
      encodeFunctionData({
        abi: parseAbi(["function poke(int24 tick)"]),
        functionName: "poke", args: [-887220],
      }),
    );
    assert.throws(() => poked.poke({ tick: { tick: 1 << 23 } }), /does not fit an int24/);
  });

  it("an int24 keeps its `number` surface and rejects an out-of-range value", () => {
    const params = { tickLower: 1 << 23, tickUpper: 0, liquidityDelta: 0n,
                     salt: new Uint8Array(32) };
    pinEq<Parameters<typeof c.modifyLiquidity>[0]["params"]["tickLower"], number>(true);
    assert.throws(
      () => c.modifyLiquidity({ key: ourKey, params, hookData: new Uint8Array(0) }),
      /does not fit an int24/,
    );
  });
});

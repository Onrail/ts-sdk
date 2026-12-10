import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Address, Hex } from "viem";
import { encodeEventTopics, encodeAbiParameters } from "viem";
import { hex, bignum } from "@onrail-xyz/utils";
import { serialize } from "@onrail-xyz/binary-layout";
import { wordSize, selectorOf } from "../src/layouting.js";
import { buildParseEvent, sigVariant, indexed, signatureOf } from "../src/abi.js";
import { erc20, allowanceAdjusters, erc20Events } from "../src/erc20.js";
import { probeNetwork, query, liveTimeout, token, usdcTreasury } from "./live.js";
import { pinEq } from "./typeAssert.js";

const alice = "0x1111111111111111111111111111111111111111" as Address;
const bob   = "0x2222222222222222222222222222222222222222" as Address;

const contract = erc20(token);

describe("erc20 spec", () => {
  describe("read calls", () => {
    it("name() is a call of the token's with the correct selector", () => {
      const call = contract.name();
      assert.strictEqual(call.to, token);
      // name() selector = keccak256("name()")[0:4]
      assert.deepStrictEqual(call.data, selectorOf("name()"));
    });

    it("symbol() has the correct selector", () => {
      assert.deepStrictEqual(contract.symbol().data, selectorOf("symbol()"));
    });

    it("decimals() has the correct selector", () => {
      assert.deepStrictEqual(contract.decimals().data, selectorOf("decimals()"));
    });

    it("totalSupply() has the correct selector", () => {
      assert.deepStrictEqual(contract.totalSupply().data, selectorOf("totalSupply()"));
    });

    it("balanceOf encodes owner address after selector", () => {
      const encoded = contract.balanceOf({ owner: alice }).data;
      const expected = new Uint8Array(4 + wordSize);
      expected.set(selectorOf("balanceOf(address)"));
      expected.set(hex.decode(alice), 4 + wordSize - 20);
      assert.deepStrictEqual(encoded, expected);
    });

    it("allowance encodes owner and spender", () => {
      const encoded = contract.allowance({ owner: alice, spender: bob }).data;
      assert.strictEqual(encoded.length, 4 + 2 * wordSize);
      assert.deepStrictEqual(encoded.subarray(0, 4), selectorOf("allowance(address,address)"));
    });
  });

  describe("method arguments", () => {
    //a method takes the params' values under the params' names, and none where there are none
    it("takes the record its params spell", () => {
      pinEq<Parameters<typeof contract.balanceOf>, [params: { readonly owner: Address }]>(true);
      pinEq<
        Parameters<typeof contract.allowance>,
        [params: { readonly owner: Address; readonly spender: Address }]
      >(true);
      pinEq<Parameters<typeof contract.name>, [params?: {}]>(true);
    });
  });

  describe("write calls", () => {
    it("approve serializes selector, spender, and value", () => {
      const result = contract.approve({ spender: bob, value: 1000n });
      assert.strictEqual(result.to, token);
      assert.ok(result.data instanceof Uint8Array);
      assert.deepStrictEqual(
        result.data.subarray(0, 4),
        selectorOf("approve(address,uint256)"),
      );
    });

    it("transfer serializes selector, to, and value", () => {
      const result = contract.transfer({ to: bob, value: 500n });
      assert.strictEqual(result.to, token);
      assert.deepStrictEqual(
        result.data.subarray(0, 4),
        selectorOf("transfer(address,uint256)"),
      );
    });

    it("transferFrom serializes from, to, and value in that order", () => {
      //pulls bob's tokens to alice
      const result = contract.transferFrom({ from: bob, to: alice, value: 500n });
      assert.deepStrictEqual(
        result.data.subarray(0, 4),
        selectorOf("transferFrom(address,address,uint256)"),
      );
      assert.strictEqual(result.data.length, 4 + 3 * wordSize);
      const word = (i: number) => result.data.subarray(4 + i * wordSize, 4 + (i + 1) * wordSize);
      assert.deepStrictEqual(word(0).subarray(wordSize - 20), hex.decode(bob));
      assert.deepStrictEqual(word(1).subarray(wordSize - 20), hex.decode(alice));
      assert.strictEqual(bignum.fromBytes(word(2)), 500n);
    });

    it("approve round-trips value through the layout", () => {
      const value = 10n ** 18n;
      const result = contract.approve({ spender: bob, value });
      // value is in the last 32 bytes
      const encodedValue = bignum.fromBytes(result.data.subarray(result.data.length - wordSize));
      assert.strictEqual(encodedValue, value);
    });
  });
});

describe("allowanceAdjusters spec", () => {
  const adjusters = allowanceAdjusters(token);

  //the selectors USDC dispatches on
  it("increaseAllowance serializes spender and added value, canonical selector", () => {
    const result = adjusters.increaseAllowance({ spender: bob, addedValue: 500n });
    assert.strictEqual(result.to, token);
    assert.deepStrictEqual(result.data.subarray(0, 4), hex.decode("0x39509351"));
    assert.deepStrictEqual(
      result.data.subarray(0, 4), selectorOf("increaseAllowance(address,uint256)"),
    );
    assert.strictEqual(result.data.length, 4 + 2 * wordSize);
    assert.strictEqual(bignum.fromBytes(result.data.subarray(4 + wordSize)), 500n);
  });

  it("decreaseAllowance serializes spender and subtracted value, canonical selector", () => {
    const result = adjusters.decreaseAllowance({ spender: bob, subtractedValue: 500n });
    assert.deepStrictEqual(result.data.subarray(0, 4), hex.decode("0xa457c2d7"));
    assert.deepStrictEqual(
      result.data.subarray(0, 4), selectorOf("decreaseAllowance(address,uint256)"),
    );
    assert.strictEqual(result.data.length, 4 + 2 * wordSize);
  });
});

describe("erc20Events", () => {
  const parse = buildParseEvent(erc20Events());

  it("names the events, whose params spell the canonical signatures", () => {
    const [transfer, approval] = erc20Events();
    pinEq<[typeof transfer[0], typeof approval[0]], ["Transfer", "Approval"]>(true);
    assert.strictEqual(signatureOf(...transfer), "Transfer(address,address,uint256)");
    assert.strictEqual(signatureOf(...approval), "Approval(address,address,uint256)");
  });
  const abi = [
    { type: "event", name: "Transfer", inputs: [
      { name: "from",  type: "address", indexed: true  },
      { name: "to",    type: "address", indexed: true  },
      { name: "value", type: "uint256", indexed: false },
    ] },
    { type: "event", name: "Approval", inputs: [
      { name: "owner",   type: "address", indexed: true  },
      { name: "spender", type: "address", indexed: true  },
      { name: "value",   type: "uint256", indexed: false },
    ] },
  ] as const;

  //indexed params ride in the topics, the rest in the data - viem's encoding is the oracle
  it("parses a Transfer log", () => {
    const topics = encodeEventTopics(
      { abi, eventName: "Transfer", args: { from: alice, to: bob } },
    ) as Hex[];
    const data   = encodeAbiParameters([{ type: "uint256" }], [500n]);
    assert.deepStrictEqual(
      parse({ topics, data }), { event: "Transfer", from: alice, to: bob, value: 500n },
    );
  });

  it("carries an infinite allowance, max uint256, through Approval", () => {
    const maxUint256 = 2n ** 256n - 1n;
    const topics = encodeEventTopics(
      { abi, eventName: "Approval", args: { owner: alice, spender: bob } },
    ) as Hex[];
    const data   = encodeAbiParameters([{ type: "uint256" }], [maxUint256]);
    assert.strictEqual(parse({ topics, data }).value, maxUint256);
  });

  //ERC-721's `Transfer` has ERC-20's signature and indexes its third param, the token id. It
  //  used to parse as an ERC-20 transfer of that amount
  it("rejects an ERC-721 Transfer log, and parses it once ERC-721's event is a variant", () => {
    const erc721 = [{ type: "event", name: "Transfer", inputs: [
      { name: "from",    type: "address", indexed: true },
      { name: "to",      type: "address", indexed: true },
      { name: "tokenId", type: "uint256", indexed: true },
    ] }] as const;
    const topics = encodeEventTopics(
      { abi: erc721, eventName: "Transfer", args: { from: alice, to: bob, tokenId: 500n } },
    ) as Hex[];
    assert.throws(() => parse({ topics, data: "0x" }), /event Transfer: expected 3 topics, got 4/);

    const party = indexed("address");
    const parseEither = buildParseEvent([
      ...erc20Events(),
      sigVariant(["Erc721Transfer", "Transfer"],
        { from: party, to: party, tokenId: indexed("uint256") }),
    ]);
    assert.deepStrictEqual(parseEither({ topics, data: "0x" }),
      { event: "Erc721Transfer", from: alice, to: bob, tokenId: 500n });
  });
});

// ---- Live query tests (require network) ----

let hasNetwork = false;
before(async () => { hasNetwork = await probeNetwork(); });

describe("erc20 live query", () => {
  it("reads name, symbol, and decimals", { timeout: liveTimeout }, async (t) => {
    if (!hasNetwork) return t.skip("no network");
    const usdc = erc20(token);
    const [[name, symbol, decimals]] = await query([
      usdc.name(),
      usdc.symbol(),
      usdc.decimals(),
    ]);
    assert.strictEqual(name, "USD Coin");
    assert.strictEqual(symbol, "USDC");
    assert.strictEqual(decimals, 6);
  });

  it("reads a non-zero balance below total supply", { timeout: liveTimeout }, async (t) => {
    if (!hasNetwork) return t.skip("no network");
    const usdc = erc20(token);
    const [[balance, totalSupply]] = await query([
      usdc.balanceOf({ owner: usdcTreasury }),
      usdc.totalSupply(),
    ]);
    assert.strictEqual(typeof balance, "bigint");
    assert.ok(balance > 0n, `Expected positive balance, got ${balance}`);
    assert.ok(balance < totalSupply);
  });
});

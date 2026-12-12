import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Abi, Address } from "viem";
import { parseAbi, encodeFunctionData, encodeFunctionResult } from "viem";
import type { RoArray, RoUint8Array } from "@onrail-xyz/utils";
import { hex } from "@onrail-xyz/utils";
import { type DeriveType, serialize, deserialize } from "@onrail-xyz/binary-layout";
import { type Amount, Rate } from "@onrail-xyz/amount";
import type { EthKind, GasKind } from "@onrail-xyz/common";
import { Eth, Gas, eth, gas } from "@onrail-xyz/common";
import { abiWith } from "../src/abi.js";
import { abiAmount } from "../src/abiExtensions.js";
import { multicall3, multicall3Address,
         multicall3Spec, multicall3Vocabulary } from "../src/multicall3.js";
import { createQuery } from "../src/query.js";
import { probeNetwork, query, liveTimeout, usdcTreasury } from "./live.js";
import { pinEq } from "./typeAssert.js";

const alice = "0x1111111111111111111111111111111111111111" as Address;
const bob   = "0x2222222222222222222222222222222222222222" as Address;

//forge-std's IMulticall3, which mirrors the deployed contract
const abi = parseAbi([
  "struct Call { address target; bytes callData; }",
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Call3Value { address target; bool allowFailure; uint256 value; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate(Call[] calldata calls) payable returns (uint256 blockNumber, bytes[] memory returnData)",
  "function aggregate3(Call3[] calldata calls) payable returns (Result[] memory returnData)",
  "function aggregate3Value(Call3Value[] calldata calls) payable returns (Result[] memory returnData)",
  "function blockAndAggregate(Call[] calldata calls) payable returns (uint256 blockNumber, bytes32 blockHash, Result[] memory returnData)",
  "function getBasefee() view returns (uint256 basefee)",
  "function getBlockHash(uint256 blockNumber) view returns (bytes32 blockHash)",
  "function getBlockNumber() view returns (uint256 blockNumber)",
  "function getChainId() view returns (uint256 chainid)",
  "function getCurrentBlockCoinbase() view returns (address coinbase)",
  "function getCurrentBlockDifficulty() view returns (uint256 difficulty)",
  "function getCurrentBlockGasLimit() view returns (uint256 gaslimit)",
  "function getCurrentBlockTimestamp() view returns (uint256 timestamp)",
  "function getEthBalance(address addr) view returns (uint256 balance)",
  "function getLastBlockHash() view returns (bytes32 blockHash)",
  "function tryAggregate(bool requireSuccess, Call[] calldata calls) payable returns (Result[] memory returnData)",
  "function tryBlockAndAggregate(bool requireSuccess, Call[] calldata calls) payable returns (uint256 blockNumber, bytes32 blockHash, Result[] memory returnData)",
]) as Abi;

const spec     = multicall3Spec({ nativeKind: Eth, gasKind: Gas });
const contract = multicall3({ nativeKind: Eth, gasKind: Gas });
const gwei     = Rate.from(eth(1, "Gwei"), gas(1));

const blockHash = new Uint8Array(32).fill(0xab);
const blockHex  = hex.encode(blockHash, true);
const callData  = new Uint8Array([1, 2, 3]);
const returned  = new Uint8Array([4, 5]);

const calls    = [{ target: alice, callData }, { target: bob, callData: new Uint8Array() }];
const calls3   = calls.map(call => ({ ...call, allowFailure: true }));
const results  = [{ success: true, returnData: returned }, { success: false, returnData: callData }];
const inHex = <const T extends { callData?: Uint8Array; returnData?: Uint8Array }>(structs: T[]) =>
  structs.map(struct => Object.fromEntries(Object.entries(struct).map(
    ([name, value]) => [name, value instanceof Uint8Array ? hex.encode(value, true) : value],
  )));

type Read = { to: Address; data: Uint8Array; output: any };

//one case per function: the call, then viem's arguments, the value the call's output derives
//  and viem's spelling of that value
const cases: [call: Read, args: unknown[], output: unknown, viemOutput: unknown][] = [
  [ contract.aggregate({ calls }),
    [inHex(calls)],
    { blockNumber: 7n, returnData: [returned, callData] },
    [7n, [hex.encode(returned, true), hex.encode(callData, true)]] ],
  [ contract.tryAggregate({ requireSuccess: true, calls }),
    [true, inHex(calls)],
    results,
    inHex(results) ],
  [ contract.tryBlockAndAggregate({ requireSuccess: false, calls }),
    [false, inHex(calls)],
    { blockNumber: 7n, blockHash, returnData: results },
    [7n, blockHex, inHex(results)] ],
  [ contract.blockAndAggregate({ calls }),
    [inHex(calls)],
    { blockNumber: 7n, blockHash, returnData: results },
    [7n, blockHex, inHex(results)] ],
  [ contract.aggregate3({ calls: calls3 }),
    [inHex(calls3)],
    results,
    inHex(results) ],
  [ contract.aggregate3Value({ calls: calls3.map(call => ({ ...call, value: eth(2) })) }),
    [inHex(calls3.map(call => ({ ...call, value: 2n * 10n ** 18n })))],
    results,
    inHex(results) ],

  [ contract.getBlockHash({ blockNumber: 7n }), [7n], blockHash,        blockHex         ],
  [ contract.getBlockNumber(),                  [],   7n,               7n               ],
  [ contract.getCurrentBlockCoinbase(),         [],   alice,            alice            ],
  [ contract.getCurrentBlockDifficulty(),       [],   2n ** 255n,       2n ** 255n       ],
  [ contract.getCurrentBlockGasLimit(),         [],   gas(30_000_000),  30_000_000n      ],
  [ contract.getCurrentBlockTimestamp(),        [],   new Date(1e12),   10n ** 9n        ],
  [ contract.getEthBalance({ addr: alice }),    [alice], eth(1.5),      15n * 10n ** 17n ],
  [ contract.getLastBlockHash(),                [],   blockHash,        blockHex         ],
  [ contract.getBasefee(),                      [],   gwei,             10n ** 9n        ],
  [ contract.getChainId(),                      [],   8453n,            8453n            ],
];

describe("multicall3 spec", () => {
  it("lists every function of IMulticall3", () => {
    const listed = abi.map(entry => (entry as { name: string }).name);
    assert.deepEqual(spec.map(([name]) => name).sort(), listed.sort());
    assert.equal(cases.length, listed.length);
  });

  for (const [index, [call, args, output, viemOutput]] of cases.entries()) {
    const functionName = spec[index]![0];

    it(`${functionName} encodes its call and decodes its output as viem does`, () => {
      assert.equal(call.to, multicall3Address);
      assert.equal(
        hex.encode(call.data, true),
        encodeFunctionData({ abi, functionName, args }),
      );
      const encoded = hex.decode(encodeFunctionResult({ abi, functionName, result: viemOutput }));
      assert.deepEqual(deserialize(call.output, encoded), output);
      assert.deepEqual(serialize(call.output, output), encoded);
    });
  }

  it("types amounts by the kinds it is given, and the timestamp as a date", () => {
    type Typed    = typeof contract;
    type EthOnly  = ReturnType<typeof multicall3<{ nativeKind: EthKind }>>;
    type GasOnly  = ReturnType<typeof multicall3<{ gasKind: GasKind }>>;
    type Kindless = ReturnType<typeof multicall3<{}>>;
    type Output<M extends (...args: any) => Read> = DeriveType<ReturnType<M>["output"]>;
    type Value<M extends Typed["aggregate3Value"] | Kindless["aggregate3Value"]> =
      Parameters<M>[0]["calls"][number]["value"];

    pinEq<Output<Typed["getEthBalance"]>,    Amount<EthKind>>(true);
    pinEq<Value<Typed["aggregate3Value"]>,   Amount<EthKind>>(true);
    pinEq<Output<Kindless["getEthBalance"]>, bigint         >(true);
    pinEq<Value<Kindless["aggregate3Value"]>, bigint        >(true);
    pinEq<Output<Typed["getCurrentBlockGasLimit"]>,    Amount<GasKind>       >(true);
    pinEq<Output<Kindless["getCurrentBlockGasLimit"]>, bigint                >(true);
    //a price is a rate, which takes both kinds: with either one missing it is the integer
    pinEq<Output<Typed["getBasefee"]>,                 Rate<EthKind, GasKind>>(true);
    pinEq<Output<EthOnly["getBasefee"]>,               bigint                >(true);
    pinEq<Output<Kindless["getBasefee"]>,              bigint                >(true);
    pinEq<Output<GasOnly["getBasefee"]>,               bigint                >(true);
    pinEq<Output<EthOnly["getEthBalance"]>,            Amount<EthKind>       >(true);
    pinEq<Output<EthOnly["getCurrentBlockGasLimit"]>,  bigint                >(true);
    pinEq<Output<GasOnly["getEthBalance"]>,            bigint                >(true);
    pinEq<Output<GasOnly["getCurrentBlockGasLimit"]>,  Amount<GasKind>       >(true);
    pinEq<Output<Typed["getCurrentBlockTimestamp"]>, Date  >(true);
    pinEq<Output<Typed["aggregate"]>["blockNumber"], bigint>(true);
    pinEq<Output<Typed["aggregate"]>["returnData"],  RoArray<RoUint8Array>>(true);
    assert.ok(true);
  });
});

describe("multicall3", () => {
  it("sits at the canonical address unless given another", () => {
    assert.equal(multicall3().getChainId().to, multicall3Address);
    assert.equal(multicall3({ address: alice }).getChainId().to, alice);
    assert.equal(multicall3({ address: undefined }).getChainId().to, multicall3Address);
  });

  it("prices a unit of gas in the native token", () => {
    const { output } = contract.getBasefee();
    const baseFee = deserialize(output, serialize(output, gwei));
    assert.deepEqual(gas(21_000).mul(baseFee), eth(21_000, "Gwei"));
  });

  it("speaks atomic bigints without a kind", () => {
    const { output } = multicall3().getEthBalance({ addr: alice });
    assert.equal(deserialize(output, serialize(output, 5n)), 5n);

    const ethOnly = multicall3({ nativeKind: Eth }), gasOnly = multicall3({ gasKind: Gas });
    for (const { getBasefee } of [multicall3(), ethOnly, gasOnly]) {
      const { output: price } = getBasefee();
      assert.equal(deserialize(price, serialize(price, 5n)), 5n);
    }
    const { output: limit } = gasOnly.getCurrentBlockGasLimit();
    assert.deepEqual(deserialize(limit, serialize(limit, gas(5))), gas(5));

    const calls3Value = calls3.map(call => ({ ...call, value: 2n * 10n ** 18n }));
    const typed       = calls3.map(call => ({ ...call, value: eth(2) }));
    assert.deepEqual(
      multicall3().aggregate3Value({ calls: calls3Value }).data,
      contract.aggregate3Value({ calls: typed }).data,
    );
  });
});

describe("multicall3Vocabulary", () => {
  it("lends the contract's structs to another vocabulary", () => {
    const wad = abiAmount("uint256", Eth);
    const { signatureOf, callItem } = abiWith({ ...multicall3Vocabulary(Eth), wad });
    const params = { fee: "wad", calls: "Call3Value[]", last: "Result" } as const;
    assert.equal(
      signatureOf("execute", params),
      "execute(uint256,(address,bool,uint256,bytes)[],(bool,bytes))",
    );

    const item = callItem("execute", params);
    type Value = DeriveType<typeof item>;
    pinEq<Value["calls"][number]["value"], Amount<EthKind>>(true);
  });
});

// ---- Queries (the first without a network) ----

describe("multicall3 in queries", () => {
  it("batches through the address the chain config states", async () => {
    const sentTo: Address[] = [];
    const stubFor = (chain?: object) => ({
      chain,
      request: async ({ params: [{ to }] }: { params: [{ to: Address }] }) => {
        sentTo.push(to);
        return hex.encode(serialize(contract.aggregate3({ calls: [] }).output, []), true);
      },
    }) as unknown as Parameters<typeof createQuery>[0];

    await createQuery(stubFor())([], blockHash);
    await createQuery(stubFor({ contracts: { multicall3: { address: bob } } }))([], blockHash);
    assert.deepEqual(sentTo, [multicall3Address, bob]);
  });

  let hasNetwork = false;
  before(async () => { hasNetwork = await probeNetwork(); });

  it("reads the block the query ran at, and ETH next to it", { timeout: liveTimeout },
    async (t) => {
      if (!hasNetwork) return t.skip("no network");
      const [[number, time, chainId, balance], blockNumber, , blockTime] = await query([
        contract.getBlockNumber(),
        contract.getCurrentBlockTimestamp(),
        contract.getChainId(),
        contract.getEthBalance({ addr: usdcTreasury }),
      ]);
      assert.equal(number, blockNumber);
      assert.deepEqual(time, blockTime);
      assert.equal(chainId, 1n);
      assert.ok(balance.ge(eth(0)));
    },
  );
});

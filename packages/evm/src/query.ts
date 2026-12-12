import type { Address, Hex, PublicClient } from "viem";
import type { RoUint8Array, RoArray } from "@onrail-xyz/utils";
import { type MaybeArray, isArray,
         isUint8Array, throwOnNullish, hex, unixTime } from "@onrail-xyz/utils";
import type { Layout, DeriveType } from "@onrail-xyz/binary-layout";
import { deserialize } from "@onrail-xyz/binary-layout";
import { multicall3 } from "./multicall3.js";

//a call is its target and calldata. With an output, a layout for what the function returns, the
//  result is that layout's value, and the returned bytes without
export type QueryCall<L extends Layout = Layout> = {
  readonly to:            Address;
  readonly data:          RoUint8Array;
  readonly output?:       L | undefined;
  readonly allowFailure?: boolean;
};

// ---- Result type mapping ----

//distributes: an output that may be undefined yields both
type ByOutput<L> = L extends Layout ? DeriveType<L> : RoUint8Array;

type ResultOf<C extends QueryCall> =
  "output" extends keyof C ? ByOutput<C["output"]> : RoUint8Array;

type WrappedResult<C extends QueryCall> =
  { success: true; data: ResultOf<C> } | { success: false; data: RoUint8Array };

type ByAllowFailure<F, C extends QueryCall> =
  F extends true ? WrappedResult<C> : ResultOf<C>; //intentional distribution

type CallResult<C> = C extends QueryCall ? ByAllowFailure<C["allowFailure"], C> : never;

export type QueryResult<A extends MaybeArray<QueryCall>> =
  A extends RoArray<QueryCall>
  ? { [K in keyof A]: CallResult<A[K]> }
  : CallResult<A>;

export type QueryResultWithMeta<A extends MaybeArray<QueryCall>> =
  [QueryResult<A>, bigint, RoUint8Array, Date];

// ---- Runtime encoding/decoding ----

type Aggregate3       = ReturnType<typeof multicall3<{}>>["aggregate3"];
type Aggregate3Result = DeriveType<ReturnType<Aggregate3>["output"]>[number];

const processResult = (call: QueryCall, { success, returnData }: Aggregate3Result) => {
  if (!success && !call.allowFailure)
    throw new Error(`Call to ${call.to} reverted: ${hex.encode(returnData, true)}`);

  const data =
    success && call.output !== undefined ? deserialize(call.output, returnData) : returnData;
  return call.allowFailure ? { success, data } : data;
};

// ---- createQuery ----

//a chain whose Multicall3 is not at the canonical address states its own in viem's chain config
const aggregate3Of = (viemClient: PublicClient) =>
  multicall3({ address: viemClient.chain?.contracts?.multicall3?.address }).aggregate3;

//the batch as one call of Multicall3's, and that call run at a given block
const batchRunner = (
  viemClient: PublicClient,
  aggregate3: Aggregate3,
  calls:      RoArray<QueryCall>,
) => {
  const { to, data: callData, output } = aggregate3({
    calls: calls.map(c => ({ target: c.to, allowFailure: true, callData: c.data })),
  });
  const data = hex.encode(callData, true);
  return (blockHash: Hex) =>
    viemClient.request({
      method: "eth_call",
      params: [{ to, data }, { blockHash, requireCanonical: true }],
    }).then(returnData => deserialize(output, hex.decode(returnData)));
};

type BatchRunner = ReturnType<typeof batchRunner>;

const maxRetries = 3;

export type BlockSpec<S extends "hash" | "ref" = "hash" | "ref"> =
  S extends "hash"
  ? RoUint8Array
  : bigint | "latest" | "finalized";

//resolves a block tag or number to a canonical block hash, retrying whenever the batch does not
//  come back, which is what a reorged-out block looks like from here
async function resolveBlock(
  viemClient: PublicClient,
  runBatch:   BatchRunner,
  block:      BlockSpec<"ref">,
) {
  const blockIdentifier = typeof block === "bigint" ? { blockNumber: block } : { blockTag: block };
  let lastError: unknown;
  for (let attempt = 0; attempt < maxRetries; ++attempt) {
    const blockInfo = await viemClient.getBlock(blockIdentifier);

    const blockHash = throwOnNullish(blockInfo.hash, "Block hash is null (pending block)");

    const results = await runBatch(blockHash)
      .catch(error => { lastError = error; return undefined; });
    if (results === undefined)
      continue;

    return {
      results,
      blockInfo: {
        number:    blockInfo.number,
        hash:      hex.decode(blockHash),
        timestamp: unixTime.toDate(blockInfo.timestamp),
      },
    };
  }
  throw new Error(
    `Querying canonical block failed ${maxRetries} times in a row`,
    { cause: lastError },
  );
}

const _query = async (
  viemClient: PublicClient,
  aggregate3: Aggregate3,
  callS:      MaybeArray<QueryCall>,
  block:      BlockSpec,
) => {
  const multi = isArray(callS);
  const calls = multi ? callS : [callS];
  //encoded before any block is resolved: a malformed argument is the caller's error, which the
  //  reorg retry must neither repeat nor report as a failed block
  const runBatch = batchRunner(viemClient, aggregate3, calls);

  return (isUint8Array(block)
    ? runBatch(hex.encode(block, true))
    : resolveBlock(viemClient, runBatch, block)
  ).then(raw => {
    const [results,         blockInfo] = "results" in raw
        ? [raw.results, raw.blockInfo]
        : [raw,             undefined];

    const result = multi
      ? calls.map((c, i) => processResult(c, results[i]!))
      : processResult(calls[0]!, results[0]!);

    return blockInfo
      ? [result, blockInfo.number, blockInfo.hash, blockInfo.timestamp]
      : result;
  });
};

export type Query = ReturnType<typeof createQuery>;

export const createQuery = (viemClient: PublicClient) => {
  const aggregate3 = aggregate3Of(viemClient);
  //query by blockhash -> only get actual result
  function query<const A extends MaybeArray<QueryCall>>(
    callS: A,
    block: BlockSpec<"hash">,
  ): Promise<QueryResult<A>>;
  //query by block ref -> get result + meta
  function query<const A extends MaybeArray<QueryCall>>(
    callS:  A,
    block?: BlockSpec<"ref">, //default = "latest"
  ): Promise<QueryResultWithMeta<A>>;
  //convenience overload to allow both
  function query<const A extends MaybeArray<QueryCall>>(
    callS: A,
    block: BlockSpec,
  ): Promise<QueryResult<A> | QueryResultWithMeta<A>>;
  //impl
  function query<const A extends MaybeArray<QueryCall>>(
    callS: A,
    block: BlockSpec = "latest",
  ) {
    return _query(viemClient, aggregate3, callS, block);
  }

  return query;
};

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Address, Hex } from "viem";
import { parseAbi, encodeFunctionData,
         encodeFunctionResult, encodeEventTopics, encodeAbiParameters } from "viem";
import type { RoUint8Array } from "@onrail-xyz/utils";
import { hex } from "@onrail-xyz/utils";
import { deserialize } from "@onrail-xyz/binary-layout";
import type { Amount } from "@onrail-xyz/amount";
import { type UsdcKind, Usdc, usdc } from "@onrail-xyz/common";
import { buildParseEvent, buildParseCall } from "../src/abi.js";
import { erc20Events } from "../src/erc20.js";
import { erc721, erc721Spec,
         erc721Events, erc721Metadata, erc721Enumerable } from "../src/erc721.js";
import { pinEq } from "./typeAssert.js";

//the interface as the ERC states it, for viem to encode
const abi = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
  "event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId)",
  "event ApprovalForAll(address indexed owner, address indexed operator, bool approved)",
  "function balanceOf(address owner) view returns (uint256)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function safeTransferFrom(address from, address to, uint256 tokenId, bytes data) payable",
  "function safeTransferFrom(address from, address to, uint256 tokenId) payable",
  "function transferFrom(address from, address to, uint256 tokenId) payable",
  "function approve(address approved, uint256 tokenId) payable",
  "function setApprovalForAll(address operator, bool approved)",
  "function getApproved(uint256 tokenId) view returns (address)",
  "function isApprovedForAll(address owner, address operator) view returns (bool)",
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function tokenURI(uint256 tokenId) view returns (string)",
  "function totalSupply() view returns (uint256)",
  "function tokenByIndex(uint256 index) view returns (uint256)",
  "function tokenOfOwnerByIndex(address owner, uint256 index) view returns (uint256)",
]);

const collection = "0x0000000000000000000000000000000000000721" as Address;
const alice      = "0x1111111111111111111111111111111111111111" as Address;
const bob        = "0x2222222222222222222222222222222222222222" as Address;
const tokenId    = 42n;
const data       = Uint8Array.from([0xc0, 0xff, 0xee]);

const nft        = erc721(collection);
const metadata   = erc721Metadata(collection);
const enumerable = erc721Enumerable(collection);

const viemCall = (functionName: string, args: readonly unknown[]) =>
  hex.decode(encodeFunctionData({ abi, functionName, args } as any));

describe("erc721 spec", () => {
  const transfer = { from: alice, to: bob, tokenId };
  const cases: [string, { to: Address; data: RoUint8Array }, readonly unknown[]][] = [
    ["balanceOf",           nft.balanceOf({ owner: alice }),                    [alice]              ],
    ["ownerOf",             nft.ownerOf({ tokenId }),                           [tokenId]            ],
    ["safeTransferFrom",    nft.safeTransferFromWithData({ ...transfer, data }),
                            [alice, bob, tokenId, "0xc0ffee"]                                        ],
    ["safeTransferFrom",    nft.safeTransferFrom(transfer),                     [alice, bob, tokenId]],
    ["transferFrom",        nft.transferFrom(transfer),                         [alice, bob, tokenId]],
    ["approve",             nft.approve({ approved: bob, tokenId }),            [bob, tokenId]       ],
    ["setApprovalForAll",   nft.setApprovalForAll({ operator: bob, approved: true }), [bob, true]    ],
    ["getApproved",         nft.getApproved({ tokenId }),                       [tokenId]            ],
    ["isApprovedForAll",    nft.isApprovedForAll({ owner: alice, operator: bob }), [alice, bob]      ],
    ["name",                metadata.name(),                                    []                   ],
    ["symbol",              metadata.symbol(),                                  []                   ],
    ["tokenURI",            metadata.tokenURI({ tokenId }),                     [tokenId]            ],
    ["totalSupply",         enumerable.totalSupply(),                           []                   ],
    ["tokenByIndex",        enumerable.tokenByIndex({ index: 7n }),             [7n]                 ],
    ["tokenOfOwnerByIndex", enumerable.tokenOfOwnerByIndex({ owner: alice, index: 7n }), [alice, 7n] ],
  ];

  for (const [name, call, args] of cases)
    it(`${name}(${args.length} args) is the collection's call as viem encodes it`, () => {
      assert.strictEqual(call.to, collection);
      assert.deepStrictEqual(call.data, viemCall(name, args));
    });

  it("reads what the functions return", () => {
    const returned = (functionName: string, result: unknown) =>
      hex.decode(encodeFunctionResult({ abi, functionName, result } as any));

    const owner = deserialize(nft.ownerOf({ tokenId }).output, returned("ownerOf", alice));
    const count = deserialize(nft.balanceOf({ owner: alice }).output, returned("balanceOf", 3n));
    const isAll = deserialize(
      nft.isApprovedForAll({ owner: alice, operator: bob }).output,
      returned("isApprovedForAll", true),
    );
    const uri   = deserialize(metadata.tokenURI({ tokenId }).output, returned("tokenURI", "ipfs://x"));
    const third = deserialize(
      enumerable.tokenByIndex({ index: 2n }).output, returned("tokenByIndex", tokenId));
    pinEq<[typeof owner, typeof count, typeof isAll, typeof uri, typeof third],
          [Address, bigint, boolean, string, bigint]>(true);
    assert.deepStrictEqual([owner, count, isAll, uri, third], [alice, 3n, true, "ipfs://x", tokenId]);
  });

  it("has no output where nothing is returned", () => {
    assert.deepStrictEqual(Object.keys(nft.transferFrom({ from: alice, to: bob, tokenId })),
                           ["to", "data"]);
  });

  it("reads a call back from its calldata, an overload under its key", () => {
    const parse = buildParseCall(erc721Spec());
    assert.deepStrictEqual(
      parse(nft.safeTransferFromWithData({ from: alice, to: bob, tokenId, data }).data),
      { function: "safeTransferFromWithData", from: alice, to: bob, tokenId, data },
    );
  });
});

describe("erc721 token ids", () => {
  //ids counted up from zero fit a number
  const counted  = { binary: "uint", size: 4 } as const;
  const numbered = erc721(collection, counted);

  it("surfaces an id through the layout given for it, on a uint256 all the same", () => {
    pinEq<Parameters<typeof nft.ownerOf>,      [params: { readonly tokenId: bigint }]>(true);
    pinEq<Parameters<typeof numbered.ownerOf>, [params: { readonly tokenId: number }]>(true);
    assert.deepStrictEqual(numbered.ownerOf({ tokenId: 42 }).data, viemCall("ownerOf", [tokenId]));

    const { output } = erc721Enumerable(collection, counted).tokenByIndex({ index: 0n });
    const id = deserialize(output, hex.decode(encodeAbiParameters([{ type: "uint256" }], [42n])));
    pinEq<typeof id, number>(true);
    assert.strictEqual(id, 42);
  });

  it("rejects an id the layout cannot hold", () => {
    const tooLarge = hex.decode(encodeAbiParameters([{ type: "uint256" }], [2n ** 32n]));
    const { output } = erc721Enumerable(collection, counted).tokenByIndex({ index: 0n });
    assert.throws(() => deserialize(output, tooLarge));
  });
});

describe("erc721Events", () => {
  const parse = buildParseEvent(erc721Events());
  const topicsOf = (eventName: string, args: object) =>
    encodeEventTopics({ abi, eventName, args } as any) as Hex[];

  it("parses a Transfer, all of whose params are topics", () => {
    const parsed = parse({
      topics: topicsOf("Transfer", { from: alice, to: bob, tokenId }),
      data:   "0x",
    });
    assert.deepStrictEqual(parsed, { event: "Transfer", from: alice, to: bob, tokenId });
  });

  it("parses an Approval", () => {
    const parsed = parse({
      topics: topicsOf("Approval", { owner: alice, approved: bob, tokenId }),
      data:   "0x",
    });
    assert.deepStrictEqual(parsed, { event: "Approval", owner: alice, approved: bob, tokenId });
  });

  it("parses an ApprovalForAll, whose flag is data", () => {
    const parsed = parse({
      topics: topicsOf("ApprovalForAll", { owner: alice, operator: bob }),
      data:   encodeAbiParameters([{ type: "bool" }], [true]),
    });
    assert.deepStrictEqual(parsed,
      { event: "ApprovalForAll", owner: alice, operator: bob, approved: true });
  });

  it("types the id by its layout", () => {
    const parseNumbered = buildParseEvent(erc721Events({ binary: "uint", size: 4 }));
    const parsed = parseNumbered({
      topics: topicsOf("Transfer", { from: alice, to: bob, tokenId }),
      data:   "0x",
    });
    if (parsed.event === "Transfer")
      pinEq<typeof parsed.tokenId, number>(true);
    assert.deepStrictEqual(parsed, { event: "Transfer", from: alice, to: bob, tokenId: 42 });
  });

  //ERC-20's `Transfer` and `Approval` have the same signatures and index one param less, so a
  //  parser of both standards tells them apart by the number of topics, under keys of its own
  it("shares a parser with ERC-20's events once their keys differ", () => {
    assert.throws(() => buildParseEvent([...erc20Events(), ...erc721Events()]), /not distinct/);

    const [transfer, approval, approvalForAll] = erc721Events();
    const parseBoth = buildParseEvent([
      ...erc20Events(Usdc),
      [["NftTransfer", transfer[0]], transfer[1]],
      [["NftApproval", approval[0]], approval[1]],
      approvalForAll,
    ]);
    const nftTransfer = parseBoth({
      topics: topicsOf("Transfer", { from: alice, to: bob, tokenId }),
      data:   "0x",
    });
    const erc20Transfer = parseBoth({
      topics: topicsOf("Transfer", { from: alice, to: bob }).slice(0, 3),
      data:   encodeAbiParameters([{ type: "uint256" }], [5_000_000n]),
    });
    if (erc20Transfer.event === "Transfer")
      pinEq<typeof erc20Transfer.value, Amount<UsdcKind>>(true);
    assert.deepStrictEqual(nftTransfer, { event: "NftTransfer", from: alice, to: bob, tokenId });
    assert.deepStrictEqual(erc20Transfer,
      { event: "Transfer", from: alice, to: bob, value: usdc(5) });
  });
});

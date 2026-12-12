//Every code example in README.md lives here first: the README shows nothing this suite
//  doesn't typecheck, so the two can't drift apart silently. What needs a chain is typechecked
//  only (`typeOnly`); the rest runs, against viem's encoder where it has one to agree with.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Address, Hex, Account, Chain, PublicClient, Transport, WalletClient } from "viem";
import { isAddressEqual, parseAbi, encodeFunctionData,
         encodeEventTopics, encodeAbiParameters, encodeErrorResult, hashStruct } from "viem";
import type { RoUint8Array, Identity } from "@onrail-xyz/utils";
import { hex, utf8, bytes } from "@onrail-xyz/utils";
import { serialize, deserialize, boolItem } from "@onrail-xyz/binary-layout";
import type { Amount, Rate } from "@onrail-xyz/amount";
import type { UsdcKind, EthKind, GasKind } from "@onrail-xyz/common";
import { Usdc, usdc, Eth, eth, Gas, gas } from "@onrail-xyz/common";
import type { ContractMethods, Deadline, Eip712Domain, AbiWith } from "../src/index.js";
import { contractFromSpec, abiFunction, abiType,
         abiAmount, abiWith, abiTuple, abiArray,
         sigVariant, indexed, signatureOf, buildParseEvent,
         buildParseError, buildParseCall, abiEncodedItem, callItem,
         createQuery, toViemTx, erc20, erc20Spec, erc20Events, erc721,
         erc721Events, multicall3, multicall3Spec, multicall3Address,
         permit, erc3009, composePermitMsg, guessEip712Domain,
         toViemTypedData, composeTransferWithAuthorizationMsg,
         composeCancelAuthorizationMsg, randomAuthorizationNonce,
         uint256Item, addressItem, bytesNItem, deadlineItem, selectorOf,
         selectorEnumItem, selectorLayout, evmAmountItem, mappingSlot,
         paddedWordLayout, paddedFields, keccak256, eip712EncodeDataLayout } from "../src/index.js";
import { pinEq, typeOnly } from "./typeAssert.js";

const wethAddress = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const me          = "0x2222222222222222222222222222222222222222" as Address;
const recipient   = "0x3333333333333333333333333333333333333333" as Address;
declare const publicClient: PublicClient;
declare const walletClient: WalletClient<Transport, Chain, Account>;

// ---- In a Nutshell ----

const wad = abiAmount("uint256", Eth); //an Amount<EthKind>, coming and going

const wethSpec = [
  ...erc20Spec(Eth),
  abiFunction("deposit",  {}),
  abiFunction("withdraw", { wad }),
] as const;

const wethEvents = [
  ...erc20Events(Eth),
  sigVariant("Deposit",    { dst: indexed("address"), wad }),
  sigVariant("Withdrawal", { src: indexed("address"), wad }),
] as const;

const weth = contractFromSpec(wethAddress, wethSpec);

const wethAbi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function deposit() payable",
  "function withdraw(uint256 wad)",
  "function transfer(address to, uint256 value) returns (bool)",
  "event Deposit(address indexed dst, uint256 wad)",
  "event Withdrawal(address indexed src, uint256 wad)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
]);

const oneEth = 10n ** 18n;
const logOf = (topics: readonly unknown[], data: Hex) =>
  ({ address: wethAddress, topics: topics as Hex[], data }) as const;
const depositLog = logOf(
  encodeEventTopics({ abi: wethAbi, eventName: "Deposit", args: { dst: me } }),
  encodeAbiParameters([{ type: "uint256" }], [oneEth]),
);
const transferLog = logOf(
  encodeEventTopics({ abi: wethAbi, eventName: "Transfer", args: { from: me, to: recipient } }),
  encodeAbiParameters([{ type: "uint256" }], [oneEth]),
);

describe("README: in a nutshell", () => {
  it("typechecks the round trip through a chain", () => {
    typeOnly(async () => {
      const me    = walletClient.account.address;
      const query = createQuery(publicClient);

      //both reads travel in one Multicall3 request and are answered from the same block
      const [[balance, supply], blockNumber] = await query([
        weth.balanceOf({ owner: me }),
        weth.totalSupply(),
      ]);
      pinEq<typeof balance,     Amount<EthKind>>(true);
      pinEq<typeof supply,      Amount<EthKind>>(true);
      pinEq<typeof blockNumber, bigint         >(true);

      //deposit is payable: the write is call data, and the ether rides along as the value
      const hash =
        await walletClient.sendTransaction(toViemTx({ ...weth.deposit(), value: eth(1) }));

      //logs parse into the types the params declare
      const parseEvent = buildParseEvent(wethEvents);
      const { logs } = await publicClient.waitForTransactionReceipt({ hash });
      const events = logs.filter(log => isAddressEqual(log.address, wethAddress)).map(parseEvent);
      return events;
    });
  });

  it("encodes the calls as viem does", () => {
    assert.equal(
      hex.encode(weth.balanceOf({ owner: me }).data, true),
      encodeFunctionData({ abi: wethAbi, functionName: "balanceOf", args: [me] }),
    );
    assert.deepEqual(toViemTx({ ...weth.deposit(), value: eth(1) }), {
      to:    wethAddress,
      data:  encodeFunctionData({ abi: wethAbi, functionName: "deposit" }),
      value: oneEth,
    });
    assert.equal(
      toViemTx(weth.withdraw({ wad: eth(1) })).data,
      encodeFunctionData({ abi: wethAbi, functionName: "withdraw", args: [oneEth] }),
    );
  });

  it("parses the contract's logs", () => {
    const parseEvent = buildParseEvent(wethEvents);
    const events = [depositLog]
      .filter(log => isAddressEqual(log.address, wethAddress))
      .map(parseEvent);
    assert.deepEqual(events, [{ event: "Deposit", dst: me, wad: eth(1) }]);
  });
});

// ---- Contract Specs ----

describe("README: contract specs", () => {
  const usdcAmount = abiAmount("uint256", Usdc);

  it("builds the contract behind a function of its address", () => {
    const wethAt = (address: Address): ContractMethods<typeof wethSpec> =>
      contractFromSpec(address, wethSpec);

    assert.deepEqual(wethAt(wethAddress).deposit(), weth.deposit());

    //the row behind weth.balanceOf, as the erc20 spec declares it
    const row = abiFunction("balanceOf", { owner: "address" }, abiAmount("uint256", Eth));
    const { data } = contractFromSpec(wethAddress, [row]).balanceOf({ owner: me });
    assert.deepEqual(data, weth.balanceOf({ owner: me }).data);
  });

  it("gives an elementary type by its name", () => {
    const setApprovalForAll =
      abiFunction("setApprovalForAll", { operator: "address", approved: "bool" });
    const abi = parseAbi(["function setApprovalForAll(address, bool)"]);
    const nft = contractFromSpec(wethAddress, [setApprovalForAll]);
    assert.equal(
      hex.encode(nft.setApprovalForAll({ operator: me, approved: true }).data, true),
      encodeFunctionData({ abi, args: [me, true] }),
    );
  });

  it("spells a type from a type string and an item, and names it in a record", () => {
    const deadline = abiType("uint256", deadlineItem); //a Date | "infinity"
    const path     = abiType("(address,uint24)[]", {   //an array of structs
      binary: "array",
      layout: { token: addressItem, fee: { binary: "uint", size: 3 } },
    });

    const swap = abiFunction("swap", { owner: "address", deadline, path });
    const abi  = parseAbi(["function swap(address, uint256, (address,uint24)[])"]);
    assert.equal(
      hex.encode(contractFromSpec(wethAddress, [swap]).swap({
        owner:    me,
        deadline: new Date(1_900_000_000_000),
        path:     [{ token: recipient, fee: 500 }],
      }).data, true),
      encodeFunctionData({ abi, args: [me, 1_900_000_000n, [[recipient, 500]]] }),
    );
  });

  it("uses one type under several names", () => {
    const settle = abiFunction("settle", { fee: usdcAmount, refund: usdcAmount });
    const { data } = contractFromSpec(wethAddress, [settle]).settle({ fee: usdc(1), refund: usdc(2) });
    assert.deepEqual(
      data.subarray(4),
      hex.decode(encodeAbiParameters(
        [{ type: "uint256" }, { type: "uint256" }], [1_000_000n, 2_000_000n])),
    );
  });

  it("gives a domain's types names", () => {
    const pay = callItem("refund", { payees: abiArray("address"), amounts: abiArray(usdcAmount) });
    {
      const types = { usdc: usdcAmount } as const;

      const { abiFunction, sigVariant, abiTuple } = abiWith(types);

      const refund = abiFunction("refund", { payees: "address[]", amounts: "usdc[]" });
      const values = { payees: [me, recipient], amounts: [usdc(1), usdc(2)] };
      assert.deepEqual(contractFromSpec(wethAddress, [refund]).refund(values).data,
                       serialize(pay, values));
      void [sigVariant, abiTuple];

      const { signatureOf } = abiWith({ ...types, fee: abiAmount("uint64", Usdc) });
      assert.equal(
        signatureOf("settle", { payees: "address[]", amount: "usdc", fee: "fee" }),
        "settle(address[],uint256,uint64)",
      );
      {
        interface Types extends Identity<typeof types> {}
        const { abiFunction, sigVariant }: AbiWith<Types> = abiWith(types);
        const row = abiFunction("refund", { payees: "address[]", amount: "usdc" });
        pinEq<typeof row[1]["amount"], typeof usdcAmount>(true);
        void sigVariant;
      }
    }
  });

  it("builds structs and arrays from other types", () => {
    const identity = abiTuple({ firstName: "string", lastName: "string" });
    const message  = abiTuple({ sender: identity, recipient: identity, text: "string" });

    const send = abiFunction("send", { message, cc: abiArray(identity) });
    const sig  = "send(((string,string),(string,string),string),(string,string)[])";
    assert.equal(signatureOf(send[0], send[1]), sig);
    const ada   = { firstName: "Ada",   lastName: "Lovelace" };
    const grace = { firstName: "Grace", lastName: "Hopper"   };
    const abi   = parseAbi([
      "struct Identity { string firstName; string lastName; }",
      "struct Message { Identity sender; Identity recipient; string text; }",
      "function send(Message message, Identity[] cc)",
    ]);
    assert.equal(
      hex.encode(contractFromSpec(wethAddress, [send]).send({
        message: { sender: ada, recipient: grace, text: "hello" },
        cc:      [ada],
      }).data, true),
      encodeFunctionData({
        abi,
        args: [{ sender: ada, recipient: grace, text: "hello" }, [ada]],
      }),
    );
  });

  it("holds an amount to the width the contract holds it at", () => {
    const cap  = abiAmount("uint256", Usdc, 8); //a uint64 in storage, on a uint256 word
    const item = callItem("setCap", { cap });
    assert.equal(serialize(item, { cap: usdc(1) }).length, 4 + 32);
    assert.throws(() => serialize(item, { cap: usdc(20_000_000_000_000) }));
  });

  it("hands a call to the query function or to viem", () => {
    const call = weth.balanceOf({ owner: me });                   //{ to, data, output }
    const tx   = weth.transfer({ to: recipient, value: eth(1) }); //{ to, data }
    assert.deepEqual(Object.keys(call), ["to", "data", "output"]);
    assert.deepEqual(Object.keys(tx),   ["to", "data"]);
    assert.equal(
      hex.encode(tx.data, true),
      encodeFunctionData({ abi: wethAbi, functionName: "transfer", args: [recipient, oneEth] }),
    );

    typeOnly(() => walletClient.sendTransaction(toViemTx(tx)));
    assert.deepEqual(toViemTx({ ...tx, from: me }), {
      to:      wethAddress,
      data:    hex.encode(tx.data, true),
      account: me,
    });
  });

  it("names an overload's method apart from its ABI name", () => {
    const from    = "address";
    const to      = "address";
    const tokenId = abiType("uint256", uint256Item);
    const data    = "bytes";
    const nft = contractFromSpec(wethAddress, [
      abiFunction("safeTransferFrom", { from, to, tokenId }),
      abiFunction(["safeTransferFromWithData", "safeTransferFrom"], { from, to, tokenId, data }),
    ]);
    const args = { from: me, to: recipient, tokenId: 7n, data: new Uint8Array() };
    assert.deepEqual(
      nft.safeTransferFromWithData(args).data.subarray(0, 4),
      selectorOf("safeTransferFrom(address,address,uint256,bytes)"),
    );
  });

  it("parses events, errors and calldata", () => {
    const parseEvent = buildParseEvent(wethEvents);
    assert.deepEqual(parseEvent(transferLog),
      { event: "Transfer", from: me, to: recipient, value: eth(1) });

    //ERC-6093's errors, for a token that reverts with them
    const parseError = buildParseError([
      sigVariant("ERC20InsufficientBalance",
        { sender: "address", balance: usdcAmount, needed: usdcAmount }),
    ]);
    const revertData = hex.decode(encodeErrorResult({
      abi:       wethAbi,
      errorName: "ERC20InsufficientBalance",
      args:      [me, 50_000_000n, 100_000_000n],
    }));
    assert.deepEqual(parseError(revertData),
      { error: "ERC20InsufficientBalance", sender: me, balance: usdc(50), needed: usdc(100) });

    //calldata needs no variants: the spec's rows are its functions
    const parseCall = buildParseCall(wethSpec);
    assert.deepEqual(parseCall(weth.withdraw({ wad: eth(1) }).data),
      { function: "withdraw", wad: eth(1) });
  });
});

// ---- ABI Encoding ----

describe("README: ABI encoding", () => {
  it("encodes one layout in as many ways as there are types for it", () => {
    const half = { binary: "uint", size: 16 } as const;
    const pair = { hi: half, lo: half } as const;

    const sizeUnder = (type: string) =>
      serialize(abiEncodedItem(abiType(type, pair)), { hi: 1n, lo: 2n }).length;
    assert.equal(sizeUnder("bytes32"),           32); //one word
    assert.equal(sizeUnder("bytes"),             96); //its offset, a length word, the 32 bytes
    assert.equal(sizeUnder("(uint128,uint128)"), 64); //a tuple: two words
  });

  it("encodes a payload that travels as bytes", () => {
    //what a contract reads with abi.decode(data, (address, uint256))
    const payload = abiEncodedItem({ recipient: addressItem, amount: evmAmountItem(Usdc) });
    const data    = serialize(payload, { recipient, amount: usdc(5) }); //two words
    const encoded = encodeAbiParameters(
      [{ type: "address" }, { type: "uint256" }], [recipient, 5_000_000n]);
    assert.equal(hex.encode(data, true), encoded);

    //the same payload as a param: a `bytes` whose content is that encoding
    const relay = abiFunction("relay", { data: abiType("bytes", payload) });
    assert.equal(
      hex.encode(contractFromSpec(wethAddress, [relay])
        .relay({ data: { recipient, amount: usdc(5) } }).data, true),
      encodeFunctionData({ abi: parseAbi(["function relay(bytes data)"]), args: [encoded] }),
    );
  });
});

// ---- ERC20, permits, authorizations, queries ----

declare const spenderAddr: Address;
declare const toAddr:      Address;
declare const ownerAddr:   Address;
declare const collection:  Address;
declare const signature:   RoUint8Array;
declare const tokenName:   string;
declare const chainId:     number;
declare const nonce:       bigint;
declare const deadline:    Deadline;
declare const domain:      Eip712Domain;

describe("README: standards and queries", () => {
  it("typechecks the ERC20 example", () => {
    typeOnly(async () => {
      const query = createQuery(publicClient);
      const token = erc20("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", Usdc);

      //reads go into a query
      const [[name, decimals, balance]] = await query([
        token.name(),
        token.decimals(),
        token.balanceOf({ owner: ownerAddr }),
      ]);
      pinEq<[typeof name, typeof decimals, typeof balance],
            [string, number, Amount<UsdcKind>]>(true);

      //writes are calls for viem to send
      const approveTx  = token.approve({ spender: spenderAddr, value: usdc(1000) });
      const transferTx = token.transfer({ to: toAddr, value: usdc(500) });
      return [approveTx, transferTx];
    });
  });

  it("typechecks the ERC721 example", () => {
    typeOnly(async () => {
      const query = createQuery(publicClient);
      const nft = erc721(collection);

      const [[owner, approved]] = await query([
        nft.ownerOf({ tokenId: 42n }),
        nft.getApproved({ tokenId: 42n }),
      ]);
      pinEq<[typeof owner, typeof approved], [Address, Address]>(true);

      const hash = await walletClient.sendTransaction(
        toViemTx(nft.safeTransferFrom({ from: me, to: recipient, tokenId: 42n })));

      //ids that are counted up from zero fit a number
      const numbered = erc721(collection, { binary: "uint", size: 4 });
      return [hash, numbered.ownerOf({ tokenId: 42 })];
    });
  });

  it("holds ERC-20's and ERC-721's events in one parser", () => {
    const [transfer, approval, approvalForAll] = erc721Events();
    const parseEvent = buildParseEvent([
      ...erc20Events(Usdc),
      [["NftTransfer", transfer[0]], transfer[1]],
      [["NftApproval", approval[0]], approval[1]],
      approvalForAll,
    ]);
    const topics = encodeEventTopics({
      abi:  parseAbi(["event Transfer(address indexed from, address indexed to, uint256 indexed id)"]),
      args: { from: me, to: recipient, id: 42n },
    }) as Hex[];
    const parsed = parseEvent({ topics, data: "0x" });
    pinEq<
      typeof parsed["event"],
      "Transfer" | "Approval" | "NftTransfer" | "NftApproval" | "ApprovalForAll"
    >(true);
    assert.deepEqual(parsed, { event: "NftTransfer", from: me, to: recipient, tokenId: 42n });
  });

  it("typechecks the permit examples", () => {
    typeOnly(async () => {
      const query = createQuery(publicClient);
      const p = permit("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", Usdc);

      //the domain separator and the nonce, read in one query
      const [[domainSeparator, nonce]] = await query([
        p.DOMAIN_SEPARATOR(),
        p.nonces({ owner: ownerAddr }),
      ]);

      //the permit, as a call for viem to send
      const tx = p.permit({
        owner: ownerAddr, spender: spenderAddr, value: usdc(1000),
        deadline: new Date("2030-01-01"), signature,
      });

      const domain = guessEip712Domain(tokenName, wethAddress, chainId, domainSeparator);
      const permitData = composePermitMsg(
        ownerAddr, spenderAddr, usdc(1000), domain, nonce,
        deadline, //optional, defaults to "infinity"
      );
      const signed = await walletClient.signTypedData(toViemTypedData(permitData));
      return [tx, signed];
    });
  });

  it("typechecks the EIP-3009 example", () => {
    typeOnly(async () => {
      const validAfter  = new Date();
      const validBefore = deadline;

      const nonce = randomAuthorizationNonce();
      const authorization = composeTransferWithAuthorizationMsg(
        ownerAddr, toAddr, usdc(1000), domain, nonce,
        validBefore, //optional, defaults to "infinity"
        validAfter,  //optional, defaults to the epoch, i.e. valid immediately
      );
      const signature = await walletClient.signTypedData(toViemTypedData(authorization));

      const a = erc3009("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", Usdc);
      const tx = a.transferWithAuthorization({
        from: ownerAddr, to: toAddr, value: usdc(1000), validAfter, validBefore, nonce,
        signature: hex.decode(signature),
      });

      //a pending authorization is revoked by its holder through a second signature
      const cancellation = composeCancelAuthorizationMsg(ownerAddr, domain, nonce);
      return [tx, cancellation];
    });
  });

  it("reads Multicall3's own functions in a query", () => {
    typeOnly(async () => {
      const query = createQuery(publicClient);
      const token = erc20("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", Usdc);
      const chain = multicall3({ nativeKind: Eth, gasKind: Gas });

      //Multicall3's own reads go into a query like any other: ETH next to a token, from one block
      const [[tokens, ether, baseFee]] = await query([
        token.balanceOf({ owner: ownerAddr }),
        chain.getEthBalance({ addr: ownerAddr }),
        chain.getBasefee(),
      ]);
      const burned = gas(21_000).mul(baseFee);
      pinEq<[typeof tokens, typeof ether, typeof baseFee, typeof burned],
            [Amount<UsdcKind>, Amount<EthKind>, Rate<EthKind, GasKind>, Amount<EthKind>]>(true);
    });
  });

  it("sends a Multicall3 batch as a transaction and reads it back from calldata", () => {
    const chain    = multicall3();
    const callData = new Uint8Array([1, 2, 3]);
    const calls    = [{ target: wethAddress, allowFailure: false, callData }] as const;

    const batch = chain.aggregate3({ calls });
    typeOnly(() => walletClient.sendTransaction(toViemTx(batch)));
    assert.deepEqual(toViemTx(batch), { to: multicall3Address, data: hex.encode(batch.data, true) });

    const parseCall = buildParseCall(multicall3Spec());
    assert.deepEqual(parseCall(batch.data), { function: "aggregate3", calls });
  });

  it("typechecks the query examples", () => {
    typeOnly(async () => {
      const query = createQuery(publicClient);
      const token = erc20("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", Usdc);

      const [[balance, allowance], blockNumber, blockHash, blockTime] = await query(
        [
          token.balanceOf({ owner: ownerAddr }),
          token.allowance({ owner: ownerAddr, spender: spenderAddr }),
        ],
        "latest",
      );
      pinEq<[typeof balance, typeof allowance], [Amount<UsdcKind>, Amount<UsdcKind>]>(true);
      pinEq<[typeof blockNumber, typeof blockHash, typeof blockTime],
            [bigint, RoUint8Array, Date]>(true);

    });

    typeOnly(async () => {
      const query     = createQuery(publicClient);
      const owner     = ownerAddr;
      const spender   = spenderAddr;
      const tokenAddr = toAddr;

      const balanceOf = callItem("balanceOf", { owner: "address" });
      const data      = serialize(balanceOf, { owner });

      const [[rawBytes, amount]] = await query(
        [
          { to: tokenAddr, data },                               //the returned bytes
          { to: tokenAddr, data, output: evmAmountItem(Usdc) }, //read through the output
        ],
        "latest",
      );
      pinEq<[typeof rawBytes, typeof amount], [RoUint8Array, Amount<UsdcKind>]>(true);

      const allowance = callItem("allowance", { owner: "address", spender: "address" });

      const [[maybeAllowance]] = await query([
        { to: tokenAddr, data: serialize(allowance, { owner, spender }),
          output: evmAmountItem(Usdc), allowFailure: true },
      ]);
      if (maybeAllowance.success)
        console.log(maybeAllowance.data);
    });
  });
});

describe("README: encodeData as a layout", () => {
  it("serializes what hashStruct hashes after the type hash", () => {
    const to = me;
    const transferLayout = eip712EncodeDataLayout([
      { name: "to",    type: "address" },
      { name: "value", type: "uint256" },
    ]);

    const encoded = serialize(transferLayout, { to, value: 5n }); //two words
    const message = deserialize(transferLayout, encoded);         //=> { to, value: 5n }
    assert.deepEqual(message, { to, value: 5n });

    const types = { Transfer: [{ name: "to", type: "address" }, { name: "value", type: "uint256" }] };
    const typeHash = keccak256(utf8.encode("Transfer(address to,uint256 value)"));
    assert.equal(
      hex.encode(keccak256(bytes.concat(typeHash, encoded)), true),
      hashStruct({ data: { to, value: 5n }, primaryType: "Transfer", types }),
    );
  });
});

// ---- EVM Layout Primitives ----

describe("README: layout primitives", () => {
  it("runs the primitives tour", () => {
    //a 4-byte function selector; the signature must be canonical: no parameter names, no
    //  whitespace, and no type aliases (`uint256`, not `uint`)
    const sel = selectorOf("transfer(address,uint256)");
    assert.equal(hex.encode(sel), "a9059cbb");

    //a struct behind a function selector
    const transferLayout = selectorLayout("transfer(address,uint256)")({
      to:    paddedWordLayout(addressItem),
      value: uint256Item,
    });
    const abi = parseAbi(["function transfer(address to, uint256 value)"]);
    assert.equal(
      hex.encode(serialize(transferLayout, { to: me, value: 5n }), true),
      encodeFunctionData({ abi, args: [me, 5n] }),
    );

    //the ABI's bytes4 on its word: right-padded, unlike everything else on one
    const tag = bytesNItem(4);
    assert.equal(hex.encode(serialize(tag, sel)), "a9059cbb".padEnd(64, "0"));

    //...or with content: an item of 4 bytes in place of the width, here selectors named by function
    const op = bytesNItem(selectorEnumItem(["pause()", "unpause(uint256)"])); //"pause" | "unpause"
    assert.equal(deserialize(op, serialize(op, "pause")), "pause");

    //the storage slot of a Solidity mapping's value
    const slot = mappingSlot(me, 3n);
    assert.equal(slot, BigInt(hex.encode(keccak256(serialize(
      paddedFields({ key: addressItem, slot: uint256Item }), { key: me, slot: 3n },
    )), true)));

    //every field of a struct on a word of its own: the ABI's static parameter list
    const staticParams = paddedFields({ to: addressItem, value: uint256Item, flag: boolItem() });
    assert.equal(serialize(staticParams, { to: me, value: 1n, flag: true }).length, 3 * 32);
  });
});

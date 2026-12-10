import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hex } from "@onrail-xyz/utils";
import { keccak256 } from "../src/hashing.js";

//guards the re-export surface: a noble upgrade that moves a subpath or renames/redefines an
//  algorithm has to fail here rather than in a dependent package
describe("hashing re-exports", () => {
  it("should hash keccak with the pre-standardization padding", () => {
    //node has no keccak to agree with, so the ubiquitous empty input vector serves
    assert.strictEqual(hex.encode(keccak256(new Uint8Array())),
      "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
    );
  });
});

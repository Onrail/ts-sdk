import { describe, it } from "node:test";
import type { RoUint8Array } from "@onrail-xyz/utils";
import type { DeriveType } from "@onrail-xyz/binary-layout";
import type { Amount } from "@onrail-xyz/amount";
import { Usdc } from "@onrail-xyz/common";
import { abiBytesItem, abiAmount } from "../src/index.js";
import { pinEq } from "./typeAssert.js";

type UsdcKind = typeof Usdc;

const uint8 = { binary: "uint", size: 1 } as const;

describe("options and kinds that may be absent", () => {
  //regression: `{ layout: maybeLayout }` inferred the layout without its undefined wherever `?`
  //  re-added it, and the payload claimed the layout's type while arriving as raw bytes
  it("abiBytesItem types either payload", () => {
    const maybe = abiBytesItem({ layout: undefined as typeof uint8 | undefined });
    const given = abiBytesItem({ layout: uint8 }), raw = abiBytesItem();
    pinEq<DeriveType<typeof maybe>, number | RoUint8Array>(true);
    pinEq<DeriveType<typeof given>, number>(true);
    pinEq<DeriveType<typeof raw>,   RoUint8Array>(true);
    const declared = abiBytesItem({} as { layout?: typeof uint8 });
    pinEq<DeriveType<typeof declared>, number | RoUint8Array>(true);
  });
  it("abiAmount types the union the kind may yield", () => {
    const maybe = abiAmount("uint256", undefined as UsdcKind | undefined);
    const given = abiAmount("uint256", Usdc);
    pinEq<DeriveType<typeof maybe.layout>, Amount<UsdcKind> | bigint>(true);
    pinEq<DeriveType<typeof given.layout>, Amount<UsdcKind>>(true);
  });
});

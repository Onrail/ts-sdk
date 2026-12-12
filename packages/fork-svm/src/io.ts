import { readdir, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import type { Address } from "@solana/kit";
import type { OptionalArg } from "@onrail-xyz/utils";
import { jsonStringify, jsonParse, bigintCodec, bytesCodec, dateCodec } from "@onrail-xyz/utils";
import type { KindWithAtomic } from "@onrail-xyz/amount";
import { fromAtomicIfKind, toAtomicIfAmount } from "@onrail-xyz/common";
import type { LamportsType } from "@onrail-xyz/svm";
import type { Snapshot } from "./forkSvm.js";
import type { AccountInfo as RawAccountInfo } from "./liteSvm.js";

const codecs = [bigintCodec, bytesCodec, dateCodec];

const toPaths = (filepath: string) => {
  const basepath = filepath + (filepath.endsWith("/") ? "" : "/");
  return {
    accountsPath: basepath + "accounts/",
    metaFilename: basepath + "meta.json",
  };
};

const utf8 = { encoding: "utf8" } as const;

//the files hold lamports whatever the snapshot's SOL kind, so that any kind can read them back
export async function writeToDisc(
  filepath: string,
  snapshot: Snapshot<KindWithAtomic | undefined>,
): Promise<void> {
  const { accountsPath, metaFilename } = toPaths(filepath);
  const { accounts, ...meta } = snapshot;

  await mkdir(accountsPath, { recursive: true });

  const filenames = Object.keys(accounts).map(addr => addr + ".json");
  const stale = (await readdir(accountsPath))
    .filter(name => name.endsWith(".json") && !filenames.includes(name));

  await Promise.all([
    writeFile(metaFilename, jsonStringify(meta, codecs), utf8),
    ...Object.entries(accounts).map(([addr, acc]) => {
      const raw = acc && { ...acc, lamports: toAtomicIfAmount(acc.lamports) };
      return writeFile(accountsPath + addr + ".json", jsonStringify(raw, codecs), utf8);
    }),
    //accounts of a previous snapshot in the same directory would otherwise be read back too
    ...stale.map(name => rm(accountsPath + name)),
  ]);
}

export function readFromDisc(filepath: string): Promise<Snapshot>;
export function readFromDisc<const KS extends KindWithAtomic | undefined>(
  filepath:   string,
  ...solKind: OptionalArg<KS>
): Promise<Snapshot<KS>>;
export async function readFromDisc(
  filepath:     string,
  ...[solKind]: OptionalArg<KindWithAtomic | undefined>
): Promise<Snapshot<KindWithAtomic | undefined>> {
  const { accountsPath, metaFilename } = toPaths(filepath);

  const [meta, accountFilenames] = await Promise.all([
    readFile(metaFilename, utf8).then(json => jsonParse(json, codecs)) as Promise<any>,
    readdir(accountsPath)
      .then(filenames => filenames.filter(name => name.endsWith(".json")))
      .catch(e => {
        if (e?.code !== "ENOENT")
          throw e;
        return [];
      })
  ]);

  if (typeof meta?.blockhash !== "string" || !meta?.clock)
    throw new Error(`Not a snapshot: ${metaFilename} has no blockhash/clock`);

  const accountEntries = await Promise.all(accountFilenames.map(async filename =>
    readFile(accountsPath + filename, utf8)
      .then(json => jsonParse(json, codecs) as RawAccountInfo | null)
      .then(acc => acc && {
        ...acc,
        lamports: fromAtomicIfKind(acc.lamports, solKind) as LamportsType<typeof solKind>,
      })
      .then(acc => [filename.slice(0, -".json".length) as Address, acc] as const),
  ));

  return { ...(meta as Omit<Snapshot, "accounts">), accounts: Object.fromEntries(accountEntries) };
}

import { and, desc, eq, gt, sql } from "drizzle-orm";
import type { Address, Hex } from "viem";
import { getDb, hasDatabaseUrl, quotes, type QuoteRow } from "@/db";

export interface SerializedQuantumQuote {
  maker: Address;
  keyEpoch: string;
  baseToken: Address;
  quoteToken: Address;
  makerSellsBase: boolean;
  baseAmount: string;
  quoteAmount: string;
  expiry: string;
  salt: string;
}

export interface SerializedWotsProof {
  leafIndex: number;
  signature: Hex[];
  merklePath: Hex[];
}

export interface StoredQuantumQuote {
  digest: Hex;
  pairId: Hex;
  quote: SerializedQuantumQuote;
  proof: SerializedWotsProof;
  pubSeed: Hex;
  expectedRoot: Hex;
  createdAt: number;
}

export type QuoteStorageMode = "postgres" | "memory";

interface QuoteStoreGlobal {
  __quantumDexMemoryQuotes?: Map<string, StoredQuantumQuote>;
}

const globalStore = globalThis as unknown as QuoteStoreGlobal;

function getMemoryMap(): Map<string, StoredQuantumQuote> {
  if (!globalStore.__quantumDexMemoryQuotes) {
    globalStore.__quantumDexMemoryQuotes = new Map<string, StoredQuantumQuote>();
  }
  return globalStore.__quantumDexMemoryQuotes;
}

export function getQuoteStorageMode(): QuoteStorageMode {
  return hasDatabaseUrl() ? "postgres" : "memory";
}

function rowToStoredQuote(row: QuoteRow): StoredQuantumQuote {
  return {
    digest: row.digest as Hex,
    pairId: row.pairId as Hex,
    quote: {
      maker: row.maker as Address,
      keyEpoch: row.keyEpoch,
      baseToken: row.baseToken as Address,
      quoteToken: row.quoteToken as Address,
      makerSellsBase: row.makerSellsBase,
      baseAmount: row.baseAmount,
      quoteAmount: row.quoteAmount,
      expiry: row.expiry.toString(),
      salt: row.salt,
    },
    proof: {
      leafIndex: row.leafIndex,
      signature: row.signature,
      merklePath: row.merklePath,
    },
    pubSeed: row.pubSeed as Hex,
    expectedRoot: row.expectedRoot as Hex,
    createdAt: Number(row.createdAt),
  };
}

export async function pingQuoteDatabase(): Promise<boolean> {
  if (!hasDatabaseUrl()) {
    return false;
  }
  try {
    const db = getDb();
    await db.execute(sql`SELECT 1`);
    return true;
  } catch {
    return false;
  }
}

export async function saveQuote(
  record: StoredQuantumQuote
): Promise<StoredQuantumQuote> {
  const normalized: StoredQuantumQuote = {
    ...record,
    digest: record.digest.toLowerCase() as Hex,
    pairId: record.pairId.toLowerCase() as Hex,
  };

  if (getQuoteStorageMode() === "postgres") {
    const db = getDb();
    await db
      .insert(quotes)
      .values({
        digest: normalized.digest,
        pairId: normalized.pairId,
        maker: normalized.quote.maker.toLowerCase(),
        keyEpoch: normalized.quote.keyEpoch,
        baseToken: normalized.quote.baseToken,
        quoteToken: normalized.quote.quoteToken,
        makerSellsBase: normalized.quote.makerSellsBase,
        baseAmount: normalized.quote.baseAmount,
        quoteAmount: normalized.quote.quoteAmount,
        expiry: BigInt(normalized.quote.expiry),
        salt: normalized.quote.salt,
        leafIndex: normalized.proof.leafIndex,
        signature: normalized.proof.signature,
        merklePath: normalized.proof.merklePath,
        pubSeed: normalized.pubSeed,
        expectedRoot: normalized.expectedRoot,
        status: "active",
        createdAt: normalized.createdAt,
      })
      .onConflictDoNothing({ target: quotes.digest });

    return normalized;
  }

  const map = getMemoryMap();
  if (!map.has(normalized.digest)) {
    map.set(normalized.digest, normalized);
  }
  return map.get(normalized.digest)!;
}

export async function getQuoteByDigest(
  digest: Hex
): Promise<StoredQuantumQuote | null> {
  const key = digest.toLowerCase();

  if (getQuoteStorageMode() === "postgres") {
    const db = getDb();
    const rows = await db
      .select()
      .from(quotes)
      .where(eq(quotes.digest, key))
      .limit(1);

    if (rows.length === 0) return null;
    return rowToStoredQuote(rows[0]);
  }

  return getMemoryMap().get(key) ?? null;
}

export interface ListQuotesFilter {
  pairId?: string;
  maker?: string;
  nowSec?: bigint;
}

export async function listActiveQuotes(
  filter: ListQuotesFilter = {}
): Promise<StoredQuantumQuote[]> {
  const nowSec = filter.nowSec ?? BigInt(Math.floor(Date.now() / 1000));
  const pairIdFilter = filter.pairId?.trim().toLowerCase();
  const makerFilter = filter.maker?.trim().toLowerCase();

  if (getQuoteStorageMode() === "postgres") {
    const db = getDb();
    const conditions = [eq(quotes.status, "active"), gt(quotes.expiry, nowSec)];

    if (pairIdFilter) {
      conditions.push(eq(quotes.pairId, pairIdFilter));
    }
    if (makerFilter) {
      conditions.push(eq(quotes.maker, makerFilter));
    }

    const rows = await db
      .select()
      .from(quotes)
      .where(and(...conditions))
      .orderBy(desc(quotes.createdAt))
      .limit(200);

    return rows.map(rowToStoredQuote);
  }

  const results: StoredQuantumQuote[] = [];
  for (const item of getMemoryMap().values()) {
    if (BigInt(item.quote.expiry) <= nowSec) continue;
    if (pairIdFilter && item.pairId.toLowerCase() !== pairIdFilter) continue;
    if (makerFilter && item.quote.maker.toLowerCase() !== makerFilter) continue;
    results.push(item);
  }

  results.sort((a, b) => b.createdAt - a.createdAt);
  return results;
}

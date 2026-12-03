import { and, desc, eq, gt, sql } from "drizzle-orm";
import type { Address, Hex } from "viem";
import {
  getDb,
  hasDatabaseUrl,
  sealedQuotes,
  type SealedQuoteRow,
  type SealedQuoteStatus,
} from "@/db";

export interface StoredSealedQuote {
  id: string;
  pairId: Hex;
  baseToken: Address;
  quoteToken: Address;
  commitment: Hex;
  salt: Hex;
  iv: string;
  ciphertext: string;
  expiry: string;
  status: SealedQuoteStatus;
  fillTxHash: Hex | null;
  createdAt: number;
}

export type SealedQuoteStorageMode = "postgres" | "memory";

interface SealedQuoteStoreGlobal {
  __quantumDexMemorySealedQuotes?: Map<string, StoredSealedQuote>;
  __quantumDexSealedQuotesInitPromise?: Promise<void> | null;
}

const globalStore = globalThis as unknown as SealedQuoteStoreGlobal;

function getMemoryMap(): Map<string, StoredSealedQuote> {
  if (!globalStore.__quantumDexMemorySealedQuotes) {
    globalStore.__quantumDexMemorySealedQuotes = new Map<
      string,
      StoredSealedQuote
    >();
  }
  return globalStore.__quantumDexMemorySealedQuotes;
}

export function getSealedQuoteStorageMode(): SealedQuoteStorageMode {
  return hasDatabaseUrl() ? "postgres" : "memory";
}

/**
 * Safely auto-initializes the `sealed_quotes` table on cold start so production
 * never 500s even before `drizzle-kit push` is executed.
 */
export async function ensureSealedQuotesTable(): Promise<void> {
  if (!hasDatabaseUrl()) return;
  if (!globalStore.__quantumDexSealedQuotesInitPromise) {
    globalStore.__quantumDexSealedQuotesInitPromise = (async () => {
      const db = getDb();
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS sealed_quotes (
          id TEXT PRIMARY KEY,
          pair_id TEXT NOT NULL,
          base_token TEXT NOT NULL,
          quote_token TEXT NOT NULL,
          commitment TEXT NOT NULL UNIQUE,
          salt TEXT NOT NULL,
          iv TEXT NOT NULL,
          ciphertext TEXT NOT NULL,
          expiry BIGINT NOT NULL,
          status TEXT NOT NULL DEFAULT 'sealed',
          fill_tx_hash TEXT,
          created_at BIGINT NOT NULL
        )
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS idx_sealed_quotes_pair_status_expiry
        ON sealed_quotes (pair_id, status, expiry)
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS idx_sealed_quotes_status_expiry
        ON sealed_quotes (status, expiry)
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS idx_sealed_quotes_commitment
        ON sealed_quotes (commitment)
      `);
    })().catch((err) => {
      globalStore.__quantumDexSealedQuotesInitPromise = null;
      throw err;
    });
  }
  return globalStore.__quantumDexSealedQuotesInitPromise;
}

function rowToStoredSealedQuote(row: SealedQuoteRow): StoredSealedQuote {
  return {
    id: row.id,
    pairId: row.pairId as Hex,
    baseToken: row.baseToken as Address,
    quoteToken: row.quoteToken as Address,
    commitment: row.commitment as Hex,
    salt: row.salt as Hex,
    iv: row.iv,
    ciphertext: row.ciphertext,
    expiry: row.expiry.toString(),
    status: row.status,
    fillTxHash: (row.fillTxHash as Hex | null) ?? null,
    createdAt: Number(row.createdAt),
  };
}

export async function saveSealedQuote(
  record: StoredSealedQuote
): Promise<StoredSealedQuote> {
  const normalized: StoredSealedQuote = {
    ...record,
    pairId: record.pairId.toLowerCase() as Hex,
    commitment: record.commitment.toLowerCase() as Hex,
    salt: record.salt.toLowerCase() as Hex,
  };

  if (getSealedQuoteStorageMode() === "postgres") {
    await ensureSealedQuotesTable();
    const db = getDb();
    await db
      .insert(sealedQuotes)
      .values({
        id: normalized.id,
        pairId: normalized.pairId,
        baseToken: normalized.baseToken,
        quoteToken: normalized.quoteToken,
        commitment: normalized.commitment,
        salt: normalized.salt,
        iv: normalized.iv,
        ciphertext: normalized.ciphertext,
        expiry: BigInt(normalized.expiry),
        status: normalized.status,
        fillTxHash: normalized.fillTxHash,
        createdAt: normalized.createdAt,
      })
      .onConflictDoNothing({ target: sealedQuotes.commitment });

    return normalized;
  }

  const map = getMemoryMap();
  if (!map.has(normalized.id)) {
    map.set(normalized.id, normalized);
  }
  return map.get(normalized.id)!;
}

export async function getSealedQuoteById(
  id: string
): Promise<StoredSealedQuote | null> {
  const key = id.trim();
  if (!key) return null;

  if (getSealedQuoteStorageMode() === "postgres") {
    await ensureSealedQuotesTable();
    const db = getDb();
    const rows = await db
      .select()
      .from(sealedQuotes)
      .where(eq(sealedQuotes.id, key))
      .limit(1);

    if (rows.length === 0) return null;
    return rowToStoredSealedQuote(rows[0]);
  }

  return getMemoryMap().get(key) ?? null;
}

export async function getSealedQuoteByCommitment(
  commitment: Hex
): Promise<StoredSealedQuote | null> {
  const key = commitment.toLowerCase();

  if (getSealedQuoteStorageMode() === "postgres") {
    await ensureSealedQuotesTable();
    const db = getDb();
    const rows = await db
      .select()
      .from(sealedQuotes)
      .where(eq(sealedQuotes.commitment, key))
      .limit(1);

    if (rows.length === 0) return null;
    return rowToStoredSealedQuote(rows[0]);
  }

  for (const item of getMemoryMap().values()) {
    if (item.commitment.toLowerCase() === key) {
      return item;
    }
  }
  return null;
}

export interface ListSealedQuotesFilter {
  pairId?: string;
  nowSec?: bigint;
}

export async function listActiveSealedQuotes(
  filter: ListSealedQuotesFilter = {}
): Promise<StoredSealedQuote[]> {
  const nowSec = filter.nowSec ?? BigInt(Math.floor(Date.now() / 1000));
  const pairIdFilter = filter.pairId?.trim().toLowerCase();

  if (getSealedQuoteStorageMode() === "postgres") {
    await ensureSealedQuotesTable();
    const db = getDb();
    const conditions = [
      eq(sealedQuotes.status, "sealed"),
      gt(sealedQuotes.expiry, nowSec),
    ];

    if (pairIdFilter) {
      conditions.push(eq(sealedQuotes.pairId, pairIdFilter));
    }

    const rows = await db
      .select()
      .from(sealedQuotes)
      .where(and(...conditions))
      .orderBy(desc(sealedQuotes.createdAt))
      .limit(200);

    return rows.map(rowToStoredSealedQuote);
  }

  const results: StoredSealedQuote[] = [];
  for (const item of getMemoryMap().values()) {
    if (item.status !== "sealed") continue;
    if (BigInt(item.expiry) <= nowSec) continue;
    if (pairIdFilter && item.pairId.toLowerCase() !== pairIdFilter) continue;
    results.push(item);
  }

  results.sort((a, b) => b.createdAt - a.createdAt);
  return results;
}

export async function updateSealedQuoteStatus(
  id: string,
  status: SealedQuoteStatus,
  fillTxHash: Hex | null = null
): Promise<StoredSealedQuote | null> {
  const key = id.trim();
  if (!key) return null;

  if (getSealedQuoteStorageMode() === "postgres") {
    await ensureSealedQuotesTable();
    const db = getDb();
    const rows = await db
      .update(sealedQuotes)
      .set({
        status,
        fillTxHash: fillTxHash ? fillTxHash.toLowerCase() : null,
      })
      .where(eq(sealedQuotes.id, key))
      .returning();

    if (rows.length === 0) return null;
    return rowToStoredSealedQuote(rows[0]);
  }

  const map = getMemoryMap();
  const existing = map.get(key);
  if (!existing) return null;
  const updated: StoredSealedQuote = {
    ...existing,
    status,
    fillTxHash: fillTxHash ? (fillTxHash.toLowerCase() as Hex) : existing.fillTxHash,
  };
  map.set(key, updated);
  return updated;
}

import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
} from "drizzle-orm/pg-core";
import type { Hex } from "viem";

export type QuoteStatus = "active" | "consumed" | "expired" | "cancelled";

export const quotes = pgTable(
  "quotes",
  {
    digest: text("digest").primaryKey(),
    pairId: text("pair_id").notNull(),
    maker: text("maker").notNull(),
    keyEpoch: text("key_epoch").notNull(),
    baseToken: text("base_token").notNull(),
    quoteToken: text("quote_token").notNull(),
    makerSellsBase: boolean("maker_sells_base").notNull(),
    baseAmount: text("base_amount").notNull(),
    quoteAmount: text("quote_amount").notNull(),
    expiry: bigint("expiry", { mode: "bigint" }).notNull(),
    salt: text("salt").notNull(),
    leafIndex: integer("leaf_index").notNull(),
    signature: jsonb("signature").$type<Hex[]>().notNull(),
    merklePath: jsonb("merkle_path").$type<Hex[]>().notNull(),
    pubSeed: text("pub_seed").notNull(),
    expectedRoot: text("expected_root").notNull(),
    status: text("status").$type<QuoteStatus>().notNull().default("active"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("idx_quotes_pair_status_expiry").on(
      table.pairId,
      table.status,
      table.expiry
    ),
    index("idx_quotes_maker_status_expiry").on(
      table.maker,
      table.status,
      table.expiry
    ),
    index("idx_quotes_status_expiry").on(table.status, table.expiry),
  ]
);

export type QuoteRow = typeof quotes.$inferSelect;
export type NewQuoteRow = typeof quotes.$inferInsert;

export type SealedQuoteStatus = "sealed" | "filled" | "cancelled";

/**
 * Companion table for Pipeline #2 — Sealed Private RFQ.
 * PRIVACY INVARIANT: Never stores secret, baseAmount, quoteAmount, price,
 * maker, makerRoot, pubSeed, or WOTS+ signature — only opaque ciphertext,
 * Keccak256 commitment, pair metadata, and expiry.
 */
export const sealedQuotes = pgTable(
  "sealed_quotes",
  {
    id: text("id").primaryKey(),
    pairId: text("pair_id").notNull(),
    baseToken: text("base_token").notNull(),
    quoteToken: text("quote_token").notNull(),
    commitment: text("commitment").notNull().unique(),
    salt: text("salt").notNull(),
    iv: text("iv").notNull(),
    ciphertext: text("ciphertext").notNull(),
    expiry: bigint("expiry", { mode: "bigint" }).notNull(),
    status: text("status")
      .$type<SealedQuoteStatus>()
      .notNull()
      .default("sealed"),
    fillTxHash: text("fill_tx_hash"),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (table) => [
    index("idx_sealed_quotes_pair_status_expiry").on(
      table.pairId,
      table.status,
      table.expiry
    ),
    index("idx_sealed_quotes_status_expiry").on(table.status, table.expiry),
    index("idx_sealed_quotes_commitment").on(table.commitment),
  ]
);

export type SealedQuoteRow = typeof sealedQuotes.$inferSelect;
export type NewSealedQuoteRow = typeof sealedQuotes.$inferInsert;

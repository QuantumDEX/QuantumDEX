import { neon } from "@neondatabase/serverless";
import { drizzle, type NeonHttpDatabase } from "drizzle-orm/neon-http";
import * as schema from "./schema";

export type QuantumDexDb = NeonHttpDatabase<typeof schema>;

interface DbGlobal {
  __quantumDexDrizzleDb?: QuantumDexDb;
  __quantumDexDrizzleUrl?: string;
}

const globalDb = globalThis as unknown as DbGlobal;

export function hasDatabaseUrl(): boolean {
  return Boolean(
    process.env.DATABASE_URL && process.env.DATABASE_URL.trim().length > 0
  );
}

export function getDb(): QuantumDexDb {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not configured");
  }

  if (
    !globalDb.__quantumDexDrizzleDb ||
    globalDb.__quantumDexDrizzleUrl !== databaseUrl
  ) {
    const sql = neon(databaseUrl);
    globalDb.__quantumDexDrizzleDb = drizzle(sql, { schema });
    globalDb.__quantumDexDrizzleUrl = databaseUrl;
  }

  return globalDb.__quantumDexDrizzleDb;
}

export * from "./schema";

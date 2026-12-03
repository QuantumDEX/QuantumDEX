import type { Hex } from "viem";
import { type WotsKeyset, generateWotsKeyset } from "./wots";

export const KEYSET_STORAGE_KEY = "quantum_dex_wots_keyset_v1";

export interface StoredKeysetRecord {
  version: 1;
  label: string;
  createdAt: number;
  masterSeed: Hex;
  pubSeed: Hex;
  treeHeight: number;
  merkleRoot: Hex;
  usedLeaves: number[];
}

export interface EncryptedKeysetBundle {
  format: "QUANTUM_DEX_WOTS_KEYSET_ENCRYPTED_V1";
  kdf: "PBKDF2-SHA256";
  cipher: "AES-256-GCM";
  iterations: number;
  saltHex: string;
  ivHex: string;
  ciphertextHex: string;
  merkleRoot: Hex;
  pubSeed: Hex;
  treeHeight: number;
  createdAt: number;
}

export function loadStoredKeysetRecord(): StoredKeysetRecord | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(KEYSET_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredKeysetRecord>;
    if (
      parsed.version !== 1 ||
      typeof parsed.masterSeed !== "string" ||
      typeof parsed.pubSeed !== "string" ||
      typeof parsed.merkleRoot !== "string" ||
      typeof parsed.treeHeight !== "number"
    ) {
      return null;
    }
    return {
      version: 1,
      label: typeof parsed.label === "string" ? parsed.label : "Primary PQ Keyset",
      createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : Date.now(),
      masterSeed: parsed.masterSeed as Hex,
      pubSeed: parsed.pubSeed as Hex,
      treeHeight: parsed.treeHeight,
      merkleRoot: parsed.merkleRoot as Hex,
      usedLeaves: Array.isArray(parsed.usedLeaves)
        ? parsed.usedLeaves.filter((n): n is number => Number.isInteger(n) && n >= 0)
        : [],
    };
  } catch {
    return null;
  }
}

export function saveStoredKeysetRecord(record: StoredKeysetRecord): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(KEYSET_STORAGE_KEY, JSON.stringify(record));
}

export function clearStoredKeysetRecord(): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(KEYSET_STORAGE_KEY);
}

export function createKeysetRecordFromKeyset(
  keyset: WotsKeyset,
  label = "Elysium PQ Keyset"
): StoredKeysetRecord {
  return {
    version: 1,
    label,
    createdAt: Date.now(),
    masterSeed: keyset.masterSeed,
    pubSeed: keyset.pubSeed,
    treeHeight: keyset.treeHeight,
    merkleRoot: keyset.merkleRoot,
    usedLeaves: [],
  };
}

export function hydrateKeyset(record: StoredKeysetRecord): WotsKeyset {
  return generateWotsKeyset(record.treeHeight, record.masterSeed);
}

export function getNextUnusedLeaf(record: StoredKeysetRecord): number | null {
  const capacity = 1 << record.treeHeight;
  const used = new Set(record.usedLeaves);
  for (let i = 0; i < capacity; i++) {
    if (!used.has(i)) return i;
  }
  return null;
}

export function markLeafUsedInRecord(
  record: StoredKeysetRecord,
  leafIndex: number
): StoredKeysetRecord {
  const nextSet = new Set(record.usedLeaves);
  nextSet.add(leafIndex);
  const updated: StoredKeysetRecord = {
    ...record,
    usedLeaves: Array.from(nextSet).sort((a, b) => a - b),
  };
  saveStoredKeysetRecord(updated);
  return updated;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function exportEncryptedKeysetBundle(
  record: StoredKeysetRecord,
  passphrase: string
): Promise<EncryptedKeysetBundle> {
  const enc = new TextEncoder();
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);

  const iterations = 120_000;
  const baseKey = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  const aesKey = await globalThis.crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"]
  );

  const plaintext = enc.encode(JSON.stringify(record));
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    aesKey,
    plaintext
  );

  return {
    format: "QUANTUM_DEX_WOTS_KEYSET_ENCRYPTED_V1",
    kdf: "PBKDF2-SHA256",
    cipher: "AES-256-GCM",
    iterations,
    saltHex: bytesToHex(salt),
    ivHex: bytesToHex(iv),
    ciphertextHex: bytesToHex(new Uint8Array(encrypted)),
    merkleRoot: record.merkleRoot,
    pubSeed: record.pubSeed,
    treeHeight: record.treeHeight,
    createdAt: record.createdAt,
  };
}

export async function decryptKeysetBundle(
  bundle: EncryptedKeysetBundle,
  passphrase: string
): Promise<StoredKeysetRecord> {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const salt = hexToBytes(bundle.saltHex);
  const iv = hexToBytes(bundle.ivHex);
  const ciphertext = hexToBytes(bundle.ciphertextHex);

  const baseKey = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  const aesKey = await globalThis.crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: bundle.iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );

  const decrypted = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    aesKey,
    ciphertext as BufferSource
  );

  return JSON.parse(dec.decode(decrypted)) as StoredKeysetRecord;
}

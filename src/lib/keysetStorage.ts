import { type Hex, isHex } from "viem";
import {
  type WotsKeyset,
  WOTS_SPEC,
  deserializeWotsKeyset,
  generateWotsKeyset,
} from "./wots";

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
  leaves?: Hex[];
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

function parseOptionalLeaves(
  rawLeaves: unknown,
  treeHeight: number
): Hex[] | undefined {
  if (!Array.isArray(rawLeaves)) return undefined;
  const expected = 1 << treeHeight;
  if (rawLeaves.length !== expected) return undefined;
  if (!rawLeaves.every((item) => typeof item === "string" && isHex(item) && item.length === 66)) {
    return undefined;
  }
  return rawLeaves as Hex[];
}

export function normalizeImportedKeysetRecord(raw: unknown): StoredKeysetRecord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid keyset backup JSON object.");
  }
  const obj = raw as Partial<StoredKeysetRecord>;
  if (
    typeof obj.masterSeed !== "string" ||
    !isHex(obj.masterSeed) ||
    obj.masterSeed.length !== 66 ||
    typeof obj.pubSeed !== "string" ||
    !isHex(obj.pubSeed) ||
    obj.pubSeed.length !== 66 ||
    typeof obj.merkleRoot !== "string" ||
    !isHex(obj.merkleRoot) ||
    obj.merkleRoot.length !== 66
  ) {
    throw new Error("Invalid keyset backup: missing or malformed masterSeed, pubSeed, or merkleRoot.");
  }

  const treeHeight =
    typeof obj.treeHeight === "number" && Number.isInteger(obj.treeHeight)
      ? obj.treeHeight
      : WOTS_SPEC.defaultTreeHeight;

  if (treeHeight < WOTS_SPEC.minTreeHeight || treeHeight > WOTS_SPEC.maxTreeHeight) {
    throw new Error(
      `Unsupported keyset treeHeight ${treeHeight} (expected ${WOTS_SPEC.minTreeHeight}..${WOTS_SPEC.maxTreeHeight}).`
    );
  }

  const capacity = 1 << treeHeight;
  const leaves = parseOptionalLeaves(obj.leaves, treeHeight);
  const usedLeaves = Array.isArray(obj.usedLeaves)
    ? Array.from(
        new Set(
          obj.usedLeaves.filter(
            (n): n is number => Number.isInteger(n) && n >= 0 && n < capacity
          )
        )
      ).sort((a, b) => a - b)
    : [];

  // Validate cryptographic consistency & hydrate leaves for fast future signing
  const verified = deserializeWotsKeyset({
    version: 1,
    masterSeed: obj.masterSeed as Hex,
    pubSeed: obj.pubSeed as Hex,
    treeHeight,
    merkleRoot: obj.merkleRoot as Hex,
    leaves,
    usedLeaves,
  });

  return {
    version: 1,
    label:
      typeof obj.label === "string" && obj.label.trim().length > 0
        ? obj.label.trim()
        : `Elysium PQ Keyset (h=${treeHeight})`,
    createdAt: typeof obj.createdAt === "number" ? obj.createdAt : Date.now(),
    masterSeed: verified.masterSeed,
    pubSeed: verified.pubSeed,
    treeHeight: verified.treeHeight,
    merkleRoot: verified.merkleRoot,
    usedLeaves,
    leaves: [...verified.leaves],
  };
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
    const leaves = parseOptionalLeaves(parsed.leaves, parsed.treeHeight);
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
      ...(leaves ? { leaves } : {}),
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
    leaves: [...keyset.leaves],
  };
}

export function hydrateKeyset(record: StoredKeysetRecord): WotsKeyset {
  const cachedLeaves = parseOptionalLeaves(record.leaves, record.treeHeight);
  if (cachedLeaves) {
    return deserializeWotsKeyset({
      version: 1,
      masterSeed: record.masterSeed,
      pubSeed: record.pubSeed,
      treeHeight: record.treeHeight,
      merkleRoot: record.merkleRoot,
      leaves: cachedLeaves,
      usedLeaves: record.usedLeaves,
    });
  }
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

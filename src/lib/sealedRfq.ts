import {
  type Address,
  type Hex,
  encodePacked,
  hexToBytes,
  isAddress,
  isHex,
  keccak256,
  toBytes,
  toHex,
} from "viem";
import { WOTS_SPEC } from "./wots";

export const SEALED_RFQ_COMMITMENT_DOMAIN = "QUANTUM_SEALED_RFQ_V1";
export const SEALED_RFQ_IV_BYTES = 12;
export const SEALED_RFQ_SECRET_BYTES = 32;

export interface SealedQuoteTerms {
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

export interface SealedQuoteProof {
  leafIndex: number;
  signature: Hex[];
  merklePath: Hex[];
}

export interface SealedQuotePayload {
  version: 1;
  digest: Hex;
  pairId: Hex;
  routerAddress: Address;
  quote: SealedQuoteTerms;
  proof: SealedQuoteProof;
  pubSeed: Hex;
  expectedRoot: Hex;
}

export interface SealedQuoteEnvelope {
  commitment: Hex;
  salt: Hex;
  iv: string;
  ciphertext: string;
}

function getCrypto(): Crypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle || typeof c.getRandomValues !== "function") {
    throw new Error(
      "WebCrypto API (crypto.subtle + getRandomValues) is required for Sealed Private RFQ"
    );
  }
  return c;
}

function assertBytes32Hex(value: string, label: string): asserts value is Hex {
  if (!isHex(value) || value.length !== 66) {
    throw new Error(`${label} must be a 32-byte 0x-prefixed hex string`);
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const cleaned = b64.trim();
  if (!cleaned) {
    throw new Error("Base64 input is empty");
  }
  const binary = atob(cleaned);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(bytes.byteLength);
  const out = new Uint8Array(buffer);
  out.set(bytes);
  return out;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const sortedKeys = Object.keys(obj).sort();
    const out: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      if (obj[key] !== undefined) {
        out[key] = canonicalizeValue(obj[key]);
      }
    }
    return out;
  }
  return value;
}

export function canonicalizeSealedJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

/**
 * Generates 32 CSPRNG bytes encoded as base64url (256-bit post-quantum symmetric key).
 */
export function generateSealSecret(): string {
  const cryptoApi = getCrypto();
  const bytes = new Uint8Array(SEALED_RFQ_SECRET_BYTES);
  cryptoApi.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

function generateSaltHex(): Hex {
  const cryptoApi = getCrypto();
  const bytes = new Uint8Array(32);
  cryptoApi.getRandomValues(bytes);
  return toHex(bytes);
}

/**
 * Pure Keccak256 domain-separated commitment over `"QUANTUM_SEALED_RFQ_V1" || salt || keccak256(payloadJson)`.
 * Zero elliptic curves; ~128-bit post-quantum collision / preimage security.
 */
export function computeSealedCommitment(
  payloadJson: string,
  saltHex: `0x${string}`
): `0x${string}` {
  assertBytes32Hex(saltHex, "saltHex");
  const payloadHash = keccak256(toBytes(payloadJson));
  return keccak256(
    encodePacked(
      ["string", "bytes32", "bytes32"],
      [SEALED_RFQ_COMMITMENT_DOMAIN, saltHex, payloadHash]
    )
  );
}

async function deriveAes256GcmKey(
  secret: string,
  usages: KeyUsage[]
): Promise<CryptoKey> {
  const trimmed = secret.trim();
  if (!trimmed) {
    throw new Error("Seal secret key is required");
  }
  const cryptoApi = getCrypto();
  const keyHex = keccak256(toBytes(trimmed));
  const rawKeyBytes = toArrayBufferView(hexToBytes(keyHex));
  return cryptoApi.subtle.importKey(
    "raw",
    rawKeyBytes,
    { name: "AES-GCM", length: 256 },
    false,
    usages
  );
}

function validateSealedQuotePayload(raw: unknown): SealedQuotePayload {
  if (!raw || typeof raw !== "object") {
    throw new Error("Decrypted sealed payload is not an object");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) {
    throw new Error("Unsupported sealed quote payload version");
  }
  if (
    typeof obj.digest !== "string" ||
    !isHex(obj.digest) ||
    obj.digest.length !== 66 ||
    typeof obj.pairId !== "string" ||
    !isHex(obj.pairId) ||
    obj.pairId.length !== 66 ||
    typeof obj.pubSeed !== "string" ||
    !isHex(obj.pubSeed) ||
    obj.pubSeed.length !== 66 ||
    typeof obj.expectedRoot !== "string" ||
    !isHex(obj.expectedRoot) ||
    obj.expectedRoot.length !== 66 ||
    typeof obj.routerAddress !== "string" ||
    !isAddress(obj.routerAddress)
  ) {
    throw new Error("Decrypted sealed payload has invalid cryptographic header fields");
  }

  const q = obj.quote as Record<string, unknown> | undefined;
  const p = obj.proof as Record<string, unknown> | undefined;
  if (!q || typeof q !== "object" || !p || typeof p !== "object") {
    throw new Error("Decrypted sealed payload is missing quote or WOTS+ proof");
  }

  if (
    typeof q.maker !== "string" ||
    !isAddress(q.maker) ||
    typeof q.baseToken !== "string" ||
    !isAddress(q.baseToken) ||
    typeof q.quoteToken !== "string" ||
    !isAddress(q.quoteToken) ||
    typeof q.makerSellsBase !== "boolean" ||
    typeof q.keyEpoch !== "string" ||
    !/^\d+$/.test(q.keyEpoch) ||
    typeof q.baseAmount !== "string" ||
    !/^\d+$/.test(q.baseAmount) ||
    typeof q.quoteAmount !== "string" ||
    !/^\d+$/.test(q.quoteAmount) ||
    typeof q.expiry !== "string" ||
    !/^\d+$/.test(q.expiry) ||
    typeof q.salt !== "string" ||
    !/^\d+$/.test(q.salt)
  ) {
    throw new Error("Decrypted sealed payload has malformed quote terms");
  }

  const leafIndex = Number(p.leafIndex);
  const sig = p.signature;
  const path = p.merklePath;
  if (
    !Number.isInteger(leafIndex) ||
    leafIndex < 0 ||
    !Array.isArray(sig) ||
    sig.length !== WOTS_SPEC.chains ||
    !sig.every((s) => typeof s === "string" && isHex(s) && s.length === 66) ||
    !Array.isArray(path) ||
    path.length < WOTS_SPEC.minTreeHeight ||
    path.length > WOTS_SPEC.maxTreeHeight ||
    !path.every((h) => typeof h === "string" && isHex(h) && h.length === 66)
  ) {
    throw new Error("Decrypted sealed payload has malformed WOTS+ proof");
  }

  return {
    version: 1,
    digest: obj.digest as Hex,
    pairId: obj.pairId as Hex,
    routerAddress: obj.routerAddress as Address,
    quote: {
      maker: q.maker as Address,
      keyEpoch: q.keyEpoch,
      baseToken: q.baseToken as Address,
      quoteToken: q.quoteToken as Address,
      makerSellsBase: q.makerSellsBase,
      baseAmount: q.baseAmount,
      quoteAmount: q.quoteAmount,
      expiry: q.expiry,
      salt: q.salt,
    },
    proof: {
      leafIndex,
      signature: sig as Hex[],
      merklePath: path as Hex[],
    },
    pubSeed: obj.pubSeed as Hex,
    expectedRoot: obj.expectedRoot as Hex,
  };
}

/**
 * Encrypts a canonical WOTS+ quote payload locally with 256-bit AES-GCM
 * (key derived via Keccak256 of `secret`) and binds it to a Keccak256 commitment.
 */
export async function encryptSealedQuote(
  quotePayload: SealedQuotePayload,
  secret: string
): Promise<SealedQuoteEnvelope> {
  const validated = validateSealedQuotePayload(quotePayload);
  const cryptoApi = getCrypto();
  const salt = generateSaltHex();
  const plaintextJson = canonicalizeSealedJson(validated);
  const commitment = computeSealedCommitment(plaintextJson, salt);

  const ivBuffer = new ArrayBuffer(SEALED_RFQ_IV_BYTES);
  const ivBytes = new Uint8Array(ivBuffer);
  cryptoApi.getRandomValues(ivBytes);

  const aesKey = await deriveAes256GcmKey(secret, ["encrypt"]);
  const plaintextBytes = toArrayBufferView(new TextEncoder().encode(plaintextJson));

  const encryptedBuf = await cryptoApi.subtle.encrypt(
    { name: "AES-GCM", iv: ivBytes },
    aesKey,
    plaintextBytes
  );

  return {
    commitment,
    salt,
    iv: bytesToBase64(ivBytes),
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuf)),
  };
}

/**
 * Decrypts a sealed quote envelope locally in-browser and asserts that
 * `computeSealedCommitment(plaintext, envelope.salt) === envelope.commitment`
 * before returning the verified WOTS+ quote payload.
 * Throws on wrong key, tampered ciphertext, tampered IV, or commitment mismatch.
 */
export async function decryptSealedQuote(
  envelope: SealedQuoteEnvelope,
  secret: string
): Promise<SealedQuotePayload> {
  assertBytes32Hex(envelope.commitment, "envelope.commitment");
  assertBytes32Hex(envelope.salt, "envelope.salt");

  let ivBytes: Uint8Array<ArrayBuffer>;
  let ciphertextBytes: Uint8Array<ArrayBuffer>;
  try {
    ivBytes = base64ToBytes(envelope.iv);
    ciphertextBytes = base64ToBytes(envelope.ciphertext);
  } catch {
    throw new Error("Invalid base64 encoding in sealed quote envelope");
  }

  if (ivBytes.byteLength !== SEALED_RFQ_IV_BYTES) {
    throw new Error(
      `Invalid AES-GCM IV length: expected ${SEALED_RFQ_IV_BYTES} bytes, got ${ivBytes.byteLength}`
    );
  }
  if (ciphertextBytes.byteLength < 17) {
    throw new Error("Sealed ciphertext is truncated or invalid");
  }

  const cryptoApi = getCrypto();
  const aesKey = await deriveAes256GcmKey(secret, ["decrypt"]);

  let decryptedBuf: ArrayBuffer;
  try {
    decryptedBuf = await cryptoApi.subtle.decrypt(
      { name: "AES-GCM", iv: ivBytes },
      aesKey,
      ciphertextBytes
    );
  } catch {
    throw new Error(
      "Decryption failed: wrong secret key or tampered sealed ciphertext"
    );
  }

  const plaintext = new TextDecoder().decode(new Uint8Array(decryptedBuf));
  const recomputedCommitment = computeSealedCommitment(plaintext, envelope.salt);

  if (recomputedCommitment.toLowerCase() !== envelope.commitment.toLowerCase()) {
    throw new Error(
      `Sealed commitment mismatch: expected ${envelope.commitment}, computed ${recomputedCommitment}`
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    throw new Error("Decrypted sealed payload is not valid JSON");
  }

  return validateSealedQuotePayload(parsed);
}

export function buildPrivateDeskUrl(
  sealedId: string,
  secret: string,
  origin = "https://qntmdex.fun"
): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  return `${cleanOrigin}/app?tab=trade&sealed=${encodeURIComponent(
    sealedId
  )}#key=${encodeURIComponent(secret)}`;
}

export function parseSealSecretFromHash(hash: string): string | null {
  const trimmed = hash.replace(/^#/, "").trim();
  if (!trimmed) return null;
  const params = new URLSearchParams(trimmed);
  const key = params.get("key")?.trim();
  return key && key.length > 0 ? key : null;
}

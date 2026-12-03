import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { type Address, type Hex, isAddress, isHex } from "viem";
import { ELYSIUM_CHAIN_ID, getContractAddresses } from "@/lib/chain";
import { computePairId } from "@/lib/wots";
import { SEALED_RFQ_IV_BYTES } from "@/lib/sealedRfq";
import {
  type StoredSealedQuote,
  getSealedQuoteByCommitment,
  getSealedQuoteStorageMode,
  listActiveSealedQuotes,
  saveSealedQuote,
} from "@/lib/sealedQuoteStore";

export const dynamic = "force-dynamic";

const FORBIDDEN_PLAINTEXT_KEYS = new Set([
  "secret",
  "key",
  "sealSecret",
  "baseAmount",
  "quoteAmount",
  "price",
  "maker",
  "makerRoot",
  "expectedRoot",
  "pubSeed",
  "wotsSignature",
  "signature",
  "merklePath",
  "proof",
  "quote",
  "plaintext",
]);

const MAX_CIPHERTEXT_BYTES = 64 * 1024;
const MAX_EXPIRY_WINDOW_SEC = 365n * 24n * 60n * 60n;

function isBytes32Hex(value: unknown): value is Hex {
  return typeof value === "string" && isHex(value) && value.length === 66;
}

function parseBigIntField(value: unknown, field: string): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  throw new Error(`Invalid unsigned integer for ${field}`);
}

function decodeBase64Strict(value: unknown, field: string): Buffer {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${field} must be a non-empty base64 string`);
  }
  const trimmed = value.trim();
  if (!/^[A-Za-z0-9+/]+=*$/.test(trimmed)) {
    throw new Error(`${field} must be valid base64`);
  }
  return Buffer.from(trimmed, "base64");
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const pairId = searchParams.get("pairId") ?? undefined;

  if (pairId && !isBytes32Hex(pairId)) {
    return NextResponse.json(
      { error: "pairId must be a 32-byte hex string" },
      { status: 400 }
    );
  }

  const { deployed } = getContractAddresses();
  const activeSealed = await listActiveSealedQuotes({ pairId });

  return NextResponse.json({
    chainId: ELYSIUM_CHAIN_ID,
    deployed,
    storage: getSealedQuoteStorageMode(),
    count: activeSealed.length,
    sealedQuotes: activeSealed,
  });
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      { error: "Request body must be a JSON object" },
      { status: 400 }
    );
  }

  // Enforce strict server privacy invariant: reject any plaintext quote or secret field
  for (const key of Object.keys(body)) {
    if (FORBIDDEN_PLAINTEXT_KEYS.has(key)) {
      return NextResponse.json(
        {
          error: `Privacy invariant violation: server never accepts plaintext or secret field "${key}" for sealed quotes`,
        },
        { status: 400 }
      );
    }
  }

  const { pairId, baseToken, quoteToken, commitment, salt, iv, ciphertext } =
    body;

  if (
    typeof baseToken !== "string" ||
    !isAddress(baseToken) ||
    typeof quoteToken !== "string" ||
    !isAddress(quoteToken)
  ) {
    return NextResponse.json(
      { error: "baseToken and quoteToken must be valid EVM addresses" },
      { status: 400 }
    );
  }

  if (baseToken.toLowerCase() === quoteToken.toLowerCase()) {
    return NextResponse.json(
      { error: "baseToken and quoteToken must be distinct" },
      { status: 400 }
    );
  }

  const expectedPairId = computePairId(
    baseToken as Address,
    quoteToken as Address
  );
  if (!isBytes32Hex(pairId)) {
    return NextResponse.json(
      { error: "pairId must be a 32-byte hex string" },
      { status: 400 }
    );
  }
  if (pairId.toLowerCase() !== expectedPairId.toLowerCase()) {
    return NextResponse.json(
      { error: "pairId does not match keccak256(abi.encode(baseToken, quoteToken))" },
      { status: 400 }
    );
  }

  if (!isBytes32Hex(commitment) || !isBytes32Hex(salt)) {
    return NextResponse.json(
      { error: "commitment and salt must be 32-byte hex strings" },
      { status: 400 }
    );
  }

  let ivBytes: Buffer;
  let ciphertextBytes: Buffer;
  try {
    ivBytes = decodeBase64Strict(iv, "iv");
    ciphertextBytes = decodeBase64Strict(ciphertext, "ciphertext");
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid envelope encoding" },
      { status: 400 }
    );
  }

  if (ivBytes.length !== SEALED_RFQ_IV_BYTES) {
    return NextResponse.json(
      { error: `iv must decode to exactly ${SEALED_RFQ_IV_BYTES} bytes` },
      { status: 400 }
    );
  }

  if (ciphertextBytes.length < 32 || ciphertextBytes.length > MAX_CIPHERTEXT_BYTES) {
    return NextResponse.json(
      {
        error: `ciphertext size must be between 32 and ${MAX_CIPHERTEXT_BYTES} bytes`,
      },
      { status: 400 }
    );
  }

  let expiry: bigint;
  try {
    expiry = parseBigIntField(body.expiry, "expiry");
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid expiry" },
      { status: 400 }
    );
  }

  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  if (expiry <= nowSec) {
    return NextResponse.json(
      { error: "Sealed quote expiry must be in the future" },
      { status: 400 }
    );
  }
  if (expiry > nowSec + MAX_EXPIRY_WINDOW_SEC) {
    return NextResponse.json(
      { error: "Sealed quote expiry exceeds 365-day maximum window" },
      { status: 400 }
    );
  }

  const existing = await getSealedQuoteByCommitment(commitment);
  if (existing) {
    return NextResponse.json(
      { error: "A sealed quote with this commitment already exists" },
      { status: 409 }
    );
  }

  const id = `sq_${randomBytes(12).toString("hex")}`;
  const record: StoredSealedQuote = {
    id,
    pairId: expectedPairId.toLowerCase() as Hex,
    baseToken: baseToken as Address,
    quoteToken: quoteToken as Address,
    commitment: commitment.toLowerCase() as Hex,
    salt: salt.toLowerCase() as Hex,
    iv: (iv as string).trim(),
    ciphertext: (ciphertext as string).trim(),
    expiry: expiry.toString(),
    status: "sealed",
    fillTxHash: null,
    createdAt: Date.now(),
  };

  const saved = await saveSealedQuote(record);
  const { deployed } = getContractAddresses();

  return NextResponse.json(
    {
      ok: true,
      deployed,
      storage: getSealedQuoteStorageMode(),
      sealedQuote: saved,
    },
    { status: 201 }
  );
}

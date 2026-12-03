import { NextRequest, NextResponse } from "next/server";
import { type Address, type Hex, isAddress, isHex } from "viem";
import {
  ELYSIUM_CHAIN_ID,
  getContractAddresses,
  getElysiumClient,
} from "@/lib/chain";
import { QUANTUM_DEX_ROUTER_ABI, QUANTUM_QUOTE_VAULT_ABI } from "@/lib/abi";
import {
  WOTS_SPEC,
  computePairId,
  computeQuantumQuoteDigest,
  verifyWotsProof,
} from "@/lib/wots";
import {
  type StoredQuantumQuote,
  getQuoteByDigest,
  getQuoteStorageMode,
  listActiveQuotes,
  saveQuote,
} from "@/lib/quoteStore";

export const dynamic = "force-dynamic";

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

function isBytes32Hex(value: unknown): value is Hex {
  return typeof value === "string" && isHex(value) && value.length === 66;
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const pairId = searchParams.get("pairId") ?? undefined;
  const maker = searchParams.get("maker") ?? undefined;

  if (pairId && !isBytes32Hex(pairId)) {
    return NextResponse.json(
      { error: "pairId must be a 32-byte hex string" },
      { status: 400 }
    );
  }
  if (maker && !isAddress(maker)) {
    return NextResponse.json(
      { error: "maker must be a valid EVM address" },
      { status: 400 }
    );
  }

  const { routerAddress, deployed } = getContractAddresses();
  const candidates = await listActiveQuotes({ pairId, maker });

  let activeQuotes = candidates;

  // When router is deployed, exclude quotes already consumed on-chain
  if (routerAddress && candidates.length > 0) {
    const client = getElysiumClient();
    try {
      const checks = await Promise.all(
        candidates.map((item) =>
          client.readContract({
            address: routerAddress,
            abi: QUANTUM_DEX_ROUTER_ABI,
            functionName: "consumedQuotes",
            args: [item.digest],
          })
        )
      );
      activeQuotes = candidates.filter((_, idx) => !checks[idx]);
    } catch {
      // Keep unexpired quotes if RPC check temporarily fails; do not fabricate data
    }
  }

  return NextResponse.json({
    chainId: ELYSIUM_CHAIN_ID,
    deployed,
    storage: getQuoteStorageMode(),
    count: activeQuotes.length,
    quotes: activeQuotes,
  });
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const rawQuote = body.quote as Record<string, unknown> | undefined;
  const rawProof = body.proof as Record<string, unknown> | undefined;
  const pubSeed = body.pubSeed;
  const expectedRoot = body.expectedRoot;

  if (!rawQuote || typeof rawQuote !== "object") {
    return NextResponse.json({ error: "Missing quote object" }, { status: 400 });
  }
  if (!rawProof || typeof rawProof !== "object") {
    return NextResponse.json({ error: "Missing proof object" }, { status: 400 });
  }
  if (!isBytes32Hex(pubSeed) || !isBytes32Hex(expectedRoot)) {
    return NextResponse.json(
      { error: "pubSeed and expectedRoot must be 32-byte hex strings" },
      { status: 400 }
    );
  }

  const { vaultAddress, routerAddress: envRouterAddress, deployed } =
    getContractAddresses();

  let effectiveRouterAddress: Address;
  if (envRouterAddress) {
    effectiveRouterAddress = envRouterAddress;
  } else if (
    typeof body.routerAddress === "string" &&
    isAddress(body.routerAddress) &&
    body.routerAddress.toLowerCase() !==
      "0x0000000000000000000000000000000000000000"
  ) {
    effectiveRouterAddress = body.routerAddress;
  } else {
    return NextResponse.json(
      {
        error:
          "Router contract is not configured in NEXT_PUBLIC_QUANTUM_ROUTER_ADDRESS and no valid routerAddress was provided",
      },
      { status: 400 }
    );
  }

  if (
    typeof rawQuote.maker !== "string" ||
    !isAddress(rawQuote.maker) ||
    typeof rawQuote.baseToken !== "string" ||
    !isAddress(rawQuote.baseToken) ||
    typeof rawQuote.quoteToken !== "string" ||
    !isAddress(rawQuote.quoteToken)
  ) {
    return NextResponse.json(
      { error: "quote.maker, quote.baseToken, and quote.quoteToken must be valid addresses" },
      { status: 400 }
    );
  }

  if (rawQuote.baseToken.toLowerCase() === rawQuote.quoteToken.toLowerCase()) {
    return NextResponse.json(
      { error: "quote.baseToken and quote.quoteToken must be distinct" },
      { status: 400 }
    );
  }

  if (typeof rawQuote.makerSellsBase !== "boolean") {
    return NextResponse.json(
      { error: "quote.makerSellsBase must be a boolean" },
      { status: 400 }
    );
  }

  let keyEpoch: bigint;
  let baseAmount: bigint;
  let quoteAmount: bigint;
  let expiry: bigint;
  let salt: bigint;
  try {
    keyEpoch = parseBigIntField(rawQuote.keyEpoch, "quote.keyEpoch");
    baseAmount = parseBigIntField(rawQuote.baseAmount, "quote.baseAmount");
    quoteAmount = parseBigIntField(rawQuote.quoteAmount, "quote.quoteAmount");
    expiry = parseBigIntField(rawQuote.expiry, "quote.expiry");
    salt = parseBigIntField(rawQuote.salt, "quote.salt");
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid numeric field" },
      { status: 400 }
    );
  }

  if (baseAmount === 0n || quoteAmount === 0n) {
    return NextResponse.json(
      { error: "quote.baseAmount and quote.quoteAmount must be positive" },
      { status: 400 }
    );
  }

  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  if (expiry <= nowSec) {
    return NextResponse.json(
      { error: "Quote has already expired" },
      { status: 400 }
    );
  }

  const leafIndex = Number(rawProof.leafIndex);
  const signature = rawProof.signature;
  const merklePath = rawProof.merklePath;

  if (
    !Number.isInteger(leafIndex) ||
    leafIndex < 0 ||
    !Array.isArray(signature) ||
    signature.length !== WOTS_SPEC.chains ||
    !signature.every((s) => isBytes32Hex(s)) ||
    !Array.isArray(merklePath) ||
    merklePath.length < WOTS_SPEC.minTreeHeight ||
    merklePath.length > WOTS_SPEC.maxTreeHeight ||
    !merklePath.every((p) => isBytes32Hex(p))
  ) {
    return NextResponse.json(
      {
        error:
          "Invalid WOTS+ proof structure (requires 67 bytes32 signature chains and tree depth 4..8)",
      },
      { status: 400 }
    );
  }

  if (leafIndex >= 1 << merklePath.length) {
    return NextResponse.json(
      { error: "proof.leafIndex exceeds Merkle tree capacity" },
      { status: 400 }
    );
  }

  const quoteData = {
    maker: rawQuote.maker as Address,
    keyEpoch,
    baseToken: rawQuote.baseToken as Address,
    quoteToken: rawQuote.quoteToken as Address,
    makerSellsBase: rawQuote.makerSellsBase,
    baseAmount,
    quoteAmount,
    expiry,
    salt,
  };

  const digest = computeQuantumQuoteDigest(
    ELYSIUM_CHAIN_ID,
    effectiveRouterAddress,
    quoteData
  );
  const pairId = computePairId(quoteData.baseToken, quoteData.quoteToken);

  const verification = verifyWotsProof(digest, pubSeed, expectedRoot, {
    leafIndex,
    signature: signature as Hex[],
    merklePath: merklePath as Hex[],
  });

  if (!verification.valid) {
    return NextResponse.json(
      {
        error: "Invalid WOTS+ cryptographic proof",
        reconstructedRoot: verification.reconstructedRoot,
        expectedRoot,
      },
      { status: 400 }
    );
  }

  // On-chain validation against deployed Vault and Router contracts
  if (vaultAddress) {
    const client = getElysiumClient();
    try {
      const [keyset, leafUsed] = await Promise.all([
        client.readContract({
          address: vaultAddress,
          abi: QUANTUM_QUOTE_VAULT_ABI,
          functionName: "keysets",
          args: [quoteData.maker],
        }),
        client.readContract({
          address: vaultAddress,
          abi: QUANTUM_QUOTE_VAULT_ABI,
          functionName: "isLeafUsed",
          args: [quoteData.maker, quoteData.keyEpoch, leafIndex],
        }),
      ]);

      const [onChainRoot, onChainSeed, onChainHeight, , onChainEpoch, active] =
        keyset;

      if (!active) {
        return NextResponse.json(
          { error: "Maker has no active PQ keyset registered in QuantumQuoteVault" },
          { status: 400 }
        );
      }
      if (onChainEpoch !== quoteData.keyEpoch) {
        return NextResponse.json(
          {
            error: `Quote keyEpoch (${quoteData.keyEpoch}) does not match active on-chain epoch (${onChainEpoch})`,
          },
          { status: 400 }
        );
      }
      if (onChainRoot.toLowerCase() !== expectedRoot.toLowerCase()) {
        return NextResponse.json(
          { error: "expectedRoot does not match maker's on-chain Merkle root" },
          { status: 400 }
        );
      }
      if (onChainSeed.toLowerCase() !== pubSeed.toLowerCase()) {
        return NextResponse.json(
          { error: "pubSeed does not match maker's on-chain pubSeed" },
          { status: 400 }
        );
      }
      if (Number(onChainHeight) !== merklePath.length) {
        return NextResponse.json(
          {
            error: `Merkle path length (${merklePath.length}) does not match registered treeHeight (${onChainHeight})`,
          },
          { status: 400 }
        );
      }
      if (leafUsed) {
        return NextResponse.json(
          { error: `WOTS+ leafIndex ${leafIndex} is already burned on-chain` },
          { status: 400 }
        );
      }
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error
              ? `Failed on-chain vault verification: ${err.message}`
              : "Failed on-chain vault verification",
        },
        { status: 502 }
      );
    }
  }

  if (envRouterAddress) {
    const client = getElysiumClient();
    try {
      const consumed = await client.readContract({
        address: envRouterAddress,
        abi: QUANTUM_DEX_ROUTER_ABI,
        functionName: "consumedQuotes",
        args: [digest],
      });
      if (consumed) {
        return NextResponse.json(
          { error: "Quote digest is already consumed on-chain" },
          { status: 400 }
        );
      }
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error
              ? `Failed on-chain router verification: ${err.message}`
              : "Failed on-chain router verification",
        },
        { status: 502 }
      );
    }
  }

  const existing = await getQuoteByDigest(digest);
  if (existing) {
    return NextResponse.json(
      { error: "Quote digest already exists in quote book" },
      { status: 400 }
    );
  }

  const record: StoredQuantumQuote = {
    digest,
    pairId,
    quote: {
      maker: quoteData.maker,
      keyEpoch: quoteData.keyEpoch.toString(),
      baseToken: quoteData.baseToken,
      quoteToken: quoteData.quoteToken,
      makerSellsBase: quoteData.makerSellsBase,
      baseAmount: quoteData.baseAmount.toString(),
      quoteAmount: quoteData.quoteAmount.toString(),
      expiry: quoteData.expiry.toString(),
      salt: quoteData.salt.toString(),
    },
    proof: {
      leafIndex,
      signature: signature as Hex[],
      merklePath: merklePath as Hex[],
    },
    pubSeed,
    expectedRoot,
    createdAt: Date.now(),
  };

  const saved = await saveQuote(record);

  return NextResponse.json(
    {
      ok: true,
      deployed,
      storage: getQuoteStorageMode(),
      quote: saved,
      verification,
    },
    { status: 201 }
  );
}

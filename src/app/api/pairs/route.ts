import { NextResponse } from "next/server";
import { type Address, type PublicClient, hexToString } from "viem";
import {
  ELYSIUM_CHAIN_ID,
  ELYSIUM_TOKENS,
  TOKEN_BY_ADDRESS,
  getContractAddresses,
  getElysiumClient,
  readAeroKhypeWhypeReferencePrice,
} from "@/lib/chain";
import { ERC20_MINIMAL_ABI, QUANTUM_DEX_ROUTER_ABI } from "@/lib/abi";

export const dynamic = "force-dynamic";

interface CachedTokenMetadata {
  symbol: string | null;
  name?: string | null;
  decimals?: number | null;
}

const dynamicTokenCache = new Map<string, CachedTokenMetadata>();

const ERC20_BYTES32_SYMBOL_ABI = [
  {
    type: "function",
    name: "symbol",
    inputs: [],
    outputs: [
      {
        name: "",
        type: "bytes32",
        internalType: "bytes32",
      },
    ],
    stateMutability: "view",
  },
] as const;

const TOKEN_METADATA_TIMEOUT_MS = 3_000;
const MAX_SYMBOL_LENGTH = 24;

class RpcTimeoutError extends Error {
  constructor() {
    super("ERC-20 metadata RPC call timed out");
    this.name = "RpcTimeoutError";
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RpcTimeoutError()), timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  });
}

function sanitizeSymbol(raw: string): string | null {
  const cleaned = raw
    .replace(/\u0000/g, "")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim();
  if (!cleaned || cleaned.includes("\uFFFD")) {
    return null;
  }
  return cleaned.slice(0, MAX_SYMBOL_LENGTH);
}

async function fetchOnChainSymbol(
  client: PublicClient,
  address: Address
): Promise<{ symbol: string | null; timedOut: boolean }> {
  try {
    const rawSymbol = await withTimeout(
      client.readContract({
        address,
        abi: ERC20_MINIMAL_ABI,
        functionName: "symbol",
      }),
      TOKEN_METADATA_TIMEOUT_MS
    );
    return {
      symbol: typeof rawSymbol === "string" ? sanitizeSymbol(rawSymbol) : null,
      timedOut: false,
    };
  } catch (err) {
    if (err instanceof RpcTimeoutError) {
      return { symbol: null, timedOut: true };
    }
  }

  // Fallback for non-standard ERC-20 tokens whose symbol() returns bytes32
  try {
    const rawBytes32 = await withTimeout(
      client.readContract({
        address,
        abi: ERC20_BYTES32_SYMBOL_ABI,
        functionName: "symbol",
      }),
      TOKEN_METADATA_TIMEOUT_MS
    );
    const decoded = hexToString(rawBytes32, { size: 32 });
    return {
      symbol: sanitizeSymbol(decoded),
      timedOut: false,
    };
  } catch (err) {
    if (err instanceof RpcTimeoutError) {
      return { symbol: null, timedOut: true };
    }
    return { symbol: null, timedOut: false };
  }
}

async function fetchOnChainDecimals(
  client: PublicClient,
  address: Address
): Promise<{ decimals: number | null; timedOut: boolean }> {
  try {
    const rawDecimals = await withTimeout(
      client.readContract({
        address,
        abi: ERC20_MINIMAL_ABI,
        functionName: "decimals",
      }),
      TOKEN_METADATA_TIMEOUT_MS
    );
    const num = Number(rawDecimals);
    return {
      decimals: Number.isInteger(num) && num >= 0 && num <= 255 ? num : null,
      timedOut: false,
    };
  } catch (err) {
    if (err instanceof RpcTimeoutError) {
      return { decimals: null, timedOut: true };
    }
    return { decimals: null, timedOut: false };
  }
}

async function resolveUnknownTokens(
  client: PublicClient,
  addresses: Address[]
): Promise<void> {
  const missingByLower = new Map<string, Address>();
  for (const addr of addresses) {
    const lower = addr.toLowerCase();
    if (!TOKEN_BY_ADDRESS[lower] && !dynamicTokenCache.has(lower)) {
      missingByLower.set(lower, addr);
    }
  }

  if (missingByLower.size === 0) {
    return;
  }

  await Promise.allSettled(
    Array.from(missingByLower.entries()).map(async ([lower, address]) => {
      const [symbolResult, decimalsResult] = await Promise.allSettled([
        fetchOnChainSymbol(client, address),
        fetchOnChainDecimals(client, address),
      ]);

      const symbolData =
        symbolResult.status === "fulfilled"
          ? symbolResult.value
          : { symbol: null, timedOut: false };
      const decimalsData =
        decimalsResult.status === "fulfilled"
          ? decimalsResult.value
          : { decimals: null, timedOut: false };

      // Avoid caching transient RPC timeouts when nothing resolved
      if (
        symbolData.symbol === null &&
        decimalsData.decimals === null &&
        (symbolData.timedOut || decimalsData.timedOut)
      ) {
        return;
      }

      dynamicTokenCache.set(lower, {
        symbol: symbolData.symbol,
        decimals: decimalsData.decimals,
      });
    })
  );
}

function getResolvedTokenMetadata(address: string): {
  symbol: string | null;
  decimals: number | null;
} {
  const lower = address.toLowerCase();
  const curated = TOKEN_BY_ADDRESS[lower];
  if (curated) {
    return {
      symbol: curated.symbol,
      decimals: curated.decimals,
    };
  }

  const cached = dynamicTokenCache.get(lower);
  return {
    symbol: cached?.symbol ?? null,
    decimals: cached?.decimals ?? null,
  };
}

export async function GET() {
  const { routerAddress, deployed } = getContractAddresses();
  const client = getElysiumClient();

  const referencePricesPromise = readAeroKhypeWhypeReferencePrice();

  let onChainPairs: Array<{
    pairId: string;
    baseToken: string;
    quoteToken: string;
    baseSymbol: string | null;
    quoteSymbol: string | null;
    baseDecimals: number | null;
    quoteDecimals: number | null;
    creator: string;
    createdAt: number;
    totalFills: string;
    cumulativeBaseVolume: string;
    cumulativeQuoteVolume: string;
  }> = [];
  let rpcError: string | null = null;

  if (routerAddress) {
    try {
      const count = await client.readContract({
        address: routerAddress,
        abi: QUANTUM_DEX_ROUTER_ABI,
        functionName: "pairCount",
      });

      if (count > 0n) {
        const rawPairs = await client.readContract({
          address: routerAddress,
          abi: QUANTUM_DEX_ROUTER_ABI,
          functionName: "getPairs",
          args: [0n, count],
        });

        await resolveUnknownTokens(
          client,
          rawPairs.flatMap((p) => [p.baseToken, p.quoteToken])
        );

        onChainPairs = rawPairs.map((p) => {
          const baseMeta = getResolvedTokenMetadata(p.baseToken);
          const quoteMeta = getResolvedTokenMetadata(p.quoteToken);

          return {
            pairId: p.pairId,
            baseToken: p.baseToken,
            quoteToken: p.quoteToken,
            baseSymbol: baseMeta.symbol,
            quoteSymbol: quoteMeta.symbol,
            baseDecimals: baseMeta.decimals,
            quoteDecimals: quoteMeta.decimals,
            creator: p.creator,
            createdAt: Number(p.createdAt),
            totalFills: p.totalFills.toString(),
            cumulativeBaseVolume: p.cumulativeBaseVolume.toString(),
            cumulativeQuoteVolume: p.cumulativeQuoteVolume.toString(),
          };
        });
      }
    } catch (err) {
      rpcError = err instanceof Error ? err.message : "Failed to read pairs from router";
    }
  }

  const aeroReference = await referencePricesPromise;

  return NextResponse.json({
    chainId: ELYSIUM_CHAIN_ID,
    deployed,
    routerAddress: routerAddress ?? "",
    pairCount: onChainPairs.length,
    pairs: onChainPairs,
    tokens: Object.values(ELYSIUM_TOKENS),
    referencePrices: aeroReference ? [aeroReference] : [],
    ...(rpcError ? { rpcError } : {}),
  });
}

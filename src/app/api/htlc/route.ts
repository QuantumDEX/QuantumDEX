import { NextResponse } from "next/server";
import { type Address, type PublicClient, hexToString } from "viem";
import {
  ELYSIUM_CHAIN_ID,
  TOKEN_BY_ADDRESS,
  getContractAddresses,
  getElysiumClient,
} from "@/lib/chain";
import { ERC20_MINIMAL_ABI, QUANTUM_HTLC_ABI } from "@/lib/abi";

export const dynamic = "force-dynamic";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const TOKEN_METADATA_TIMEOUT_MS = 3_000;
const MAX_SYMBOL_LENGTH = 24;
const MAX_SWAPS_LIMIT = 100n;

interface CachedTokenMetadata {
  symbol: string | null;
  decimals: number | null;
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

export type HtlcSwapStateLabel = "Empty" | "Open" | "Claimed" | "Refunded";

const SWAP_STATE_MAP: Record<number, HtlcSwapStateLabel> = {
  0: "Empty",
  1: "Open",
  2: "Claimed",
  3: "Refunded",
};

function mapSwapState(stateVal: number | bigint): HtlcSwapStateLabel {
  const key = Number(stateVal);
  return SWAP_STATE_MAP[key] ?? "Empty";
}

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
    if (
      lower !== ZERO_ADDRESS &&
      !TOKEN_BY_ADDRESS[lower] &&
      !dynamicTokenCache.has(lower)
    ) {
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
  isNative: boolean;
  symbol: string | null;
  decimals: number | null;
} {
  const lower = address.toLowerCase();
  if (lower === ZERO_ADDRESS) {
    return {
      isNative: true,
      symbol: "HYPE",
      decimals: 18,
    };
  }

  const curated = TOKEN_BY_ADDRESS[lower];
  if (curated) {
    return {
      isNative: false,
      symbol: curated.symbol,
      decimals: curated.decimals,
    };
  }

  const cached = dynamicTokenCache.get(lower);
  return {
    isNative: false,
    symbol: cached?.symbol ?? null,
    decimals: cached?.decimals ?? null,
  };
}

export interface SerializedHtlcSwap {
  swapId: string;
  sender: string;
  recipient: string;
  token: string;
  isNative: boolean;
  tokenSymbol: string | null;
  tokenDecimals: number | null;
  amount: string;
  hashlock: string;
  timelock: string;
  createdAt: string;
  targetChainId: string;
  counterpartyAsset: string;
  state: HtlcSwapStateLabel;
  revealedPreimage: string;
}

export async function GET() {
  const { htlcAddress } = getContractAddresses();
  const client = getElysiumClient();

  let totalSwapCount = 0;
  let swaps: SerializedHtlcSwap[] = [];
  let rpcError: string | null = null;

  try {
    const countRes = await client.readContract({
      address: htlcAddress,
      abi: QUANTUM_HTLC_ABI,
      functionName: "swapCount",
    });

    totalSwapCount = Number(countRes);

    if (countRes > 0n) {
      const fetchLimit = countRes < MAX_SWAPS_LIMIT ? countRes : MAX_SWAPS_LIMIT;
      const rawSwaps = await client.readContract({
        address: htlcAddress,
        abi: QUANTUM_HTLC_ABI,
        functionName: "getSwaps",
        args: [0n, fetchLimit],
      });

      await resolveUnknownTokens(
        client,
        rawSwaps.map((s) => s.token)
      );

      swaps = rawSwaps.map((s) => {
        const meta = getResolvedTokenMetadata(s.token);
        return {
          swapId: s.swapId,
          sender: s.sender,
          recipient: s.recipient,
          token: s.token,
          isNative: meta.isNative,
          tokenSymbol: meta.symbol,
          tokenDecimals: meta.decimals,
          amount: s.amount.toString(),
          hashlock: s.hashlock,
          timelock: s.timelock.toString(),
          createdAt: s.createdAt.toString(),
          targetChainId: s.targetChainId.toString(),
          counterpartyAsset: s.counterpartyAsset,
          state: mapSwapState(s.state),
          revealedPreimage: s.revealedPreimage,
        };
      });
    }
  } catch (err) {
    rpcError =
      err instanceof Error
        ? err.message
        : "Failed to read swaps from QuantumHTLC";
  }

  return NextResponse.json({
    chainId: ELYSIUM_CHAIN_ID,
    deployed: true,
    htlcAddress,
    swapCount: totalSwapCount,
    swaps,
    ...(rpcError ? { rpcError } : {}),
  });
}

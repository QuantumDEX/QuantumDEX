import { NextResponse } from "next/server";
import { type Address, type PublicClient, hexToString } from "viem";
import {
  ELYSIUM_CHAIN_ID,
  TOKEN_BY_ADDRESS,
  getContractAddresses,
  getElysiumClient,
} from "@/lib/chain";
import { ERC20_MINIMAL_ABI, QUANTUM_LOCKER_ABI } from "@/lib/abi";

export const dynamic = "force-dynamic";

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

const TOKEN_METADATA_TIMEOUT_MS = 3_000;
const MAX_SYMBOL_LENGTH = 24;
const MAX_LOCKS_LIMIT = 100n;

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

function countUsedLeaves(bitmap: bigint): number {
  let v = bitmap;
  let count = 0;
  while (v > 0n) {
    v &= v - 1n;
    count++;
  }
  return count;
}

export interface SerializedLockPosition {
  lockId: string;
  token: string;
  tokenSymbol: string | null;
  tokenDecimals: number | null;
  depositor: string;
  merkleRoot: string;
  pubSeed: string;
  treeHeight: number;
  maxLeaves: number;
  initialAmount: string;
  remainingAmount: string;
  unlockTime: number;
  createdAt: number;
  usedLeafBitmap: string;
  usedLeafCount: number;
  label: string;
}

export async function GET() {
  const { lockerAddress, routerAddress: envRouterAddress } =
    getContractAddresses();
  const client = getElysiumClient();

  let onChainRouterAddress: string = envRouterAddress ?? "";
  let totalLockCount = 0;
  let locks: SerializedLockPosition[] = [];
  let rpcError: string | null = null;

  try {
    const [routerRes, countRes] = await Promise.all([
      client
        .readContract({
          address: lockerAddress,
          abi: QUANTUM_LOCKER_ABI,
          functionName: "router",
        })
        .catch(() => null),
      client.readContract({
        address: lockerAddress,
        abi: QUANTUM_LOCKER_ABI,
        functionName: "lockCount",
      }),
    ]);

    if (routerRes) {
      onChainRouterAddress = routerRes;
    }

    totalLockCount = Number(countRes);

    if (countRes > 0n) {
      const fetchLimit = countRes < MAX_LOCKS_LIMIT ? countRes : MAX_LOCKS_LIMIT;
      const rawLocks = await client.readContract({
        address: lockerAddress,
        abi: QUANTUM_LOCKER_ABI,
        functionName: "getLocks",
        args: [0n, fetchLimit],
      });

      await resolveUnknownTokens(
        client,
        rawLocks.map((l) => l.token)
      );

      locks = rawLocks.map((l) => {
        const meta = getResolvedTokenMetadata(l.token);
        const height = Number(l.treeHeight);
        return {
          lockId: l.lockId.toString(),
          token: l.token,
          tokenSymbol: meta.symbol,
          tokenDecimals: meta.decimals,
          depositor: l.depositor,
          merkleRoot: l.merkleRoot,
          pubSeed: l.pubSeed,
          treeHeight: height,
          maxLeaves: 1 << height,
          initialAmount: l.initialAmount.toString(),
          remainingAmount: l.remainingAmount.toString(),
          unlockTime: Number(l.unlockTime),
          createdAt: Number(l.createdAt),
          usedLeafBitmap: l.usedLeafBitmap.toString(),
          usedLeafCount: countUsedLeaves(l.usedLeafBitmap),
          label: l.label,
        };
      });
    }
  } catch (err) {
    rpcError =
      err instanceof Error
        ? err.message
        : "Failed to read locks from QuantumTokenLocker";
  }

  return NextResponse.json({
    chainId: ELYSIUM_CHAIN_ID,
    deployed: true,
    lockerAddress,
    routerAddress: onChainRouterAddress,
    lockCount: totalLockCount,
    locks,
    ...(rpcError ? { rpcError } : {}),
  });
}

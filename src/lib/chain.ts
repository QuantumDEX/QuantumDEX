import {
  type Address,
  type PublicClient,
  createPublicClient,
  defineChain,
  http,
  isAddress,
} from "viem";
import { AERO_SLIPSTREAM_POOL_ABI } from "./abi";

export const ELYSIUM_CHAIN_ID = 99901;
export const ELYSIUM_DEFAULT_RPC_URL = "https://rpc.elysium.kinetiq.xyz";
export const ELYSIUM_EXPLORER_URL = "https://elysium.kinetiq.xyz";

export const elysiumChain = defineChain({
  id: ELYSIUM_CHAIN_ID,
  name: "Elysium",
  nativeCurrency: {
    name: "HYPE",
    symbol: "HYPE",
    decimals: 18,
  },
  rpcUrls: {
    default: {
      http: [process.env.ELYSIUM_RPC_URL || ELYSIUM_DEFAULT_RPC_URL],
    },
  },
  blockExplorers: {
    default: {
      name: "Elysium Explorer",
      url: ELYSIUM_EXPLORER_URL,
    },
  },
});

export interface TokenInfo {
  symbol: string;
  name: string;
  address: Address;
  decimals: number;
}

export const ELYSIUM_TOKENS: Record<string, TokenInfo> = {
  WHYPE: {
    symbol: "WHYPE",
    name: "Wrapped HYPE",
    address: "0xbA876237B0F021A6c6D852d6c26E107997cC5E81",
    decimals: 18,
  },
  USDC: {
    symbol: "USDC",
    name: "USD Coin",
    address: "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65",
    decimals: 6,
  },
  kHYPE: {
    symbol: "kHYPE",
    name: "Kinetiq Staked HYPE",
    address: "0x248888D396A546A69A188f3Deb476964e581E9d0",
    decimals: 18,
  },
  MONTRA: {
    symbol: "MONTRA",
    name: "Montra",
    address: "0x063F7Cc5339f92a5FD7BaF3D22233044FdA1F327",
    decimals: 18,
  },
  QNTM: {
    symbol: "QNTM",
    name: "Quantum Dex",
    address: "0x0c2E2b03D94958B5ae7e5aa25e6AfF4DecE9Be54",
    decimals: 18,
  },
} as const;

export const TOKEN_BY_ADDRESS: Record<string, TokenInfo> = Object.values(
  ELYSIUM_TOKENS
).reduce<Record<string, TokenInfo>>((acc, token) => {
  acc[token.address.toLowerCase()] = token;
  return acc;
}, {});

export const AERO_KHYPE_WHYPE_POOL: Address =
  "0x180Aa783D1cFFc984CECb27B710686146A8905Db";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

function parseConfiguredAddress(raw: string | undefined): Address | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || !isAddress(trimmed)) return null;
  if (trimmed.toLowerCase() === ZERO_ADDRESS) return null;
  return trimmed;
}

export const DEFAULT_QUANTUM_LOCKER_ADDRESS: Address =
  "0x7957B1f782FF19E08dD09463F0e9fD2E7e67d500";

export const DEFAULT_QUANTUM_HTLC_ADDRESS: Address =
  "0xC5517de321E85b4199D30EBA3684c99140C0567c";

export interface DeployedContractConfig {
  vaultAddress: Address | null;
  routerAddress: Address | null;
  lockerAddress: Address;
  htlcAddress: Address;
  deployed: boolean;
}

export const DEFAULT_GITHUB_URL = "https://github.com/QuantumDEX/QuantumDEX";

export function getPublicGithubUrl(): string {
  return (
    process.env.NEXT_PUBLIC_QNTM_GITHUB_URL?.trim() || DEFAULT_GITHUB_URL
  ).replace(/\/+$/, "");
}

export function getContractAddresses(): DeployedContractConfig {
  const vaultAddress = parseConfiguredAddress(
    process.env.NEXT_PUBLIC_QUANTUM_VAULT_ADDRESS
  );
  const routerAddress = parseConfiguredAddress(
    process.env.NEXT_PUBLIC_QUANTUM_ROUTER_ADDRESS
  );
  const lockerAddress =
    parseConfiguredAddress(process.env.NEXT_PUBLIC_QUANTUM_LOCKER_ADDRESS) ??
    DEFAULT_QUANTUM_LOCKER_ADDRESS;
  const htlcAddress =
    parseConfiguredAddress(process.env.NEXT_PUBLIC_QUANTUM_HTLC_ADDRESS) ??
    DEFAULT_QUANTUM_HTLC_ADDRESS;
  return {
    vaultAddress,
    routerAddress,
    lockerAddress,
    htlcAddress,
    deployed: vaultAddress !== null && routerAddress !== null,
  };
}

let cachedClient: PublicClient | null = null;

export function getElysiumClient(): PublicClient {
  if (!cachedClient) {
    const rpcUrl = process.env.ELYSIUM_RPC_URL || ELYSIUM_DEFAULT_RPC_URL;
    cachedClient = createPublicClient({
      chain: elysiumChain,
      transport: http(rpcUrl, { timeout: 10_000 }),
    });
  }
  return cachedClient;
}

export interface AeroPoolReferencePrice {
  poolAddress: Address;
  pair: string;
  token0: Address;
  token1: Address;
  sqrtPriceX96: string;
  tick: number;
  liquidity: string;
  whypePerKhype: number;
  khypePerWhype: number;
}

/**
 * Reads live Aerodrome Slipstream slot0() (6-word output) from the verified kHYPE/WHYPE pool.
 */
export async function readAeroKhypeWhypeReferencePrice(): Promise<AeroPoolReferencePrice | null> {
  const client = getElysiumClient();
  try {
    const [slot0, token0, token1, liquidity] = await Promise.all([
      client.readContract({
        address: AERO_KHYPE_WHYPE_POOL,
        abi: AERO_SLIPSTREAM_POOL_ABI,
        functionName: "slot0",
      }),
      client.readContract({
        address: AERO_KHYPE_WHYPE_POOL,
        abi: AERO_SLIPSTREAM_POOL_ABI,
        functionName: "token0",
      }),
      client.readContract({
        address: AERO_KHYPE_WHYPE_POOL,
        abi: AERO_SLIPSTREAM_POOL_ABI,
        functionName: "token1",
      }),
      client.readContract({
        address: AERO_KHYPE_WHYPE_POOL,
        abi: AERO_SLIPSTREAM_POOL_ABI,
        functionName: "liquidity",
      }),
    ]);

    const sqrtPriceX96 = slot0[0];
    const tick = Number(slot0[1]);

    // Compute (sqrtPriceX96^2 / 2^192) with 18 decimals of fixed-point precision
    const Q192 = 1n << 192n;
    const SCALE = 10n ** 18n;
    const priceToken1PerToken0Scaled = (sqrtPriceX96 * sqrtPriceX96 * SCALE) / Q192;
    const priceToken1PerToken0 = Number(priceToken1PerToken0Scaled) / 1e18;

    const isToken0Khype =
      token0.toLowerCase() === ELYSIUM_TOKENS.kHYPE.address.toLowerCase();
    const whypePerKhype = isToken0Khype
      ? priceToken1PerToken0
      : priceToken1PerToken0 > 0
      ? 1 / priceToken1PerToken0
      : 0;
    const khypePerWhype = whypePerKhype > 0 ? 1 / whypePerKhype : 0;

    return {
      poolAddress: AERO_KHYPE_WHYPE_POOL,
      pair: "kHYPE/WHYPE",
      token0,
      token1,
      sqrtPriceX96: sqrtPriceX96.toString(),
      tick,
      liquidity: liquidity.toString(),
      whypePerKhype,
      khypePerWhype,
    };
  } catch {
    return null;
  }
}

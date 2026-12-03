import { type Address, defineChain, isAddress } from "viem";
import { createConfig, http, injected } from "wagmi";

export const ELYSIUM_CHAIN_ID = 99901;
export const ELYSIUM_RPC_URL = "https://rpc.elysium.kinetiq.xyz";
export const ELYSIUM_EXPLORER_URL = "https://elysium.kinetiq.xyz";

export const elysium = defineChain({
  id: ELYSIUM_CHAIN_ID,
  name: "Elysium",
  nativeCurrency: {
    name: "HYPE",
    symbol: "HYPE",
    decimals: 18,
  },
  rpcUrls: {
    default: {
      http: [ELYSIUM_RPC_URL],
    },
  },
  blockExplorers: {
    default: {
      name: "Blockscout",
      url: ELYSIUM_EXPLORER_URL,
    },
  },
});

export const wagmiConfig = createConfig({
  chains: [elysium],
  connectors: [injected()],
  transports: {
    [elysium.id]: http(ELYSIUM_RPC_URL),
  },
  ssr: true,
});

export interface ClientTokenPreset {
  symbol: string;
  name: string;
  address: Address;
  decimals: number;
}

export const CLIENT_TOKEN_PRESETS: readonly ClientTokenPreset[] = [
  {
    symbol: "WHYPE",
    name: "Wrapped HYPE",
    address: "0xbA876237B0F021A6c6D852d6c26E107997cC5E81",
    decimals: 18,
  },
  {
    symbol: "USDC",
    name: "USD Coin",
    address: "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65",
    decimals: 6,
  },
  {
    symbol: "kHYPE",
    name: "Kinetiq Staked HYPE",
    address: "0x248888D396A546A69A188f3Deb476964e581E9d0",
    decimals: 18,
  },
  {
    symbol: "MONTRA",
    name: "Montra",
    address: "0x063F7Cc5339f92a5FD7BaF3D22233044FdA1F327",
    decimals: 18,
  },
  {
    symbol: "QNTM",
    name: "Quantum Dex",
    address: "0x0c2E2b03D94958B5ae7e5aa25e6AfF4DecE9Be54",
    decimals: 18,
  },
] as const;

export const CLIENT_TOKEN_MAP: Record<string, ClientTokenPreset> =
  CLIENT_TOKEN_PRESETS.reduce<Record<string, ClientTokenPreset>>((acc, t) => {
    acc[t.address.toLowerCase()] = t;
    return acc;
  }, {});

const ZERO_ADDR = "0x0000000000000000000000000000000000000000";

export const DEFAULT_QUANTUM_LOCKER_ADDRESS: Address =
  "0x7957B1f782FF19E08dD09463F0e9fD2E7e67d500";

export const DEFAULT_QUANTUM_HTLC_ADDRESS: Address =
  "0xC5517de321E85b4199D30EBA3684c99140C0567c";

function cleanAddress(raw: string | undefined): Address | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || !isAddress(trimmed)) return null;
  if (trimmed.toLowerCase() === ZERO_ADDR) return null;
  return trimmed;
}

export function getPublicContractConfig() {
  const vaultAddress = cleanAddress(process.env.NEXT_PUBLIC_QUANTUM_VAULT_ADDRESS);
  const routerAddress = cleanAddress(process.env.NEXT_PUBLIC_QUANTUM_ROUTER_ADDRESS);
  const lockerAddress =
    cleanAddress(process.env.NEXT_PUBLIC_QUANTUM_LOCKER_ADDRESS) ??
    DEFAULT_QUANTUM_LOCKER_ADDRESS;
  const htlcAddress =
    cleanAddress(process.env.NEXT_PUBLIC_QUANTUM_HTLC_ADDRESS) ??
    DEFAULT_QUANTUM_HTLC_ADDRESS;
  const qntmTokenCa = cleanAddress(process.env.NEXT_PUBLIC_QNTM_TOKEN_CA);
  const socialXUrl =
    process.env.NEXT_PUBLIC_QNTM_X_URL?.trim() || "https://x.com/QntmDex";
  const githubUrl = (
    process.env.NEXT_PUBLIC_QNTM_GITHUB_URL?.trim() ||
    "https://github.com/QuantumDEX/QuantumDEX"
  ).replace(/\/+$/, "");

  return {
    vaultAddress,
    routerAddress,
    lockerAddress,
    htlcAddress,
    deployed: vaultAddress !== null && routerAddress !== null,
    qntmTokenCa,
    socialXUrl,
    githubUrl,
  };
}

export const ERC20_APPROVE_ABI = [
  {
    type: "function",
    name: "approve",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "allowance",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "balanceOf",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const;

export function truncateHex(value: string, head = 6, tail = 4): string {
  if (!value || value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}...${value.slice(-tail)}`;
}

export function explorerAddressUrl(address: string): string {
  return `${ELYSIUM_EXPLORER_URL}/address/${address}`;
}

export function explorerTxUrl(hash: string): string {
  return `${ELYSIUM_EXPLORER_URL}/tx/${hash}`;
}

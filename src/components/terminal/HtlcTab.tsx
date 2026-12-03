"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  type Address,
  type Hex,
  bytesToHex,
  formatUnits,
  hexToString,
  isAddress,
  isHex,
  keccak256,
  pad,
  parseEventLogs,
  parseUnits,
} from "viem";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  Check,
  Clock,
  Copy,
  ExternalLink,
  KeyRound,
  Lock,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Unlock,
} from "lucide-react";
import { ERC20_MINIMAL_ABI, QUANTUM_HTLC_ABI } from "@/lib/abi";
import {
  CLIENT_TOKEN_MAP,
  CLIENT_TOKEN_PRESETS,
  ELYSIUM_CHAIN_ID,
  ERC20_APPROVE_ABI,
  explorerAddressUrl,
  explorerTxUrl,
  getPublicContractConfig,
  truncateHex,
} from "@/lib/web3";

type HtlcSwapStateLabel = "Empty" | "Open" | "Claimed" | "Refunded";

interface LiveHtlcSwap {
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

interface HtlcApiResponse {
  chainId: number;
  deployed: boolean;
  htlcAddress: string;
  swapCount: number;
  swaps: LiveHtlcSwap[];
  rpcError?: string;
}

type AssetMode = "native" | "erc20";
type HashlockMode = "initiator" | "responder";
type TimelockPresetKey = "1h" | "6h" | "24h" | "48h" | "custom";
type StateFilter = "All" | "Open" | "Claimed" | "Refunded";

const ZERO_BYTES32: Hex =
  "0x0000000000000000000000000000000000000000000000000000000000000000";
const MIN_TIMELOCK_BUFFER_SEC = 60;

const HTLC_TOKEN_PRESET_ORDER = ["QNTM", "MONTRA", "WHYPE", "USDC", "kHYPE"] as const;

const HTLC_TOKEN_PRESETS = HTLC_TOKEN_PRESET_ORDER.map((sym) =>
  CLIENT_TOKEN_PRESETS.find((t) => t.symbol === sym)
).filter((t): t is (typeof CLIENT_TOKEN_PRESETS)[number] => Boolean(t));

const TARGET_CHAINS: ReadonlyArray<{ id: number; name: string; label: string }> = [
  { id: 8453, name: "Base", label: "Base · 8453" },
  { id: 42161, name: "Arbitrum", label: "Arbitrum · 42161" },
  { id: 1, name: "Ethereum", label: "Ethereum · 1" },
  { id: 999, name: "HyperEVM", label: "HyperEVM · 999" },
  { id: 99901, name: "Elysium", label: "Elysium · 99901" },
];

const TIMELOCK_PRESETS: ReadonlyArray<{
  key: Exclude<TimelockPresetKey, "custom">;
  label: string;
  seconds: number;
}> = [
  { key: "1h", label: "1h", seconds: 3600 },
  { key: "6h", label: "6h", seconds: 6 * 3600 },
  { key: "24h", label: "24h", seconds: 24 * 3600 },
  { key: "48h", label: "48h", seconds: 48 * 3600 },
];

const ERC20_BYTES32_SYMBOL_ABI = [
  {
    type: "function",
    name: "symbol",
    inputs: [],
    outputs: [{ name: "", type: "bytes32", internalType: "bytes32" }],
    stateMutability: "view",
  },
] as const;

function sanitizeTokenSymbol(raw: string): string | null {
  const cleaned = raw
    .replace(/\u0000/g, "")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim();
  if (!cleaned || cleaned.includes("\uFFFD")) return null;
  return cleaned.slice(0, 24);
}

function formatTokenAmount(raw: string | bigint, decimals: number, maxFrac = 6): string {
  try {
    const val = typeof raw === "bigint" ? raw : BigInt(raw);
    const str = formatUnits(val, decimals);
    const [whole, frac] = str.split(".");
    const wholeFormatted = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    if (!frac) return wholeFormatted;
    const trimmedFrac = frac.slice(0, maxFrac).replace(/0+$/, "");
    return trimmedFrac ? `${wholeFormatted}.${trimmedFrac}` : wholeFormatted;
  } catch {
    return "0";
  }
}

function formatUtcTimestamp(unixSec: number): string {
  if (!Number.isFinite(unixSec) || unixSec <= 0) return "—";
  return new Date(unixSec * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

function formatCountdown(targetSec: number, nowSec: number): string {
  const diff = targetSec - nowSec;
  if (diff <= 0) return "EXPIRED";
  const days = Math.floor(diff / 86400);
  const hours = Math.floor((diff % 86400) / 3600);
  const mins = Math.floor((diff % 3600) / 60);
  const secs = diff % 60;
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
  return `${mins}m ${secs}s`;
}

function toDatetimeLocalValue(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(
    d.getHours()
  )}:${pad2(d.getMinutes())}`;
}

function getTargetChainLabel(chainIdStr: string): string {
  const num = Number(chainIdStr);
  const match = TARGET_CHAINS.find((c) => c.id === num);
  if (match) return match.label;
  return `Chain · ${chainIdStr}`;
}

function parseCounterpartyAssetBytes32(raw: string): {
  valid: boolean;
  value: Hex;
  error: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: true, value: ZERO_BYTES32, error: null };
  }
  if (isAddress(trimmed)) {
    return {
      valid: true,
      value: pad(trimmed as Hex, { size: 32 }),
      error: null,
    };
  }
  if (isHex(trimmed) && trimmed.length === 66) {
    return {
      valid: true,
      value: trimmed as Hex,
      error: null,
    };
  }
  return {
    valid: false,
    value: ZERO_BYTES32,
    error: "Enter a 20-byte EVM address (0x...40 hex) or 32-byte hex (0x...64 hex), or leave empty.",
  };
}

function formatCounterpartyAsset(bytes32Hex: string): string | null {
  if (!bytes32Hex || bytes32Hex.toLowerCase() === ZERO_BYTES32) {
    return null;
  }
  // If left-padded 20-byte EVM address (first 12 bytes are zero)
  if (/^0x0{24}[0-9a-fA-F]{40}$/.test(bytes32Hex)) {
    return `0x${bytes32Hex.slice(26)}`;
  }
  return bytes32Hex;
}

function isValidBytes32Hex(raw: string): raw is Hex {
  return isHex(raw) && raw.length === 66;
}

export function HtlcTab() {
  const { address, isConnected } = useAccount();
  const walletChainId = useChainId();
  const publicClient = usePublicClient({ chainId: ELYSIUM_CHAIN_ID });
  const { writeContractAsync } = useWriteContract();
  const config = getPublicContractConfig();

  // Live clock for timelock countdowns (1s cadence)
  const [nowSec, setNowSec] = useState<number>(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1_000);
    return () => window.clearInterval(timer);
  }, []);

  // =========================================================================
  // SECTION A — LOCK CROSS-CHAIN ATOMIC SWAP STATE
  // =========================================================================
  const [assetMode, setAssetMode] = useState<AssetMode>("native");
  const [tokenInput, setTokenInput] = useState<string>(
    HTLC_TOKEN_PRESETS[0]?.address ?? CLIENT_TOKEN_PRESETS[4].address // Default ERC-20 chip: QNTM
  );

  const [nativeBalance, setNativeBalance] = useState<bigint | null>(null);
  const [nativeBalanceLoading, setNativeBalanceLoading] = useState(false);

  const [tokenMeta, setTokenMeta] = useState<{
    symbol: string | null;
    decimals: number;
    decimalsResolved: boolean;
    balance: bigint | null;
    allowance: bigint | null;
    loading: boolean;
    error: string | null;
  }>({
    symbol: "QNTM",
    decimals: 18,
    decimalsResolved: true,
    balance: null,
    allowance: null,
    loading: false,
    error: null,
  });
  const [assetReadNonce, setAssetReadNonce] = useState(0);

  const [amountInput, setAmountInput] = useState<string>("");
  const [recipientInput, setRecipientInput] = useState<string>("");
  const [targetChainId, setTargetChainId] = useState<number>(8453); // Base
  const [counterpartyAssetInput, setCounterpartyAssetInput] = useState<string>("");

  const [timelockPreset, setTimelockPreset] = useState<TimelockPresetKey>("24h");
  const [customTimelockDate, setCustomTimelockDate] = useState<string>(() =>
    toDatetimeLocalValue(Math.floor(Date.now() / 1000) + 24 * 3600)
  );

  const [hashlockMode, setHashlockMode] = useState<HashlockMode>("initiator");
  const [generatedPreimage, setGeneratedPreimage] = useState<Hex | null>(null);
  const [generatedHashlock, setGeneratedHashlock] = useState<Hex | null>(null);
  const [responderHashlockInput, setResponderHashlockInput] = useState<string>("");

  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [approving, setApproving] = useState(false);
  const [locking, setLocking] = useState(false);
  const [lockStatus, setLockStatus] = useState<{
    ok: boolean;
    msg: string;
    txHash?: string;
    swapId?: string;
    hashlock?: string;
  } | null>(null);

  // =========================================================================
  // SECTION B — LIVE ON-CHAIN HTLC SWAPS & RELAYER-AGNOSTIC CLAIM / REFUND
  // =========================================================================
  const [htlcData, setHtlcData] = useState<HtlcApiResponse | null>(null);
  const [loadingSwaps, setLoadingSwaps] = useState<boolean>(true);
  const [filterQuery, setFilterQuery] = useState<string>("");
  const [stateFilter, setStateFilter] = useState<StateFilter>("All");

  const [expandedSwapId, setExpandedSwapId] = useState<string | null>(null);
  const [claimPreimages, setClaimPreimages] = useState<Record<string, string>>({});
  const [actionSubmittingId, setActionSubmittingId] = useState<string | null>(null);
  const [actionStatusBySwap, setActionStatusBySwap] = useState<
    Record<string, { ok: boolean; msg: string; txHash?: string }>
  >({});

  const triggerCopy = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 1800);
    } catch {
      // Clipboard blocked
    }
  }, []);

  // Fetch live HTLC swaps from /api/htlc
  const loadSwaps = useCallback(async () => {
    setLoadingSwaps(true);
    try {
      const res = await fetch("/api/htlc", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as HtlcApiResponse;
      setHtlcData(json);
    } catch {
      // Non-fatal
    } finally {
      setLoadingSwaps(false);
    }
  }, []);

  useEffect(() => {
    loadSwaps();
  }, [loadSwaps]);

  // Read native HYPE balance when Native mode active
  useEffect(() => {
    let active = true;
    async function readNativeBal() {
      if (assetMode !== "native" || !address || !publicClient) {
        if (active) {
          setNativeBalance(null);
          setNativeBalanceLoading(false);
        }
        return;
      }
      setNativeBalanceLoading(true);
      try {
        const bal = await publicClient.getBalance({ address });
        if (active) {
          setNativeBalance(bal);
          setNativeBalanceLoading(false);
        }
      } catch {
        if (active) {
          setNativeBalance(null);
          setNativeBalanceLoading(false);
        }
      }
    }
    readNativeBal();
    return () => {
      active = false;
    };
  }, [assetMode, address, publicClient, assetReadNonce]);

  // Auto-read ERC-20 symbol(), decimals(), balanceOf(), allowance() on Token CA change
  const trimmedToken = tokenInput.trim();
  const tokenValid = isAddress(trimmedToken);

  useEffect(() => {
    let active = true;

    async function readTokenOnChain() {
      if (assetMode !== "erc20") return;

      if (!tokenValid) {
        setTokenMeta({
          symbol: null,
          decimals: 18,
          decimalsResolved: false,
          balance: null,
          allowance: null,
          loading: false,
          error:
            trimmedToken.length > 0
              ? "Enter a valid 42-char Elysium ERC-20 address."
              : null,
        });
        return;
      }

      const tokenAddr = trimmedToken as Address;
      const preset = CLIENT_TOKEN_MAP[tokenAddr.toLowerCase()] ?? null;

      setTokenMeta((prev) => ({
        ...prev,
        symbol: preset?.symbol ?? prev.symbol,
        decimals: preset?.decimals ?? prev.decimals,
        loading: true,
        error: null,
      }));

      if (!publicClient) {
        setTokenMeta((prev) => ({ ...prev, loading: false }));
        return;
      }

      try {
        let resolvedSymbol: string | null = preset?.symbol ?? null;
        let resolvedDecimals: number = preset?.decimals ?? 18;
        let decimalsResolved = Boolean(preset);

        if (!preset) {
          try {
            const sym = await publicClient.readContract({
              address: tokenAddr,
              abi: ERC20_MINIMAL_ABI,
              functionName: "symbol",
            });
            resolvedSymbol = sanitizeTokenSymbol(sym);
          } catch {
            try {
              const symBytes = await publicClient.readContract({
                address: tokenAddr,
                abi: ERC20_BYTES32_SYMBOL_ABI,
                functionName: "symbol",
              });
              resolvedSymbol = sanitizeTokenSymbol(hexToString(symBytes, { size: 32 }));
            } catch {
              resolvedSymbol = null;
            }
          }

          try {
            const dec = await publicClient.readContract({
              address: tokenAddr,
              abi: ERC20_MINIMAL_ABI,
              functionName: "decimals",
            });
            const decNum = Number(dec);
            if (Number.isInteger(decNum) && decNum >= 0 && decNum <= 255) {
              resolvedDecimals = decNum;
              decimalsResolved = true;
            }
          } catch {
            decimalsResolved = false;
          }
        }

        let balance: bigint | null = null;
        let allowance: bigint | null = null;

        if (address) {
          const [balRes, allowRes] = await Promise.allSettled([
            publicClient.readContract({
              address: tokenAddr,
              abi: ERC20_APPROVE_ABI,
              functionName: "balanceOf",
              args: [address],
            }),
            publicClient.readContract({
              address: tokenAddr,
              abi: ERC20_APPROVE_ABI,
              functionName: "allowance",
              args: [address, config.htlcAddress],
            }),
          ]);
          if (balRes.status === "fulfilled") balance = balRes.value;
          if (allowRes.status === "fulfilled") allowance = allowRes.value;
        }

        if (!active) return;
        setTokenMeta({
          symbol: resolvedSymbol,
          decimals: resolvedDecimals,
          decimalsResolved,
          balance,
          allowance,
          loading: false,
          error: null,
        });
      } catch (err) {
        if (!active) return;
        setTokenMeta({
          symbol: preset?.symbol ?? null,
          decimals: preset?.decimals ?? 18,
          decimalsResolved: Boolean(preset),
          balance: null,
          allowance: null,
          loading: false,
          error:
            err instanceof Error
              ? err.message
              : "Could not read ERC-20 metadata from Elysium RPC.",
        });
      }
    }

    readTokenOnChain();
    return () => {
      active = false;
    };
  }, [assetMode, trimmedToken, tokenValid, address, publicClient, config.htlcAddress, assetReadNonce]);

  // CSPRNG 32-byte preimage generator (browser-local, never leaves client at lock time)
  function handleGeneratePreimage() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const preimageHex = bytesToHex(bytes);
    const hashlockHex = keccak256(preimageHex);
    setGeneratedPreimage(preimageHex);
    setGeneratedHashlock(hashlockHex);
    setLockStatus(null);
  }

  // Computed form state
  const activeDecimals = assetMode === "native" ? 18 : tokenMeta.decimals;
  const activeSymbol =
    assetMode === "native"
      ? "HYPE"
      : tokenMeta.symbol ?? (tokenValid ? truncateHex(trimmedToken, 6, 4) : "TOKEN");
  const activeBalance = assetMode === "native" ? nativeBalance : tokenMeta.balance;

  const parsedAmount = useMemo<bigint | null>(() => {
    const raw = amountInput.trim();
    if (!raw) return null;
    try {
      const val = parseUnits(raw, activeDecimals);
      return val > 0n ? val : null;
    } catch {
      return null;
    }
  }, [amountInput, activeDecimals]);

  const trimmedRecipient = recipientInput.trim();
  const recipientValid = isAddress(trimmedRecipient);

  const parsedCounterpartyAsset = useMemo(
    () => parseCounterpartyAssetBytes32(counterpartyAssetInput),
    [counterpartyAssetInput]
  );

  const computedTimelock = useMemo<number>(() => {
    if (timelockPreset === "custom") {
      const ms = Date.parse(customTimelockDate);
      if (Number.isFinite(ms) && ms > 0) {
        return Math.floor(ms / 1000);
      }
      return nowSec + 24 * 3600;
    }
    const found = TIMELOCK_PRESETS.find((p) => p.key === timelockPreset);
    return nowSec + (found?.seconds ?? 24 * 3600);
  }, [timelockPreset, customTimelockDate, nowSec]);

  const timelockValid = computedTimelock > nowSec + MIN_TIMELOCK_BUFFER_SEC;

  const activeHashlock = useMemo<Hex | null>(() => {
    if (hashlockMode === "initiator") {
      return generatedHashlock;
    }
    const trimmed = responderHashlockInput.trim();
    if (isValidBytes32Hex(trimmed) && trimmed.toLowerCase() !== ZERO_BYTES32) {
      return trimmed;
    }
    return null;
  }, [hashlockMode, generatedHashlock, responderHashlockInput]);

  const wrongNetwork = isConnected && walletChainId !== ELYSIUM_CHAIN_ID;
  const needsApproval = Boolean(
    assetMode === "erc20" &&
      parsedAmount !== null &&
      parsedAmount > 0n &&
      (tokenMeta.allowance === null || tokenMeta.allowance < parsedAmount)
  );
  const insufficientBalance = Boolean(
    parsedAmount !== null && activeBalance !== null && parsedAmount > activeBalance
  );

  // Step 1 (ERC-20 only): Approve QuantumHTLC
  async function handleApproveToken() {
    setLockStatus(null);
    if (!isConnected || !address) {
      setLockStatus({ ok: false, msg: "Connect your Elysium (99901) wallet first." });
      return;
    }
    if (wrongNetwork) {
      setLockStatus({ ok: false, msg: "Switch your wallet to Elysium (Chain ID 99901)." });
      return;
    }
    if (assetMode !== "erc20" || !tokenValid || !parsedAmount) {
      setLockStatus({ ok: false, msg: "Enter a valid ERC-20 address and amount." });
      return;
    }

    setApproving(true);
    try {
      const txHash = await writeContractAsync({
        chainId: ELYSIUM_CHAIN_ID,
        address: trimmedToken as Address,
        abi: ERC20_APPROVE_ABI,
        functionName: "approve",
        args: [config.htlcAddress, parsedAmount],
      });
      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash: txHash });
      }
      setAssetReadNonce((n) => n + 1);
      setLockStatus({
        ok: true,
        msg: `Approved ${amountInput} ${activeSymbol} for QuantumHTLC. Proceed to Step 2.`,
        txHash,
      });
    } catch (err) {
      setLockStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "ERC-20 approval failed or rejected.",
      });
    } finally {
      setApproving(false);
    }
  }

  // Lock Native HYPE or Lock ERC-20
  async function handleLockSwap(e: React.FormEvent) {
    e.preventDefault();
    setLockStatus(null);

    if (!isConnected || !address) {
      setLockStatus({ ok: false, msg: "Connect your Elysium (99901) wallet first." });
      return;
    }
    if (wrongNetwork) {
      setLockStatus({ ok: false, msg: "Switch your wallet to Elysium (Chain ID 99901)." });
      return;
    }
    if (assetMode === "erc20" && !tokenValid) {
      setLockStatus({ ok: false, msg: "Enter a valid Elysium ERC-20 contract address." });
      return;
    }
    if (!parsedAmount) {
      setLockStatus({ ok: false, msg: "Enter a valid swap amount greater than zero." });
      return;
    }
    if (insufficientBalance) {
      setLockStatus({ ok: false, msg: "Swap amount exceeds your connected wallet balance." });
      return;
    }
    if (!recipientValid) {
      setLockStatus({ ok: false, msg: "Enter a valid Elysium recipient EVM address." });
      return;
    }
    if (!parsedCounterpartyAsset.valid) {
      setLockStatus({
        ok: false,
        msg: parsedCounterpartyAsset.error ?? "Invalid counterparty asset format.",
      });
      return;
    }
    if (!timelockValid) {
      setLockStatus({
        ok: false,
        msg: `Timelock must be more than ${MIN_TIMELOCK_BUFFER_SEC} seconds in the future.`,
      });
      return;
    }
    if (!activeHashlock) {
      setLockStatus({
        ok: false,
        msg:
          hashlockMode === "initiator"
            ? "Generate a local 32-byte CSPRNG preimage first to derive your Keccak256 hashlock."
            : "Paste a valid non-zero 32-byte counterparty hashlock (0x...64 hex chars).",
      });
      return;
    }
    if (needsApproval) {
      setLockStatus({
        ok: false,
        msg: "Complete Step 1 (Approve ERC-20) before calling lockERC20.",
      });
      return;
    }

    setLocking(true);
    try {
      const txHash =
        assetMode === "native"
          ? await writeContractAsync({
              chainId: ELYSIUM_CHAIN_ID,
              address: config.htlcAddress,
              abi: QUANTUM_HTLC_ABI,
              functionName: "lockNative",
              args: [
                trimmedRecipient as Address,
                activeHashlock,
                BigInt(computedTimelock),
                BigInt(targetChainId),
                parsedCounterpartyAsset.value,
              ],
              value: parsedAmount,
            })
          : await writeContractAsync({
              chainId: ELYSIUM_CHAIN_ID,
              address: config.htlcAddress,
              abi: QUANTUM_HTLC_ABI,
              functionName: "lockERC20",
              args: [
                trimmedToken as Address,
                parsedAmount,
                trimmedRecipient as Address,
                activeHashlock,
                BigInt(computedTimelock),
                BigInt(targetChainId),
                parsedCounterpartyAsset.value,
              ],
            });

      let confirmedSwapId: string | undefined;
      if (publicClient) {
        const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
        try {
          const parsedLogs = parseEventLogs({
            abi: QUANTUM_HTLC_ABI,
            logs: receipt.logs,
            eventName: "HTLCLocked",
          });
          if (parsedLogs.length > 0) {
            confirmedSwapId = parsedLogs[0].args.swapId;
          }
        } catch {
          // Confirmed even if log parse skipped
        }
      }

      setLockStatus({
        ok: true,
        msg: `Locked ${amountInput} ${activeSymbol} in QuantumHTLC for ${getTargetChainLabel(
          String(targetChainId)
        )} atomic swap.`,
        txHash,
        swapId: confirmedSwapId,
        hashlock: activeHashlock,
      });

      setAmountInput("");
      setAssetReadNonce((n) => n + 1);
      await loadSwaps();
    } catch (err) {
      setLockStatus({
        ok: false,
        msg:
          err instanceof Error
            ? err.message
            : "HTLC lock transaction failed or rejected.",
      });
    } finally {
      setLocking(false);
    }
  }

  // =========================================================================
  // SECTION B — CLAIM & REFUND HANDLERS + FILTERING
  // =========================================================================
  const filteredSwaps = useMemo(() => {
    const swaps = htlcData?.swaps ?? [];
    const q = filterQuery.trim().toLowerCase();

    return [...swaps]
      .reverse() // newest first
      .filter((s) => {
        if (stateFilter !== "All" && s.state !== stateFilter) {
          return false;
        }
        if (!q) return true;
        return (
          s.swapId.toLowerCase().includes(q) ||
          s.hashlock.toLowerCase().includes(q) ||
          s.token.toLowerCase().includes(q) ||
          (s.tokenSymbol?.toLowerCase().includes(q) ?? false) ||
          s.sender.toLowerCase().includes(q) ||
          s.recipient.toLowerCase().includes(q) ||
          getTargetChainLabel(s.targetChainId).toLowerCase().includes(q)
        );
      });
  }, [htlcData, filterQuery, stateFilter]);

  async function handleClaimSwap(swap: LiveHtlcSwap) {
    setActionStatusBySwap((prev) => {
      const next = { ...prev };
      delete next[swap.swapId];
      return next;
    });

    if (!isConnected) {
      setActionStatusBySwap((prev) => ({
        ...prev,
        [swap.swapId]: {
          ok: false,
          msg: "Connect any Elysium (99901) wallet to relay claim(). Funds transfer strictly to the immutable recipient.",
        },
      }));
      return;
    }
    if (wrongNetwork) {
      setActionStatusBySwap((prev) => ({
        ...prev,
        [swap.swapId]: {
          ok: false,
          msg: "Switch wallet to Elysium (Chain ID 99901).",
        },
      }));
      return;
    }

    const preimageRaw = (claimPreimages[swap.swapId] ?? "").trim();
    if (!isValidBytes32Hex(preimageRaw)) {
      setActionStatusBySwap((prev) => ({
        ...prev,
        [swap.swapId]: {
          ok: false,
          msg: "Enter a valid 32-byte hex preimage (0x followed by 64 hex characters).",
        },
      }));
      return;
    }

    const computed = keccak256(preimageRaw);
    if (computed.toLowerCase() !== swap.hashlock.toLowerCase()) {
      setActionStatusBySwap((prev) => ({
        ...prev,
        [swap.swapId]: {
          ok: false,
          msg: `Preimage mismatch: keccak256(preimage) = ${truncateHex(
            computed,
            10,
            8
          )}, expected ${truncateHex(swap.hashlock, 10, 8)}.`,
        },
      }));
      return;
    }

    if (nowSec >= Number(swap.timelock)) {
      setActionStatusBySwap((prev) => ({
        ...prev,
        [swap.swapId]: {
          ok: false,
          msg: "Swap timelock has already expired. Claim is no longer possible; use Refund.",
        },
      }));
      return;
    }

    setActionSubmittingId(swap.swapId);
    try {
      const txHash = await writeContractAsync({
        chainId: ELYSIUM_CHAIN_ID,
        address: config.htlcAddress,
        abi: QUANTUM_HTLC_ABI,
        functionName: "claim",
        args: [swap.swapId as Hex, preimageRaw],
      });
      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash: txHash });
      }
      setActionStatusBySwap((prev) => ({
        ...prev,
        [swap.swapId]: {
          ok: true,
          msg: `Claimed swap ${truncateHex(swap.swapId, 10, 8)}! Funds released to ${truncateHex(
            swap.recipient,
            8,
            6
          )} and preimage published on-chain.`,
          txHash,
        },
      }));
      await loadSwaps();
    } catch (err) {
      setActionStatusBySwap((prev) => ({
        ...prev,
        [swap.swapId]: {
          ok: false,
          msg: err instanceof Error ? err.message : "claim() transaction failed or rejected.",
        },
      }));
    } finally {
      setActionSubmittingId(null);
    }
  }

  async function handleRefundSwap(swap: LiveHtlcSwap) {
    setActionStatusBySwap((prev) => {
      const next = { ...prev };
      delete next[swap.swapId];
      return next;
    });

    if (!isConnected) {
      setActionStatusBySwap((prev) => ({
        ...prev,
        [swap.swapId]: {
          ok: false,
          msg: "Connect any Elysium (99901) wallet to relay refund(). Funds return strictly to the immutable sender.",
        },
      }));
      return;
    }
    if (wrongNetwork) {
      setActionStatusBySwap((prev) => ({
        ...prev,
        [swap.swapId]: {
          ok: false,
          msg: "Switch wallet to Elysium (Chain ID 99901).",
        },
      }));
      return;
    }
    if (nowSec < Number(swap.timelock)) {
      setActionStatusBySwap((prev) => ({
        ...prev,
        [swap.swapId]: {
          ok: false,
          msg: `Timelock has not expired yet (${formatCountdown(
            Number(swap.timelock),
            nowSec
          )} remaining).`,
        },
      }));
      return;
    }

    setActionSubmittingId(swap.swapId);
    try {
      const txHash = await writeContractAsync({
        chainId: ELYSIUM_CHAIN_ID,
        address: config.htlcAddress,
        abi: QUANTUM_HTLC_ABI,
        functionName: "refund",
        args: [swap.swapId as Hex],
      });
      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash: txHash });
      }
      setActionStatusBySwap((prev) => ({
        ...prev,
        [swap.swapId]: {
          ok: true,
          msg: `Refunded expired swap ${truncateHex(
            swap.swapId,
            10,
            8
          )} back to immutable sender ${truncateHex(swap.sender, 8, 6)}.`,
          txHash,
        },
      }));
      await loadSwaps();
    } catch (err) {
      setActionStatusBySwap((prev) => ({
        ...prev,
        [swap.swapId]: {
          ok: false,
          msg: err instanceof Error ? err.message : "refund() transaction failed or rejected.",
        },
      }));
    } finally {
      setActionSubmittingId(null);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      {/* =================================================================== */}
      {/* SECTION A — LOCK CROSS-CHAIN ATOMIC SWAP (ZERO ECDSA BRIDGES)       */}
      {/* =================================================================== */}
      <form className="terminal-panel" onSubmit={handleLockSwap}>
        <div className="panel-heading">
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <ArrowLeftRight size={15} style={{ color: "var(--emerald)" }} />
            <h2 className="panel-title">
              Section A — Lock Cross-Chain Atomic Swap (Zero ECDSA Bridges)
            </h2>
          </div>
          <a
            href={explorerAddressUrl(config.htlcAddress)}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "5px",
              fontFamily: "var(--font-mono), monospace",
              fontSize: "11px",
              color: "var(--cyan)",
            }}
          >
            <span>QuantumHTLC: {truncateHex(config.htlcAddress, 8, 6)}</span>
            <ExternalLink size={11} />
          </a>
        </div>

        <div className="terminal-grid-2">
          {/* LEFT COLUMN: ASSET PICKER + AMOUNT + RECIPIENT + TARGET CHAIN + TIMELOCK */}
          <div>
            {/* 1. ASSET PICKER: NATIVE HYPE OR ERC-20 */}
            <div className="field-group">
              <div className="field-label">
                <span>1. Asset to Lock on Elysium ({ELYSIUM_CHAIN_ID})</span>
                <span className="field-hint">
                  {assetMode === "native"
                    ? "Native HYPE · 18d (lockNative)"
                    : tokenMeta.loading
                    ? "Reading ERC-20..."
                    : `${activeSymbol} · ${activeDecimals}d (lockERC20)`}
                </span>
              </div>

              <div className="preset-row">
                <button
                  type="button"
                  className="preset-chip"
                  data-active={assetMode === "native"}
                  onClick={() => {
                    setAssetMode("native");
                    setLockStatus(null);
                  }}
                >
                  Native HYPE
                </button>
                <button
                  type="button"
                  className="preset-chip"
                  data-active={assetMode === "erc20"}
                  onClick={() => {
                    setAssetMode("erc20");
                    setLockStatus(null);
                  }}
                >
                  ERC-20 Token
                </button>
              </div>

              {assetMode === "erc20" && (
                <>
                  <div className="preset-row">
                    {HTLC_TOKEN_PRESETS.map((t) => (
                      <button
                        key={`htlc-preset-${t.symbol}`}
                        type="button"
                        className="preset-chip"
                        data-active={trimmedToken.toLowerCase() === t.address.toLowerCase()}
                        onClick={() => {
                          setTokenInput(t.address);
                          setLockStatus(null);
                        }}
                      >
                        {t.symbol}
                      </button>
                    ))}
                  </div>

                  <input
                    id="htlc-token-ca"
                    className="field-input"
                    value={tokenInput}
                    onChange={(e) => {
                      setTokenInput(e.target.value);
                      setLockStatus(null);
                    }}
                    placeholder="0x... Paste any Elysium ERC-20 contract address"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </>
              )}

              {(assetMode === "native" || tokenValid) && (
                <div className="locker-token-telemetry">
                  <span>
                    ASSET:{" "}
                    <strong style={{ color: "var(--cyan)" }}>
                      {assetMode === "native" ? "Native HYPE" : activeSymbol}
                    </strong>{" "}
                    ({activeDecimals} dec)
                  </span>
                  <span>
                    BALANCE:{" "}
                    <strong>
                      {isConnected
                        ? activeBalance !== null
                          ? formatTokenAmount(activeBalance, activeDecimals)
                          : (assetMode === "native" ? nativeBalanceLoading : tokenMeta.loading)
                          ? "..."
                          : "0"
                        : "Connect wallet"}
                    </strong>
                  </span>
                  {assetMode === "erc20" && (
                    <span>
                      ALLOWANCE:{" "}
                      <strong>
                        {isConnected
                          ? tokenMeta.allowance !== null
                            ? formatTokenAmount(tokenMeta.allowance, activeDecimals)
                            : tokenMeta.loading
                            ? "..."
                            : "0"
                          : "—"}
                      </strong>
                    </span>
                  )}
                  {assetMode === "erc20" && tokenValid && (
                    <a
                      href={explorerAddressUrl(trimmedToken)}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "4px",
                        color: "var(--emerald)",
                      }}
                    >
                      <span>Explorer</span>
                      <ExternalLink size={10} />
                    </a>
                  )}
                </div>
              )}

              {assetMode === "erc20" && tokenMeta.error && (
                <div className="status-box status-box--err">{tokenMeta.error}</div>
              )}
            </div>

            {/* 2. AMOUNT + RECIPIENT */}
            <div className="field-row-2">
              <div className="field-group">
                <label className="field-label" htmlFor="htlc-amount">
                  <span>2. Swap Amount</span>
                  {activeBalance !== null && activeBalance > 0n && (
                    <button
                      type="button"
                      className="locker-max-btn"
                      onClick={() =>
                        setAmountInput(formatUnits(activeBalance, activeDecimals))
                      }
                    >
                      MAX
                    </button>
                  )}
                </label>
                <input
                  id="htlc-amount"
                  className="field-input"
                  value={amountInput}
                  onChange={(e) => {
                    setAmountInput(e.target.value);
                    setLockStatus(null);
                  }}
                  placeholder={`0.0 ${activeSymbol}`}
                  inputMode="decimal"
                />
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="htlc-recipient">
                  <span>3. Recipient Address (Elysium)</span>
                  <span
                    className="field-hint"
                    style={{
                      color:
                        trimmedRecipient.length === 0
                          ? undefined
                          : recipientValid
                          ? "var(--emerald)"
                          : "var(--danger)",
                    }}
                  >
                    {trimmedRecipient.length === 0
                      ? "Immutable claim target"
                      : recipientValid
                      ? "Valid EVM address"
                      : "Invalid address"}
                  </span>
                </label>
                <input
                  id="htlc-recipient"
                  className="field-input"
                  value={recipientInput}
                  onChange={(e) => {
                    setRecipientInput(e.target.value);
                    setLockStatus(null);
                  }}
                  placeholder="0x... Counterparty address on Elysium"
                  spellCheck={false}
                  autoComplete="off"
                />
              </div>
            </div>

            {/* 4. TARGET CHAIN + COUNTERPARTY ASSET */}
            <div className="field-group">
              <div className="field-label">
                <span>4. Target Counterparty Chain</span>
                <span className="field-hint">{getTargetChainLabel(String(targetChainId))}</span>
              </div>
              <div className="preset-row">
                {TARGET_CHAINS.map((c) => (
                  <button
                    key={`target-chain-${c.id}`}
                    type="button"
                    className="preset-chip"
                    data-active={targetChainId === c.id}
                    onClick={() => setTargetChainId(c.id)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="htlc-counterparty-asset">
                <span>5. Counterparty Asset CA (Optional → bytes32)</span>
                <span
                  className="field-hint"
                  style={{
                    color: parsedCounterpartyAsset.valid ? undefined : "var(--danger)",
                  }}
                >
                  {counterpartyAssetInput.trim() === ""
                    ? "Zero bytes32 (unspecified)"
                    : parsedCounterpartyAsset.valid
                    ? `Padded: ${truncateHex(parsedCounterpartyAsset.value, 10, 6)}`
                    : "Invalid hex/address"}
                </span>
              </label>
              <input
                id="htlc-counterparty-asset"
                className="field-input"
                value={counterpartyAssetInput}
                onChange={(e) => setCounterpartyAssetInput(e.target.value)}
                placeholder="0x... Remote token address or 32-byte asset ID (optional)"
                spellCheck={false}
                autoComplete="off"
              />
              {parsedCounterpartyAsset.error && (
                <div className="status-box status-box--err">{parsedCounterpartyAsset.error}</div>
              )}
            </div>

            {/* 6. TIMELOCK PRESETS */}
            <div className="field-group" style={{ marginBottom: 0 }}>
              <div className="field-label">
                <span>6. Refund Timelock</span>
                <span
                  className="field-hint"
                  style={{ color: timelockValid ? undefined : "var(--danger)" }}
                >
                  {timelockValid
                    ? formatUtcTimestamp(computedTimelock)
                    : "Must be > 60s from now"}
                </span>
              </div>
              <div className="preset-row">
                {TIMELOCK_PRESETS.map((p) => (
                  <button
                    key={`htlc-tl-${p.key}`}
                    type="button"
                    className="preset-chip"
                    data-active={timelockPreset === p.key}
                    onClick={() => setTimelockPreset(p.key)}
                  >
                    {p.label}
                  </button>
                ))}
                <button
                  type="button"
                  className="preset-chip"
                  data-active={timelockPreset === "custom"}
                  onClick={() => {
                    setTimelockPreset("custom");
                    setCustomTimelockDate(toDatetimeLocalValue(computedTimelock));
                  }}
                >
                  Custom
                </button>
              </div>
              {timelockPreset === "custom" && (
                <input
                  type="datetime-local"
                  className="field-input"
                  value={customTimelockDate}
                  onChange={(e) => setCustomTimelockDate(e.target.value)}
                />
              )}
            </div>
          </div>

          {/* RIGHT COLUMN: HASHLOCK MODE + EXECUTION */}
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div className="status-box" style={{ marginTop: 0 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  marginBottom: "8px",
                  flexWrap: "wrap",
                }}
              >
                <span style={{ color: "var(--cyan)", fontWeight: 600 }}>
                  7. KECCAK256 HASHLOCK MODE (256-BIT PQ)
                </span>
                <span
                  style={{
                    fontSize: "10px",
                    color: activeHashlock ? "var(--emerald)" : "var(--amber)",
                  }}
                >
                  {activeHashlock ? "HASHLOCK READY" : "AWAITING HASHLOCK"}
                </span>
              </div>

              <div className="preset-row" style={{ marginBottom: "10px" }}>
                <button
                  type="button"
                  className="preset-chip"
                  data-active={hashlockMode === "initiator"}
                  onClick={() => {
                    setHashlockMode("initiator");
                    setLockStatus(null);
                  }}
                >
                  Initiator (Generate Secret)
                </button>
                <button
                  type="button"
                  className="preset-chip"
                  data-active={hashlockMode === "responder"}
                  onClick={() => {
                    setHashlockMode("responder");
                    setLockStatus(null);
                  }}
                >
                  Responder (Match Counterparty)
                </button>
              </div>

              {hashlockMode === "initiator" ? (
                <div>
                  <div style={{ color: "#c2c8d0", marginBottom: "10px", lineHeight: 1.5 }}>
                    Generate a 256-bit CSPRNG <code>preimage</code> locally in your browser. Only{" "}
                    <code>hashlock = keccak256(preimage)</code> is sent on-chain when locking.
                  </div>

                  <button
                    type="button"
                    className="btn-terminal"
                    onClick={handleGeneratePreimage}
                    style={{ marginBottom: "10px" }}
                  >
                    <Sparkles size={13} />
                    <span>
                      {generatedPreimage
                        ? "Regenerate 32-Byte Preimage"
                        : "Generate 32-Byte CSPRNG Preimage"}
                    </span>
                  </button>

                  {generatedPreimage && generatedHashlock && (
                    <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                      <div className="htlc-secret-warn">
                        <AlertTriangle
                          size={13}
                          style={{ flexShrink: 0, color: "var(--amber)", marginTop: "1px" }}
                        />
                        <span>
                          <strong>Save Preimage Locally Now:</strong> This secret is{" "}
                          <strong>never</strong> transmitted on-chain at lock time. You need it to
                          claim the counterparty&apos;s leg on {getTargetChainLabel(String(targetChainId))}.
                        </span>
                      </div>

                      <div className="htlc-hex-box">
                        <div className="htlc-hex-head">
                          <span style={{ color: "var(--amber)" }}>SECRET PREIMAGE (KEEP PRIVATE)</span>
                          <button
                            type="button"
                            className="locker-max-btn"
                            onClick={() => void triggerCopy("gen-preimage", generatedPreimage)}
                          >
                            {copiedKey === "gen-preimage" ? "COPIED" : "COPY PREIMAGE"}
                          </button>
                        </div>
                        <div className="htlc-hex-val">{generatedPreimage}</div>
                      </div>

                      <div className="htlc-hex-box">
                        <div className="htlc-hex-head">
                          <span style={{ color: "var(--emerald)" }}>
                            HASHLOCK = keccak256(preimage) (SHARE WITH COUNTERPARTY)
                          </span>
                          <button
                            type="button"
                            className="locker-max-btn"
                            onClick={() => void triggerCopy("gen-hashlock", generatedHashlock)}
                          >
                            {copiedKey === "gen-hashlock" ? "COPIED" : "COPY HASHLOCK"}
                          </button>
                        </div>
                        <div className="htlc-hex-val">{generatedHashlock}</div>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div>
                  <div style={{ color: "#c2c8d0", marginBottom: "8px", lineHeight: 1.5 }}>
                    Paste the initiator&apos;s 32-byte <code>hashlock</code> to lock the matching
                    Elysium leg. Use a <strong>shorter</strong> timelock than the remote leg so you
                    have time to claim using the revealed preimage.
                  </div>
                  <label className="field-label" htmlFor="htlc-responder-hashlock">
                    <span>Counterparty Hashlock (bytes32)</span>
                    <span
                      className="field-hint"
                      style={{
                        color:
                          responderHashlockInput.trim() === ""
                            ? undefined
                            : activeHashlock
                            ? "var(--emerald)"
                            : "var(--danger)",
                      }}
                    >
                      {responderHashlockInput.trim() === ""
                        ? "0x + 64 hex chars"
                        : activeHashlock
                        ? "Valid bytes32"
                        : "Invalid bytes32"}
                    </span>
                  </label>
                  <input
                    id="htlc-responder-hashlock"
                    className="field-input"
                    value={responderHashlockInput}
                    onChange={(e) => {
                      setResponderHashlockInput(e.target.value);
                      setLockStatus(null);
                    }}
                    placeholder="0x... Paste 32-byte keccak256 hashlock"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </div>
              )}
            </div>

            {/* 8. ON-CHAIN EXECUTION */}
            <div className="status-box" style={{ marginTop: 0 }}>
              <div
                style={{
                  color: "var(--stage-chalk)",
                  fontWeight: 600,
                  marginBottom: "8px",
                }}
              >
                8. ON-CHAIN ATOMIC LOCK (ELYSIUM {ELYSIUM_CHAIN_ID})
              </div>
              <div style={{ color: "var(--stage-slate)", marginBottom: "10px", lineHeight: 1.5 }}>
                Pure 256-bit Keccak256 hashlock + timestamp timelock. Zero admin keys, zero bridge
                multisigs, zero ECDSA signature recovery. Supports Native <code>HYPE</code> and
                arbitrary/fee-on-transfer ERC-20s.
              </div>

              {insufficientBalance && (
                <div className="status-box status-box--err" style={{ marginBottom: "10px" }}>
                  Insufficient wallet balance (
                  {formatTokenAmount(activeBalance!, activeDecimals)} {activeSymbol} available).
                </div>
              )}

              <div style={{ display: "flex", flexWrap: "wrap", gap: "10px" }}>
                {assetMode === "erc20" &&
                  (needsApproval ? (
                    <button
                      type="button"
                      className="btn-terminal"
                      onClick={handleApproveToken}
                      disabled={
                        approving ||
                        !isConnected ||
                        wrongNetwork ||
                        !tokenValid ||
                        !parsedAmount ||
                        insufficientBalance
                      }
                      style={{ flex: 1, minWidth: "170px" }}
                    >
                      <ShieldCheck size={14} />
                      <span>
                        {approving ? "1. Approving..." : `1. Approve ${activeSymbol}`}
                      </span>
                    </button>
                  ) : (
                    <div className="locker-step-done">
                      <Check size={13} />
                      <span>
                        {parsedAmount
                          ? `1. Allowance Ready (${activeSymbol})`
                          : "1. Enter Amount to Check Allowance"}
                      </span>
                    </div>
                  ))}

                <button
                  type="submit"
                  className="btn-terminal btn-terminal--emerald"
                  disabled={
                    locking ||
                    !isConnected ||
                    wrongNetwork ||
                    (assetMode === "erc20" && !tokenValid) ||
                    !parsedAmount ||
                    !recipientValid ||
                    !parsedCounterpartyAsset.valid ||
                    !timelockValid ||
                    !activeHashlock ||
                    needsApproval ||
                    insufficientBalance
                  }
                  style={{ flex: 1, minWidth: "210px" }}
                >
                  <Lock size={14} />
                  <span>
                    {locking
                      ? assetMode === "native"
                        ? "Broadcasting lockNative()..."
                        : "2. Broadcasting lockERC20()..."
                      : assetMode === "native"
                      ? "Lock Native HYPE Atomic Swap"
                      : `2. Lock ${activeSymbol} Atomic Swap`}
                  </span>
                </button>
              </div>

              {!isConnected && (
                <div style={{ color: "var(--amber)", marginTop: "8px", fontSize: "10.5px" }}>
                  Connect your Elysium (99901) wallet in the top bar to lock atomic swaps.
                </div>
              )}
              {wrongNetwork && (
                <div style={{ color: "var(--amber)", marginTop: "8px", fontSize: "10.5px" }}>
                  Wallet is on chain {walletChainId}. Click &ldquo;Switch to Elysium (99901)&rdquo;
                  in the top bar.
                </div>
              )}
            </div>

            {lockStatus && (
              <div
                className={`status-box ${
                  lockStatus.ok ? "status-box--ok" : "status-box--err"
                }`}
                style={{ marginTop: 0 }}
              >
                <div>{lockStatus.msg}</div>
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "12px",
                    marginTop: "6px",
                    alignItems: "center",
                  }}
                >
                  {lockStatus.txHash && (
                    <a
                      href={explorerTxUrl(lockStatus.txHash)}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "4px",
                        textDecoration: "underline",
                      }}
                    >
                      <span>Blockscout Tx: {truncateHex(lockStatus.txHash, 10, 8)}</span>
                      <ExternalLink size={11} />
                    </a>
                  )}
                  {lockStatus.swapId && (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
                      <strong>Swap ID:</strong> {truncateHex(lockStatus.swapId, 10, 8)}
                      <button
                        type="button"
                        className="locker-icon-btn"
                        onClick={() => void triggerCopy("status-swapId", lockStatus.swapId!)}
                        title="Copy Swap ID"
                      >
                        {copiedKey === "status-swapId" ? (
                          <Check size={11} style={{ color: "var(--emerald)" }} />
                        ) : (
                          <Copy size={11} />
                        )}
                      </button>
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </form>

      {/* =================================================================== */}
      {/* SECTION B — LIVE ON-CHAIN HTLC SWAPS & RELAYER-AGNOSTIC ACTIONS     */}
      {/* =================================================================== */}
      <div className="terminal-panel">
        <div className="panel-heading" style={{ flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <KeyRound size={15} style={{ color: "var(--cyan)" }} />
            <h2 className="panel-title">
              Section B — Live On-Chain HTLC Swaps &amp; Relayer-Agnostic Claim / Refund (
              {htlcData?.swapCount ?? 0})
            </h2>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <div className="locker-filter-wrap">
              <Search size={12} style={{ color: "var(--stage-slate)" }} />
              <input
                type="text"
                className="locker-filter-input"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder="Filter by swapId, hashlock, asset, address..."
              />
            </div>

            <button
              type="button"
              className="btn-terminal btn-terminal--ghost"
              onClick={loadSwaps}
              disabled={loadingSwaps}
            >
              <RefreshCw size={12} />
              <span>{loadingSwaps ? "Syncing..." : "Refresh"}</span>
            </button>
          </div>
        </div>

        {/* STATE FILTER CHIPS */}
        <div className="preset-row" style={{ marginBottom: "14px" }}>
          {(["All", "Open", "Claimed", "Refunded"] as const).map((st) => (
            <button
              key={`htlc-state-${st}`}
              type="button"
              className="preset-chip"
              data-active={stateFilter === st}
              onClick={() => setStateFilter(st)}
            >
              {st}
            </button>
          ))}
        </div>

        {htlcData?.rpcError && (
          <div className="status-box status-box--err" style={{ marginBottom: "12px" }}>
            RPC Error reading QuantumHTLC: {htlcData.rpcError}
          </div>
        )}

        {loadingSwaps && !htlcData ? (
          <div className="status-box">
            Reading live HTLC atomic swaps from QuantumHTLC ({config.htlcAddress}) on Elysium{" "}
            {ELYSIUM_CHAIN_ID}...
          </div>
        ) : (htlcData?.swapCount ?? 0) === 0 ? (
          <div className="status-box" style={{ padding: "18px 16px" }}>
            <div style={{ color: "var(--cyan)", fontWeight: 600, marginBottom: "6px" }}>
              0 CROSS-CHAIN ATOMIC SWAPS ON-CHAIN YET
            </div>
            <div style={{ color: "#c2c8d0", lineHeight: 1.6 }}>
              <code>QuantumHTLC</code> is live and verified on Elysium ({ELYSIUM_CHAIN_ID}) at{" "}
              <a
                href={explorerAddressUrl(config.htlcAddress)}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: "var(--emerald)", textDecoration: "underline" }}
              >
                {config.htlcAddress}
              </a>
              . Lock Native <code>HYPE</code> or any Elysium ERC-20 under a 256-bit Keccak256
              hashlock in Section A above to initiate the first trustless, zero-bridge cross-chain
              atomic swap.
            </div>
          </div>
        ) : filteredSwaps.length === 0 ? (
          <div className="status-box">
            No HTLC swaps match current filters (state: <strong>{stateFilter}</strong>
            {filterQuery.trim() ? `, query: "${filterQuery.trim()}"` : ""}). Reset filters to view
            all {htlcData?.swapCount ?? 0} on-chain swaps.
          </div>
        ) : (
          <div className="locker-list">
            {filteredSwaps.map((swap) => {
              const decimals = swap.tokenDecimals ?? 18;
              const symbol =
                swap.tokenSymbol ?? (swap.isNative ? "HYPE" : truncateHex(swap.token, 6, 4));
              const timelockSec = Number(swap.timelock);
              const createdSec = Number(swap.createdAt);
              const isOpen = swap.state === "Open";
              const isClaimed = swap.state === "Claimed";
              const isExpired = nowSec >= timelockSec;
              const isExpanded = expandedSwapId === swap.swapId;
              const cpAsset = formatCounterpartyAsset(swap.counterpartyAsset);

              const preimageDraft = (claimPreimages[swap.swapId] ?? "").trim();
              const preimageFormatOk = isValidBytes32Hex(preimageDraft);
              const preimageMatches =
                preimageFormatOk &&
                keccak256(preimageDraft).toLowerCase() === swap.hashlock.toLowerCase();

              const statusMsg = actionStatusBySwap[swap.swapId];

              return (
                <div
                  key={swap.swapId}
                  className="locker-card"
                  data-expanded={isExpanded}
                >
                  {/* CARD TOP SUMMARY */}
                  <div className="locker-card-top">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        flexWrap: "wrap",
                      }}
                    >
                      <span
                        className="locker-id-badge"
                        style={{ gap: "5px" }}
                        title={swap.swapId}
                      >
                        <span>SWAP {truncateHex(swap.swapId, 8, 6)}</span>
                        <button
                          type="button"
                          className="locker-icon-btn"
                          onClick={() => void triggerCopy(`id-${swap.swapId}`, swap.swapId)}
                          title="Copy full swapId"
                        >
                          {copiedKey === `id-${swap.swapId}` ? (
                            <Check size={10} style={{ color: "var(--emerald)" }} />
                          ) : (
                            <Copy size={10} />
                          )}
                        </button>
                      </span>

                      <span className="locker-token-ticker">
                        {formatTokenAmount(swap.amount, decimals)} {symbol}
                      </span>

                      {swap.isNative ? (
                        <span className="locker-label-pill">NATIVE COIN</span>
                      ) : (
                        <a
                          href={explorerAddressUrl(swap.token)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="locker-ca-link"
                          title={swap.token}
                        >
                          <span>{truncateHex(swap.token, 8, 6)}</span>
                          <ExternalLink size={10} />
                        </a>
                      )}

                      <span className="htlc-chain-badge">
                        <ArrowRight size={10} />
                        <span>{getTargetChainLabel(swap.targetChainId)}</span>
                      </span>
                    </div>

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        flexWrap: "wrap",
                      }}
                    >
                      <span
                        className="htlc-status-pill"
                        data-state={
                          swap.state === "Claimed"
                            ? "claimed"
                            : swap.state === "Refunded"
                            ? "refunded"
                            : isExpired
                            ? "expired"
                            : "open"
                        }
                      >
                        {swap.state === "Claimed" ? (
                          <>
                            <Check size={11} />
                            <span>CLAIMED</span>
                          </>
                        ) : swap.state === "Refunded" ? (
                          <>
                            <RotateCcw size={11} />
                            <span>REFUNDED</span>
                          </>
                        ) : isExpired ? (
                          <>
                            <Clock size={11} />
                            <span>OPEN · EXPIRED (REFUNDABLE)</span>
                          </>
                        ) : (
                          <>
                            <Clock size={11} />
                            <span>OPEN · {formatCountdown(timelockSec, nowSec)}</span>
                          </>
                        )}
                      </span>

                      {isOpen && (
                        <button
                          type="button"
                          className={`btn-terminal ${
                            isExpanded ? "" : "btn-terminal--ghost"
                          }`}
                          style={{ padding: "5px 10px", fontSize: "11px" }}
                          onClick={() =>
                            setExpandedSwapId((curr) =>
                              curr === swap.swapId ? null : swap.swapId
                            )
                          }
                        >
                          <Unlock size={12} />
                          <span>{isExpanded ? "Close Actions" : "Claim / Refund"}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* CARD TELEMETRY GRID */}
                  <div className="locker-card-grid">
                    <div className="locker-metric">
                      <span className="locker-metric-label">HASHLOCK (KECCAK256)</span>
                      <span
                        className="locker-metric-val"
                        style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
                      >
                        <span title={swap.hashlock}>{truncateHex(swap.hashlock, 10, 8)}</span>
                        <button
                          type="button"
                          onClick={() => void triggerCopy(`hl-${swap.swapId}`, swap.hashlock)}
                          className="locker-icon-btn"
                          title="Copy full hashlock"
                        >
                          {copiedKey === `hl-${swap.swapId}` ? (
                            <Check size={11} style={{ color: "var(--emerald)" }} />
                          ) : (
                            <Copy size={11} />
                          )}
                        </button>
                      </span>
                      <span className="locker-metric-sub">256-bit preimage commitment</span>
                    </div>

                    <div className="locker-metric">
                      <span className="locker-metric-label">SENDER → RECIPIENT</span>
                      <span
                        className="locker-metric-val"
                        style={{ display: "inline-flex", alignItems: "center", gap: "5px", flexWrap: "wrap" }}
                      >
                        <a
                          href={explorerAddressUrl(swap.sender)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="locker-ca-link"
                          title={swap.sender}
                        >
                          {truncateHex(swap.sender, 6, 4)}
                        </a>
                        <ArrowRight size={10} style={{ color: "var(--cyan)" }} />
                        <a
                          href={explorerAddressUrl(swap.recipient)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="locker-ca-link"
                          style={{ color: "var(--emerald)" }}
                          title={swap.recipient}
                        >
                          {truncateHex(swap.recipient, 6, 4)}
                        </a>
                      </span>
                      <span className="locker-metric-sub">Immutable on-chain endpoints</span>
                    </div>

                    <div className="locker-metric">
                      <span className="locker-metric-label">TIMELOCK DEADLINE</span>
                      <span className="locker-metric-val">
                        {formatUtcTimestamp(timelockSec)}
                      </span>
                      <span className="locker-metric-sub">
                        Created {formatUtcTimestamp(createdSec)}
                      </span>
                    </div>

                    <div className="locker-metric">
                      <span className="locker-metric-label">REMOTE LEG METADATA</span>
                      <span className="locker-metric-val">
                        {getTargetChainLabel(swap.targetChainId)}
                      </span>
                      <span className="locker-metric-sub">
                        {cpAsset
                          ? `Asset: ${truncateHex(cpAsset, 8, 6)}`
                          : "Counterparty asset: Any / Unspecified"}
                      </span>
                    </div>
                  </div>

                  {/* REVEALED PREIMAGE BANNER WHEN CLAIMED */}
                  {isClaimed &&
                    swap.revealedPreimage &&
                    swap.revealedPreimage.toLowerCase() !== ZERO_BYTES32 && (
                      <div className="htlc-preimage-banner">
                        <div className="htlc-hex-head">
                          <span style={{ color: "var(--emerald)", fontWeight: 600 }}>
                            REVEALED PREIMAGE (USE TO CLAIM REMOTE LEG ON{" "}
                            {getTargetChainLabel(swap.targetChainId).toUpperCase()})
                          </span>
                          <button
                            type="button"
                            className="locker-max-btn"
                            onClick={() =>
                              void triggerCopy(
                                `rev-${swap.swapId}`,
                                swap.revealedPreimage
                              )
                            }
                          >
                            {copiedKey === `rev-${swap.swapId}` ? (
                              "COPIED!"
                            ) : (
                              "COPY PREIMAGE"
                            )}
                          </button>
                        </div>
                        <div className="htlc-hex-val">{swap.revealedPreimage}</div>
                      </div>
                    )}

                  {/* EXPANDED RELAYER-AGNOSTIC CLAIM / REFUND DRAWER */}
                  {isOpen && isExpanded && (
                    <div className="locker-drawer">
                      <div className="locker-relayer-banner">
                        <ShieldCheck
                          size={14}
                          style={{ flexShrink: 0, color: "var(--cyan)" }}
                        />
                        <span>
                          <strong>Relayer-Agnostic Execution:</strong> Anyone may submit{" "}
                          <code>claim(swapId, preimage)</code> or{" "}
                          <code>refund(swapId)</code> from any gas-funded wallet. Claimed funds go
                          strictly to immutable <code>recipient</code> (
                          <code>{truncateHex(swap.recipient, 8, 6)}</code>); expired refunds return
                          strictly to immutable <code>sender</code> (
                          <code>{truncateHex(swap.sender, 8, 6)}</code>).
                        </span>
                      </div>

                      <div className="terminal-grid-2">
                        {/* CLAIM PANEL */}
                        <div className="status-box" style={{ marginTop: 0 }}>
                          <div
                            style={{
                              color: "var(--emerald)",
                              fontWeight: 600,
                              marginBottom: "8px",
                            }}
                          >
                            CLAIM WITH 32-BYTE PREIMAGE
                          </div>
                          <label
                            className="field-label"
                            htmlFor={`claim-preimage-${swap.swapId}`}
                          >
                            <span>Secret Preimage (bytes32)</span>
                            <span
                              className="field-hint"
                              style={{
                                color:
                                  preimageDraft === ""
                                    ? undefined
                                    : preimageMatches
                                    ? "var(--emerald)"
                                    : "var(--danger)",
                              }}
                            >
                              {preimageDraft === ""
                                ? "Verified client-side via keccak256"
                                : preimageMatches
                                ? "HASHLOCK MATCHED"
                                : preimageFormatOk
                                ? "HASHLOCK MISMATCH"
                                : "Need 0x + 64 hex"}
                            </span>
                          </label>
                          <input
                            id={`claim-preimage-${swap.swapId}`}
                            className="field-input"
                            value={claimPreimages[swap.swapId] ?? ""}
                            onChange={(e) =>
                              setClaimPreimages((prev) => ({
                                ...prev,
                                [swap.swapId]: e.target.value,
                              }))
                            }
                            placeholder="0x... Paste 32-byte preimage"
                            spellCheck={false}
                            autoComplete="off"
                            style={{ marginBottom: "10px" }}
                          />
                          <button
                            type="button"
                            className="btn-terminal btn-terminal--emerald"
                            disabled={
                              actionSubmittingId === swap.swapId ||
                              !isConnected ||
                              wrongNetwork ||
                              isExpired ||
                              !preimageMatches
                            }
                            onClick={() => void handleClaimSwap(swap)}
                            style={{ width: "100%" }}
                          >
                            <Unlock size={13} />
                            <span>
                              {actionSubmittingId === swap.swapId
                                ? "Broadcasting claim()..."
                                : isExpired
                                ? "Expired — Cannot Claim"
                                : "Submit Claim (Publish Preimage)"}
                            </span>
                          </button>
                        </div>

                        {/* REFUND PANEL */}
                        <div className="status-box" style={{ marginTop: 0 }}>
                          <div
                            style={{
                              color: "var(--amber)",
                              fontWeight: 600,
                              marginBottom: "8px",
                            }}
                          >
                            EXPIRED SWAP REFUND
                          </div>
                          <div
                            style={{
                              color: "#c2c8d0",
                              marginBottom: "12px",
                              lineHeight: 1.5,
                            }}
                          >
                            {isExpired ? (
                              <>
                                Timelock expired at {formatUtcTimestamp(timelockSec)}. Anyone can
                                trigger <code>refund()</code> now to return{" "}
                                <strong>
                                  {formatTokenAmount(swap.amount, decimals)} {symbol}
                                </strong>{" "}
                                to <code>{truncateHex(swap.sender, 8, 6)}</code>.
                              </>
                            ) : (
                              <>
                                Refund unlocks at{" "}
                                <strong>{formatUtcTimestamp(timelockSec)}</strong> (
                                {formatCountdown(timelockSec, nowSec)} remaining).
                              </>
                            )}
                          </div>
                          <button
                            type="button"
                            className="btn-terminal"
                            disabled={
                              actionSubmittingId === swap.swapId ||
                              !isConnected ||
                              wrongNetwork ||
                              !isExpired
                            }
                            onClick={() => void handleRefundSwap(swap)}
                            style={{ width: "100%" }}
                          >
                            <RotateCcw size={13} />
                            <span>
                              {actionSubmittingId === swap.swapId
                                ? "Broadcasting refund()..."
                                : isExpired
                                ? "Refund to Immutable Sender"
                                : `Locked (${formatCountdown(timelockSec, nowSec)})`}
                            </span>
                          </button>
                        </div>
                      </div>

                      {statusMsg && (
                        <div
                          className={`status-box ${
                            statusMsg.ok ? "status-box--ok" : "status-box--err"
                          }`}
                          style={{ marginTop: "10px" }}
                        >
                          <div>{statusMsg.msg}</div>
                          {statusMsg.txHash && (
                            <a
                              href={explorerTxUrl(statusMsg.txHash)}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: "4px",
                                marginTop: "5px",
                                textDecoration: "underline",
                              }}
                            >
                              <span>
                                Blockscout Tx: {truncateHex(statusMsg.txHash, 10, 8)}
                              </span>
                              <ExternalLink size={11} />
                            </a>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  type Address,
  type Hex,
  formatUnits,
  hexToString,
  isAddress,
  isHex,
  parseEventLogs,
  parseUnits,
} from "viem";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";
import {
  ArrowUpRight,
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Lock,
  RefreshCw,
  RotateCw,
  Search,
  Shield,
  ShieldCheck,
  Unlock,
  Upload,
} from "lucide-react";
import { ERC20_MINIMAL_ABI, QUANTUM_LOCKER_ABI } from "@/lib/abi";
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
import {
  type SelectableTreeHeight,
  KEYSET_DEPTH_OPTIONS,
  computeLockerExtendDigest,
  computeLockerRotateDigest,
  computeLockerUnlockDigest,
  computePairId,
  generateWotsKeysetAsync,
  signWotsDigest,
  verifyWotsProof,
} from "@/lib/wots";
import {
  type EncryptedKeysetBundle,
  type StoredKeysetRecord,
  createKeysetRecordFromKeyset,
  decryptKeysetBundle,
  hydrateKeyset,
  markLeafUsedInRecord,
  normalizeImportedKeysetRecord,
  saveStoredKeysetRecord,
} from "@/lib/keysetStorage";

interface LockerTabProps {
  keysetRecord: StoredKeysetRecord | null;
  onKeysetUpdated: (next: StoredKeysetRecord) => void;
}

interface LiveLockItem {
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

interface LocksApiResponse {
  chainId: number;
  deployed: boolean;
  lockerAddress: string;
  routerAddress: string;
  lockCount: number;
  locks: LiveLockItem[];
  rpcError?: string;
}

type TimelockPresetKey = "7d" | "30d" | "90d" | "180d" | "365d" | "custom";
type AutoPairOption = "MONTRA" | "WHYPE" | "USDC" | "SKIP";
type DrawerActionTab = "withdraw" | "extend" | "rotate";

const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
const ZERO_BYTES32 =
  "0x0000000000000000000000000000000000000000000000000000000000000000";

const LOCKER_TOKEN_PRESET_ORDER = ["QNTM", "MONTRA", "WHYPE", "USDC", "kHYPE"] as const;

const LOCKER_TOKEN_PRESETS = LOCKER_TOKEN_PRESET_ORDER.map((sym) =>
  CLIENT_TOKEN_PRESETS.find((t) => t.symbol === sym)
).filter((t): t is (typeof CLIENT_TOKEN_PRESETS)[number] => Boolean(t));

const TIMELOCK_PRESETS: Array<{ key: Exclude<TimelockPresetKey, "custom">; label: string; seconds: number }> = [
  { key: "7d", label: "7d", seconds: 7 * 86400 },
  { key: "30d", label: "30d", seconds: 30 * 86400 },
  { key: "90d", label: "90d", seconds: 90 * 86400 },
  { key: "180d", label: "180d", seconds: 180 * 86400 },
  { key: "365d", label: "365d", seconds: 365 * 86400 },
];

const AUTO_PAIR_OPTIONS: Array<{ key: AutoPairOption; label: string; address: Address | null }> = [
  {
    key: "MONTRA",
    label: "MONTRA",
    address: CLIENT_TOKEN_PRESETS.find((t) => t.symbol === "MONTRA")?.address ?? null,
  },
  {
    key: "WHYPE",
    label: "WHYPE",
    address: CLIENT_TOKEN_PRESETS.find((t) => t.symbol === "WHYPE")?.address ?? null,
  },
  {
    key: "USDC",
    label: "USDC",
    address: CLIENT_TOKEN_PRESETS.find((t) => t.symbol === "USDC")?.address ?? null,
  },
  { key: "SKIP", label: "Skip", address: null },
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

type Sig67 = readonly [
  Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
  Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
  Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
  Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
  Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
  Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
  Hex, Hex, Hex, Hex, Hex, Hex, Hex
];

function sanitizeTokenSymbol(raw: string): string | null {
  const cleaned = raw
    .replace(/\u0000/g, "")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim();
  if (!cleaned || cleaned.includes("\uFFFD")) return null;
  return cleaned.slice(0, 24);
}

function utf8ByteLength(str: string): number {
  return new TextEncoder().encode(str).length;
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
  if (!Number.isFinite(unixSec) || unixSec <= 0) return "Immediate";
  return new Date(unixSec * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

function formatCountdown(targetSec: number, nowSec: number): string {
  const diff = targetSec - nowSec;
  if (diff <= 0) return "UNLOCKABLE";
  const days = Math.floor(diff / 86400);
  const hours = Math.floor((diff % 86400) / 3600);
  const mins = Math.floor((diff % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  const secs = diff % 60;
  return `${mins}m ${secs}s`;
}

function toDatetimeLocalValue(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function downloadKeysetJson(record: StoredKeysetRecord) {
  const blob = new Blob([JSON.stringify(record, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `qntm-wots-keyset-${record.merkleRoot.slice(2, 10)}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

function findNextUnusedLeafForLock(
  record: StoredKeysetRecord,
  usedLeafBitmapStr: string,
  lockTreeHeight: number
): number | null {
  const bitmap = BigInt(usedLeafBitmapStr);
  const localUsed = new Set(record.usedLeaves);
  const maxLeaves = 1 << Math.min(record.treeHeight, lockTreeHeight);
  for (let i = 0; i < maxLeaves; i++) {
    const onChainUsed = (bitmap & (1n << BigInt(i))) !== 0n;
    if (!onChainUsed && !localUsed.has(i)) {
      return i;
    }
  }
  return null;
}

export function LockerTab({ keysetRecord, onKeysetUpdated }: LockerTabProps) {
  const { address, isConnected } = useAccount();
  const walletChainId = useChainId();
  const publicClient = usePublicClient({ chainId: ELYSIUM_CHAIN_ID });
  const { writeContractAsync } = useWriteContract();
  const config = getPublicContractConfig();

  // Live clock for countdown badges
  const [nowSec, setNowSec] = useState<number>(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 10_000);
    return () => window.clearInterval(timer);
  }, []);

  // =========================================================================
  // SECTION A — CREATE PQ TOKEN LOCK STATE
  // =========================================================================
  const [tokenInput, setTokenInput] = useState<string>(
    LOCKER_TOKEN_PRESETS[1]?.address ?? CLIENT_TOKEN_PRESETS[3].address // Default to MONTRA
  );
  const [tokenMeta, setTokenMeta] = useState<{
    symbol: string | null;
    decimals: number;
    decimalsResolved: boolean;
    balance: bigint | null;
    allowance: bigint | null;
    loading: boolean;
    error: string | null;
  }>({
    symbol: "MONTRA",
    decimals: 18,
    decimalsResolved: true,
    balance: null,
    allowance: null,
    loading: false,
    error: null,
  });
  const [tokenReadNonce, setTokenReadNonce] = useState(0);

  const [lockAmount, setLockAmount] = useState<string>("");
  const [label, setLabel] = useState<string>("Montra Team Treasury");
  const [timelockPreset, setTimelockPreset] = useState<TimelockPresetKey>("90d");
  const [customUnlockDate, setCustomUnlockDate] = useState<string>(() =>
    toDatetimeLocalValue(Math.floor(Date.now() / 1000) + 90 * 86400)
  );
  const [autoPairOption, setAutoPairOption] = useState<AutoPairOption>("MONTRA");

  const [lockerTreeHeight, setLockerTreeHeight] = useState<SelectableTreeHeight>(6);
  const [generatingKeyset, setGeneratingKeyset] = useState(false);
  const [keysetGenProgress, setKeysetGenProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [keysetNotice, setKeysetNotice] = useState<{ ok: boolean; msg: string } | null>(null);

  const [approving, setApproving] = useState(false);
  const [locking, setLocking] = useState(false);
  const [createStatus, setCreateStatus] = useState<{
    ok: boolean;
    msg: string;
    txHash?: string;
    lockId?: string;
    pairId?: string;
  } | null>(null);

  // =========================================================================
  // SECTION B — LIVE LOCKS DIRECTORY & WOTS+ ACTION DRAWER STATE
  // =========================================================================
  const [locksData, setLocksData] = useState<LocksApiResponse | null>(null);
  const [loadingLocks, setLoadingLocks] = useState<boolean>(true);
  const [filterQuery, setFilterQuery] = useState<string>("");
  const [copiedRootId, setCopiedRootId] = useState<string | null>(null);

  const [expandedLockId, setExpandedLockId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<DrawerActionTab>("withdraw");

  // Withdraw drawer fields
  const [wdRecipient, setWdRecipient] = useState<string>("");
  const [wdAmount, setWdAmount] = useState<string>("");

  // Extend drawer fields
  const [extDatetime, setExtDatetime] = useState<string>("");

  // Rotate drawer fields
  const [rotateMode, setRotateMode] = useState<"generate" | "custom">("generate");
  const [rotateHeight, setRotateHeight] = useState<SelectableTreeHeight>(6);
  const [generatingRotationKeyset, setGeneratingRotationKeyset] = useState(false);
  const [rotationGenProgress, setRotationGenProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [stagedNewKeyset, setStagedNewKeyset] = useState<StoredKeysetRecord | null>(null);
  const [customNewRoot, setCustomNewRoot] = useState<string>("");
  const [customNewPubSeed, setCustomNewPubSeed] = useState<string>("");
  const [customNewHeight, setCustomNewHeight] = useState<number>(6);

  const [drawerSubmitting, setDrawerSubmitting] = useState(false);
  const [drawerStatus, setDrawerStatus] = useState<{
    ok: boolean;
    msg: string;
    txHash?: string;
  } | null>(null);

  useEffect(() => {
    if (address && !wdRecipient) {
      setWdRecipient(address);
    }
  }, [address, wdRecipient]);

  // Load live locks from /api/locks
  const loadLocks = useCallback(async () => {
    setLoadingLocks(true);
    try {
      const res = await fetch("/api/locks", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as LocksApiResponse;
      setLocksData(json);
    } catch {
      // Non-fatal
    } finally {
      setLoadingLocks(false);
    }
  }, []);

  useEffect(() => {
    loadLocks();
  }, [loadLocks]);

  // Auto-read ERC-20 symbol(), decimals(), balanceOf(), allowance() on Token CA change
  const trimmedToken = tokenInput.trim();
  const tokenValid = isAddress(trimmedToken);

  useEffect(() => {
    let active = true;

    async function readTokenOnChain() {
      if (!tokenValid) {
        setTokenMeta({
          symbol: null,
          decimals: 18,
          decimalsResolved: false,
          balance: null,
          allowance: null,
          loading: false,
          error: trimmedToken.length > 0 ? "Enter a valid 42-char Elysium ERC-20 address." : null,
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
          // Fetch symbol (string, fallback bytes32) and decimals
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
              args: [address, config.lockerAddress],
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
  }, [trimmedToken, tokenValid, address, publicClient, config.lockerAddress, tokenReadNonce]);

  // Computed form values for Section A
  const parsedAmount = useMemo<bigint | null>(() => {
    const raw = lockAmount.trim();
    if (!raw) return null;
    try {
      const val = parseUnits(raw, tokenMeta.decimals);
      return val > 0n ? val : null;
    } catch {
      return null;
    }
  }, [lockAmount, tokenMeta.decimals]);

  const labelBytes = useMemo(() => utf8ByteLength(label.trim()), [label]);
  const labelValid = labelBytes <= 64;

  const computedUnlockTime = useMemo<number>(() => {
    if (timelockPreset === "custom") {
      const ms = Date.parse(customUnlockDate);
      if (Number.isFinite(ms) && ms > 0) {
        return Math.floor(ms / 1000);
      }
      return nowSec + 30 * 86400;
    }
    const found = TIMELOCK_PRESETS.find((p) => p.key === timelockPreset);
    return nowSec + (found?.seconds ?? 90 * 86400);
  }, [timelockPreset, customUnlockDate, nowSec]);

  const selectedAutoPair = useMemo(() => {
    const opt = AUTO_PAIR_OPTIONS.find((o) => o.key === autoPairOption);
    if (!opt || !opt.address) return null;
    if (tokenValid && opt.address.toLowerCase() === trimmedToken.toLowerCase()) {
      return { ...opt, skippedSameToken: true };
    }
    return { ...opt, skippedSameToken: false };
  }, [autoPairOption, tokenValid, trimmedToken]);

  const previewPairId = useMemo(() => {
    if (!tokenValid || !selectedAutoPair || !selectedAutoPair.address || selectedAutoPair.skippedSameToken) {
      return null;
    }
    try {
      return computePairId(trimmedToken as Address, selectedAutoPair.address);
    } catch {
      return null;
    }
  }, [tokenValid, trimmedToken, selectedAutoPair]);

  const wrongNetwork = isConnected && walletChainId !== ELYSIUM_CHAIN_ID;
  const needsApproval = Boolean(
    parsedAmount !== null &&
      parsedAmount > 0n &&
      (tokenMeta.allowance === null || tokenMeta.allowance < parsedAmount)
  );
  const insufficientBalance = Boolean(
    parsedAmount !== null &&
      tokenMeta.balance !== null &&
      parsedAmount > tokenMeta.balance
  );

  // One-click generate + download WOTS+ keyset inside Locker tab
  async function handleGenerateAndDownloadKeyset() {
    const selectedHeight = lockerTreeHeight;
    const total = 1 << selectedHeight;
    setGeneratingKeyset(true);
    setKeysetGenProgress({ done: 0, total });
    setKeysetNotice(null);
    try {
      const ks = await generateWotsKeysetAsync(selectedHeight, {
        chunkSize: 4,
        onProgress: (done, count) => setKeysetGenProgress({ done, total: count }),
      });
      const rec = createKeysetRecordFromKeyset(
        ks,
        `Elysium Locker WOTS+ Keyset (h=${selectedHeight} · ${total} keys)`
      );
      saveStoredKeysetRecord(rec);
      onKeysetUpdated(rec);
      downloadKeysetJson(rec);
      setKeysetNotice({
        ok: true,
        msg: `Generated ${total}-leaf WOTS+ keyset (h=${selectedHeight}) & downloaded backup JSON. Root: ${truncateHex(
          ks.merkleRoot,
          12,
          8
        )}`,
      });
    } catch (err) {
      setKeysetNotice({
        ok: false,
        msg: err instanceof Error ? err.message : "Failed to generate WOTS+ keyset",
      });
    } finally {
      setGeneratingKeyset(false);
      setKeysetGenProgress(null);
    }
  }

  async function handleImportKeysetFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setKeysetNotice(null);
    setDrawerStatus(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as StoredKeysetRecord | EncryptedKeysetBundle;
      let rawRestored: unknown;
      if ("format" in parsed && parsed.format === "QUANTUM_DEX_WOTS_KEYSET_ENCRYPTED_V1") {
        const pass = window.prompt("Enter backup passphrase to decrypt this WOTS+ keyset:");
        if (!pass) return;
        rawRestored = await decryptKeysetBundle(parsed, pass.trim());
      } else {
        rawRestored = parsed;
      }
      const restored = normalizeImportedKeysetRecord(rawRestored);
      saveStoredKeysetRecord(restored);
      onKeysetUpdated(restored);
      setKeysetNotice({
        ok: true,
        msg: `Loaded WOTS+ keyset ${truncateHex(restored.merkleRoot, 10, 8)} (h=${restored.treeHeight} · ${1 << restored.treeHeight} keys).`,
      });
    } catch (err) {
      setKeysetNotice({
        ok: false,
        msg: err instanceof Error ? err.message : "Failed to import WOTS+ keyset JSON.",
      });
    } finally {
      e.target.value = "";
    }
  }

  // Step 1: Approve ERC-20 token for QuantumTokenLocker
  async function handleApproveToken() {
    setCreateStatus(null);
    if (!isConnected || !address) {
      setCreateStatus({ ok: false, msg: "Connect your Elysium (99901) wallet first." });
      return;
    }
    if (wrongNetwork) {
      setCreateStatus({ ok: false, msg: "Switch your wallet to Elysium (Chain ID 99901)." });
      return;
    }
    if (!tokenValid || !parsedAmount) {
      setCreateStatus({ ok: false, msg: "Enter a valid token address and lock amount." });
      return;
    }

    setApproving(true);
    try {
      const txHash = await writeContractAsync({
        chainId: ELYSIUM_CHAIN_ID,
        address: trimmedToken as Address,
        abi: ERC20_APPROVE_ABI,
        functionName: "approve",
        args: [config.lockerAddress, parsedAmount],
      });

      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash: txHash });
      }
      setTokenReadNonce((n) => n + 1);
      setCreateStatus({
        ok: true,
        msg: `Approved ${lockAmount} ${tokenMeta.symbol ?? "tokens"} for QuantumTokenLocker. Proceed to Step 2.`,
        txHash,
      });
    } catch (err) {
      setCreateStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "Token approval failed or rejected.",
      });
    } finally {
      setApproving(false);
    }
  }

  // Step 2: Lock & Auto-Register Pair On-Chain
  async function handleCreateLock(e: React.FormEvent) {
    e.preventDefault();
    setCreateStatus(null);

    if (!isConnected || !address) {
      setCreateStatus({ ok: false, msg: "Connect your Elysium (99901) wallet first." });
      return;
    }
    if (wrongNetwork) {
      setCreateStatus({ ok: false, msg: "Switch your wallet to Elysium (Chain ID 99901)." });
      return;
    }
    if (!tokenValid) {
      setCreateStatus({ ok: false, msg: "Enter a valid Elysium ERC-20 contract address." });
      return;
    }
    if (!parsedAmount) {
      setCreateStatus({ ok: false, msg: "Enter a valid lock amount greater than zero." });
      return;
    }
    if (insufficientBalance) {
      setCreateStatus({ ok: false, msg: "Lock amount exceeds your connected wallet balance." });
      return;
    }
    if (!labelValid) {
      setCreateStatus({ ok: false, msg: "Lock label must be 64 UTF-8 bytes or fewer." });
      return;
    }
    if (!keysetRecord) {
      setCreateStatus({
        ok: false,
        msg: "Generate or import a local WOTS+ keyset first to bind post-quantum authority.",
      });
      return;
    }
    if (needsApproval) {
      setCreateStatus({
        ok: false,
        msg: "Complete Step 1 (Approve Token) before calling createLock.",
      });
      return;
    }

    const autoPairQuoteAddr: Address =
      selectedAutoPair && selectedAutoPair.address && !selectedAutoPair.skippedSameToken
        ? selectedAutoPair.address
        : ZERO_ADDRESS;

    setLocking(true);
    try {
      const txHash = await writeContractAsync({
        chainId: ELYSIUM_CHAIN_ID,
        address: config.lockerAddress,
        abi: QUANTUM_LOCKER_ABI,
        functionName: "createLock",
        args: [
          trimmedToken as Address,
          parsedAmount,
          BigInt(computedUnlockTime),
          keysetRecord.merkleRoot,
          keysetRecord.pubSeed,
          keysetRecord.treeHeight,
          autoPairQuoteAddr,
          label.trim(),
        ],
      });

      let confirmedLockId: string | undefined;
      let confirmedPairId: string | undefined;

      if (publicClient) {
        const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
        try {
          const parsedLogs = parseEventLogs({
            abi: QUANTUM_LOCKER_ABI,
            logs: receipt.logs,
            eventName: "PQLockCreated",
          });
          if (parsedLogs.length > 0) {
            const ev = parsedLogs[0].args;
            confirmedLockId = ev.lockId.toString();
            if (ev.pairId && ev.pairId !== ZERO_BYTES32) {
              confirmedPairId = ev.pairId;
            }
          }
        } catch {
          // Receipt confirmed even if log decode skipped
        }
      }

      setCreateStatus({
        ok: true,
        msg: `Confirmed PQ Lock${
          confirmedLockId !== undefined ? ` #${confirmedLockId}` : ""
        } for ${lockAmount} ${tokenMeta.symbol ?? truncateHex(trimmedToken, 6, 4)}${
          confirmedPairId ? " + Auto-Registered Quote Pair on QuantumDexRouter" : ""
        }.`,
        txHash,
        lockId: confirmedLockId,
        pairId: confirmedPairId,
      });

      setLockAmount("");
      setTokenReadNonce((n) => n + 1);
      await loadLocks();
    } catch (err) {
      setCreateStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "createLock transaction failed or rejected.",
      });
    } finally {
      setLocking(false);
    }
  }

  // =========================================================================
  // SECTION B — FILTERED LOCKS & DRAWER ACTIONS
  // =========================================================================
  const filteredLocks = useMemo(() => {
    const all = locksData?.locks ?? [];
    const q = filterQuery.trim().toLowerCase();
    if (!q) return all;
    const normalizedId = q.startsWith("#") ? q.slice(1) : q;
    return all.filter((l) => {
      return (
        l.lockId === normalizedId ||
        l.token.toLowerCase().includes(q) ||
        (l.tokenSymbol?.toLowerCase().includes(q) ?? false) ||
        l.label.toLowerCase().includes(q) ||
        l.merkleRoot.toLowerCase().includes(q)
      );
    });
  }, [locksData, filterQuery]);

  function openLockDrawer(lock: LiveLockItem) {
    if (expandedLockId === lock.lockId) {
      setExpandedLockId(null);
      setDrawerStatus(null);
      return;
    }
    setExpandedLockId(lock.lockId);
    setDrawerTab("withdraw");
    setDrawerStatus(null);
    setWdAmount(formatUnits(BigInt(lock.remainingAmount), lock.tokenDecimals ?? 18));
    if (address && !wdRecipient) {
      setWdRecipient(address);
    }
    const baseTime = Math.max(nowSec, lock.unlockTime);
    setExtDatetime(toDatetimeLocalValue(baseTime + 30 * 86400));
    setStagedNewKeyset(null);
  }

  async function handleGenerateStagedRotationKeyset() {
    const selectedHeight = rotateHeight;
    const total = 1 << selectedHeight;
    setGeneratingRotationKeyset(true);
    setRotationGenProgress({ done: 0, total });
    setDrawerStatus(null);
    try {
      const ks = await generateWotsKeysetAsync(selectedHeight, {
        chunkSize: 4,
        onProgress: (done, count) => setRotationGenProgress({ done, total: count }),
      });
      const rec = createKeysetRecordFromKeyset(
        ks,
        `Rotated Locker WOTS+ Keyset (h=${selectedHeight} · ${total} keys)`
      );
      downloadKeysetJson(rec);
      setStagedNewKeyset(rec);
      setDrawerStatus({
        ok: true,
        msg: `Generated & downloaded new h=${selectedHeight} (${total}-leaf) keyset backup (Root: ${truncateHex(
          rec.merkleRoot,
          10,
          8
        )}). Submit Rotate Keyset below to activate it on-chain.`,
      });
    } catch (err) {
      setDrawerStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "Failed to generate rotation keyset",
      });
    } finally {
      setGeneratingRotationKeyset(false);
      setRotationGenProgress(null);
    }
  }

  async function handleCopyRoot(lockId: string, root: string) {
    try {
      await navigator.clipboard.writeText(root);
      setCopiedRootId(lockId);
      window.setTimeout(() => setCopiedRootId(null), 1500);
    } catch {
      // Clipboard blocked
    }
  }

  async function handleWithdrawWithWots(lock: LiveLockItem) {
    setDrawerStatus(null);
    if (!isConnected) {
      setDrawerStatus({
        ok: false,
        msg: "Connect any Elysium (99901) wallet to relay this WOTS+ transaction.",
      });
      return;
    }
    if (wrongNetwork) {
      setDrawerStatus({ ok: false, msg: "Switch wallet to Elysium (Chain ID 99901)." });
      return;
    }
    if (!keysetRecord || keysetRecord.merkleRoot.toLowerCase() !== lock.merkleRoot.toLowerCase()) {
      setDrawerStatus({
        ok: false,
        msg: "Loaded local WOTS+ keyset does not match this lock's Merkle root. Import the matching backup JSON first.",
      });
      return;
    }
    if (nowSec < lock.unlockTime) {
      setDrawerStatus({
        ok: false,
        msg: `Lock #${lock.lockId} is still timelocked until ${formatUtcTimestamp(lock.unlockTime)}.`,
      });
      return;
    }

    const recipient = wdRecipient.trim();
    if (!isAddress(recipient)) {
      setDrawerStatus({ ok: false, msg: "Enter a valid EVM recipient address." });
      return;
    }

    const decimals = lock.tokenDecimals ?? 18;
    let amountWei: bigint;
    try {
      amountWei = parseUnits(wdAmount.trim() || "0", decimals);
    } catch {
      setDrawerStatus({ ok: false, msg: "Invalid withdrawal amount." });
      return;
    }
    const remaining = BigInt(lock.remainingAmount);
    if (amountWei <= 0n || amountWei > remaining) {
      setDrawerStatus({
        ok: false,
        msg: `Withdrawal amount must be > 0 and <= remaining balance (${formatTokenAmount(
          remaining,
          decimals
        )}).`,
      });
      return;
    }

    const leafIndex = findNextUnusedLeafForLock(
      keysetRecord,
      lock.usedLeafBitmap,
      lock.treeHeight
    );
    if (leafIndex === null) {
      setDrawerStatus({
        ok: false,
        msg: "No unused WOTS+ leaves remain in this keyset.",
      });
      return;
    }

    setDrawerSubmitting(true);
    try {
      const digest = computeLockerUnlockDigest({
        chainId: ELYSIUM_CHAIN_ID,
        lockerAddress: config.lockerAddress,
        lockId: BigInt(lock.lockId),
        token: lock.token as Address,
        recipient: recipient as Address,
        amount: amountWei,
        leafIndex,
      });

      const hydrated = hydrateKeyset(keysetRecord);
      const proof = signWotsDigest(hydrated, leafIndex, digest);
      const check = verifyWotsProof(digest, hydrated.pubSeed, lock.merkleRoot as Hex, proof);
      if (!check.valid) {
        throw new Error("Local WOTS+ proof verification failed before broadcast.");
      }

      const txHash = await writeContractAsync({
        chainId: ELYSIUM_CHAIN_ID,
        address: config.lockerAddress,
        abi: QUANTUM_LOCKER_ABI,
        functionName: "withdrawWithWOTS",
        args: [
          BigInt(lock.lockId),
          recipient as Address,
          amountWei,
          BigInt(leafIndex),
          proof.signature as unknown as Sig67,
          [...proof.merklePath],
        ],
      });

      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash: txHash });
      }

      const updated = markLeafUsedInRecord(keysetRecord, leafIndex);
      onKeysetUpdated(updated);
      setDrawerStatus({
        ok: true,
        msg: `Withdrew ${wdAmount} ${lock.tokenSymbol ?? "tokens"} to ${truncateHex(
          recipient,
          8,
          6
        )} using WOTS+ leaf #${leafIndex}.`,
        txHash,
      });
      await loadLocks();
    } catch (err) {
      setDrawerStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "withdrawWithWOTS failed or rejected.",
      });
    } finally {
      setDrawerSubmitting(false);
    }
  }

  async function handleExtendWithWots(lock: LiveLockItem) {
    setDrawerStatus(null);
    if (!isConnected) {
      setDrawerStatus({
        ok: false,
        msg: "Connect any Elysium (99901) wallet to relay this WOTS+ transaction.",
      });
      return;
    }
    if (wrongNetwork) {
      setDrawerStatus({ ok: false, msg: "Switch wallet to Elysium (Chain ID 99901)." });
      return;
    }
    if (!keysetRecord || keysetRecord.merkleRoot.toLowerCase() !== lock.merkleRoot.toLowerCase()) {
      setDrawerStatus({
        ok: false,
        msg: "Loaded local WOTS+ keyset does not match this lock's Merkle root.",
      });
      return;
    }

    const ms = Date.parse(extDatetime);
    if (!Number.isFinite(ms)) {
      setDrawerStatus({ ok: false, msg: "Select a valid future unlock date/time." });
      return;
    }
    const newUnlockTime = Math.floor(ms / 1000);
    if (newUnlockTime <= lock.unlockTime) {
      setDrawerStatus({
        ok: false,
        msg: `New unlock time must be strictly greater than current unlock time (${formatUtcTimestamp(
          lock.unlockTime
        )}).`,
      });
      return;
    }

    const leafIndex = findNextUnusedLeafForLock(
      keysetRecord,
      lock.usedLeafBitmap,
      lock.treeHeight
    );
    if (leafIndex === null) {
      setDrawerStatus({ ok: false, msg: "No unused WOTS+ leaves remain in this keyset." });
      return;
    }

    setDrawerSubmitting(true);
    try {
      const digest = computeLockerExtendDigest({
        chainId: ELYSIUM_CHAIN_ID,
        lockerAddress: config.lockerAddress,
        lockId: BigInt(lock.lockId),
        newUnlockTime,
        leafIndex,
      });

      const hydrated = hydrateKeyset(keysetRecord);
      const proof = signWotsDigest(hydrated, leafIndex, digest);
      const check = verifyWotsProof(digest, hydrated.pubSeed, lock.merkleRoot as Hex, proof);
      if (!check.valid) {
        throw new Error("Local WOTS+ proof verification failed before broadcast.");
      }

      const txHash = await writeContractAsync({
        chainId: ELYSIUM_CHAIN_ID,
        address: config.lockerAddress,
        abi: QUANTUM_LOCKER_ABI,
        functionName: "extendUnlockWithWOTS",
        args: [
          BigInt(lock.lockId),
          BigInt(newUnlockTime),
          BigInt(leafIndex),
          proof.signature as unknown as Sig67,
          [...proof.merklePath],
        ],
      });

      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash: txHash });
      }

      const updated = markLeafUsedInRecord(keysetRecord, leafIndex);
      onKeysetUpdated(updated);
      setDrawerStatus({
        ok: true,
        msg: `Extended Lock #${lock.lockId} unlock timelock to ${formatUtcTimestamp(
          newUnlockTime
        )} using WOTS+ leaf #${leafIndex}.`,
        txHash,
      });
      await loadLocks();
    } catch (err) {
      setDrawerStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "extendUnlockWithWOTS failed or rejected.",
      });
    } finally {
      setDrawerSubmitting(false);
    }
  }

  async function handleRotateKeysetWithWots(lock: LiveLockItem) {
    setDrawerStatus(null);
    if (!isConnected) {
      setDrawerStatus({
        ok: false,
        msg: "Connect any Elysium (99901) wallet to relay this WOTS+ transaction.",
      });
      return;
    }
    if (wrongNetwork) {
      setDrawerStatus({ ok: false, msg: "Switch wallet to Elysium (Chain ID 99901)." });
      return;
    }
    if (!keysetRecord || keysetRecord.merkleRoot.toLowerCase() !== lock.merkleRoot.toLowerCase()) {
      setDrawerStatus({
        ok: false,
        msg: "Loaded local WOTS+ keyset does not match this lock's current Merkle root.",
      });
      return;
    }

    let nextRoot: Hex;
    let nextPubSeed: Hex;
    let nextHeight: number;

    if (rotateMode === "generate") {
      if (!stagedNewKeyset) {
        setDrawerStatus({
          ok: false,
          msg: "Click 'Generate & Download New Keyset' first so you have a backup before rotating on-chain.",
        });
        return;
      }
      nextRoot = stagedNewKeyset.merkleRoot;
      nextPubSeed = stagedNewKeyset.pubSeed;
      nextHeight = stagedNewKeyset.treeHeight;
    } else {
      const r = customNewRoot.trim();
      const s = customNewPubSeed.trim();
      if (!isHex(r) || r.length !== 66 || r.toLowerCase() === ZERO_BYTES32) {
        setDrawerStatus({ ok: false, msg: "Enter a valid non-zero 32-byte newMerkleRoot." });
        return;
      }
      if (!isHex(s) || s.length !== 66) {
        setDrawerStatus({ ok: false, msg: "Enter a valid 32-byte newPubSeed." });
        return;
      }
      if (!Number.isInteger(customNewHeight) || customNewHeight < 1 || customNewHeight > 8) {
        setDrawerStatus({ ok: false, msg: "Tree height must be between 1 and 8." });
        return;
      }
      nextRoot = r as Hex;
      nextPubSeed = s as Hex;
      nextHeight = customNewHeight;
    }

    const leafIndex = findNextUnusedLeafForLock(
      keysetRecord,
      lock.usedLeafBitmap,
      lock.treeHeight
    );
    if (leafIndex === null) {
      setDrawerStatus({ ok: false, msg: "No unused WOTS+ leaves remain in the current keyset." });
      return;
    }

    setDrawerSubmitting(true);
    try {
      const digest = computeLockerRotateDigest({
        chainId: ELYSIUM_CHAIN_ID,
        lockerAddress: config.lockerAddress,
        lockId: BigInt(lock.lockId),
        newMerkleRoot: nextRoot,
        newPubSeed: nextPubSeed,
        newTreeHeight: nextHeight,
        leafIndex,
      });

      const hydrated = hydrateKeyset(keysetRecord);
      const proof = signWotsDigest(hydrated, leafIndex, digest);
      const check = verifyWotsProof(digest, hydrated.pubSeed, lock.merkleRoot as Hex, proof);
      if (!check.valid) {
        throw new Error("Local WOTS+ proof verification failed before broadcast.");
      }

      const txHash = await writeContractAsync({
        chainId: ELYSIUM_CHAIN_ID,
        address: config.lockerAddress,
        abi: QUANTUM_LOCKER_ABI,
        functionName: "rotateKeysetWithWOTS",
        args: [
          BigInt(lock.lockId),
          nextRoot,
          nextPubSeed,
          nextHeight,
          BigInt(leafIndex),
          proof.signature as unknown as Sig67,
          [...proof.merklePath],
        ],
      });

      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash: txHash });
      }

      if (rotateMode === "generate" && stagedNewKeyset) {
        saveStoredKeysetRecord(stagedNewKeyset);
        onKeysetUpdated(stagedNewKeyset);
        setStagedNewKeyset(null);
      } else {
        const updated = markLeafUsedInRecord(keysetRecord, leafIndex);
        onKeysetUpdated(updated);
      }

      setDrawerStatus({
        ok: true,
        msg: `Rotated Lock #${lock.lockId} keyset to ${truncateHex(
          nextRoot,
          10,
          8
        )} (h=${nextHeight}, usedLeafBitmap reset to 0) via leaf #${leafIndex}.`,
        txHash,
      });
      await loadLocks();
    } catch (err) {
      setDrawerStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "rotateKeysetWithWOTS failed or rejected.",
      });
    } finally {
      setDrawerSubmitting(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      {/* =================================================================== */}
      {/* SECTION A — HARDEN ANY MONTRA / ELYSIUM TOKEN (1-TX PQ LOCK + PAIR) */}
      {/* =================================================================== */}
      <form className="terminal-panel" onSubmit={handleCreateLock}>
        <div className="panel-heading">
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <Shield size={15} style={{ color: "var(--emerald)" }} />
            <h2 className="panel-title">
              Section A — Harden Any Montra / Elysium Token (1-Tx PQ Lock + Auto-Pair)
            </h2>
          </div>
          <a
            href={explorerAddressUrl(config.lockerAddress)}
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
            <span>Locker: {truncateHex(config.lockerAddress, 8, 6)}</span>
            <ExternalLink size={11} />
          </a>
        </div>

        <div className="terminal-grid-2">
          {/* LEFT COLUMN: TOKEN + AMOUNT + LABEL + TIMELOCK */}
          <div>
            {/* TOKEN CA + PRESET CHIPS */}
            <div className="field-group">
              <label className="field-label" htmlFor="locker-token-ca">
                <span>1. ERC-20 Token CA (Montra / Elysium)</span>
                <span className="field-hint">
                  {tokenMeta.loading
                    ? "Reading on-chain..."
                    : tokenMeta.symbol
                    ? `${tokenMeta.symbol} · ${tokenMeta.decimals}d`
                    : tokenValid
                    ? `Custom ERC-20 · ${tokenMeta.decimals}d`
                    : "Paste any ERC-20 CA"}
                </span>
              </label>

              <div className="preset-row">
                {LOCKER_TOKEN_PRESETS.map((t) => (
                  <button
                    key={`locker-preset-${t.symbol}`}
                    type="button"
                    className="preset-chip"
                    data-active={trimmedToken.toLowerCase() === t.address.toLowerCase()}
                    onClick={() => {
                      setTokenInput(t.address);
                      setCreateStatus(null);
                    }}
                  >
                    {t.symbol}
                  </button>
                ))}
              </div>

              <input
                id="locker-token-ca"
                className="field-input"
                value={tokenInput}
                onChange={(e) => {
                  setTokenInput(e.target.value);
                  setCreateStatus(null);
                }}
                placeholder="0x... Paste any Montra or Elysium ERC-20 address"
                spellCheck={false}
                autoComplete="off"
              />

              {tokenValid && (
                <div className="locker-token-telemetry">
                  <span>
                    TOKEN:{" "}
                    <strong style={{ color: "var(--cyan)" }}>
                      {tokenMeta.symbol ?? truncateHex(trimmedToken, 6, 4)}
                    </strong>{" "}
                    ({tokenMeta.decimals} dec)
                  </span>
                  <span>
                    BALANCE:{" "}
                    <strong>
                      {isConnected
                        ? tokenMeta.balance !== null
                          ? formatTokenAmount(tokenMeta.balance, tokenMeta.decimals)
                          : tokenMeta.loading
                          ? "..."
                          : "0"
                        : "Connect wallet"}
                    </strong>
                  </span>
                  <span>
                    ALLOWANCE:{" "}
                    <strong>
                      {isConnected
                        ? tokenMeta.allowance !== null
                          ? formatTokenAmount(tokenMeta.allowance, tokenMeta.decimals)
                          : tokenMeta.loading
                          ? "..."
                          : "0"
                        : "—"}
                    </strong>
                  </span>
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
                </div>
              )}

              {tokenMeta.error && (
                <div className="status-box status-box--err">{tokenMeta.error}</div>
              )}
            </div>

            {/* LOCK AMOUNT + LABEL */}
            <div className="field-row-2">
              <div className="field-group">
                <label className="field-label" htmlFor="locker-amount">
                  <span>2. Lock Amount</span>
                  {tokenMeta.balance !== null && tokenMeta.balance > 0n && (
                    <button
                      type="button"
                      className="locker-max-btn"
                      onClick={() =>
                        setLockAmount(formatUnits(tokenMeta.balance!, tokenMeta.decimals))
                      }
                    >
                      MAX
                    </button>
                  )}
                </label>
                <input
                  id="locker-amount"
                  className="field-input"
                  value={lockAmount}
                  onChange={(e) => {
                    setLockAmount(e.target.value);
                    setCreateStatus(null);
                  }}
                  placeholder={`0.0 ${tokenMeta.symbol ?? "TOKEN"}`}
                  inputMode="decimal"
                />
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="locker-label">
                  <span>3. Lock Label</span>
                  <span
                    className="field-hint"
                    style={{ color: labelValid ? undefined : "var(--danger)" }}
                  >
                    {labelBytes} / 64 bytes
                  </span>
                </label>
                <input
                  id="locker-label"
                  className="field-input"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Montra Team Treasury"
                  maxLength={64}
                />
              </div>
            </div>

            {/* UNLOCK TIMELOCK SELECTOR */}
            <div className="field-group">
              <div className="field-label">
                <span>4. Unlock Timelock</span>
                <span className="field-hint">{formatUtcTimestamp(computedUnlockTime)}</span>
              </div>

              <div className="preset-row">
                {TIMELOCK_PRESETS.map((p) => (
                  <button
                    key={p.key}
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
                    setCustomUnlockDate(toDatetimeLocalValue(computedUnlockTime));
                  }}
                >
                  Custom
                </button>
              </div>

              {timelockPreset === "custom" && (
                <input
                  type="datetime-local"
                  className="field-input"
                  value={customUnlockDate}
                  onChange={(e) => setCustomUnlockDate(e.target.value)}
                />
              )}
            </div>

            {/* AUTO-REGISTER QUOTE PAIR SELECTOR */}
            <div className="field-group" style={{ marginBottom: 0 }}>
              <div className="field-label">
                <span>5. Auto-Register Quote Pair (1-Tx)</span>
                <span className="field-hint">
                  {selectedAutoPair?.skippedSameToken
                    ? "Skipped (same as base token)"
                    : selectedAutoPair
                    ? `${tokenMeta.symbol ?? "TOKEN"} / ${selectedAutoPair.label}`
                    : "Skip router pair registration"}
                </span>
              </div>

              <div className="preset-row" style={{ marginBottom: "6px" }}>
                {AUTO_PAIR_OPTIONS.map((opt) => (
                  <button
                    key={`autopair-${opt.key}`}
                    type="button"
                    className="preset-chip"
                    data-active={autoPairOption === opt.key}
                    onClick={() => setAutoPairOption(opt.key)}
                  >
                    {opt.key === "SKIP" ? "Skip" : `Pair w/ ${opt.label}`}
                  </button>
                ))}
              </div>

              {previewPairId && (
                <div className="status-box" style={{ marginTop: "4px" }}>
                  Deterministic Pair ID: {truncateHex(previewPairId, 14, 10)} (auto-registered on
                  QuantumDexRouter if not already live)
                </div>
              )}
            </div>
          </div>

          {/* RIGHT COLUMN: WOTS+ AUTHORITY BINDING + 2-STEP SUBMIT FLOW */}
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div className="status-box" style={{ marginTop: 0 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  marginBottom: "8px",
                }}
              >
                <span style={{ color: "var(--cyan)", fontWeight: 600 }}>
                  6. WOTS+ POST-QUANTUM AUTHORITY BINDING
                </span>
                <span
                  style={{
                    fontSize: "10px",
                    color: keysetRecord ? "var(--emerald)" : "var(--amber)",
                  }}
                >
                  {keysetRecord
                    ? `ACTIVE · h=${keysetRecord.treeHeight} (${1 << keysetRecord.treeHeight} LEAVES)`
                    : "NO KEYSET LOADED"}
                </span>
              </div>

              {keysetRecord ? (
                <>
                  <div style={{ marginBottom: "4px" }}>
                    <span style={{ color: "var(--stage-slate)" }}>Merkle Root: </span>
                    <span>{keysetRecord.merkleRoot}</span>
                  </div>
                  <div style={{ marginBottom: "4px" }}>
                    <span style={{ color: "var(--stage-slate)" }}>PubSeed: </span>
                    <span>{keysetRecord.pubSeed}</span>
                  </div>
                  <div style={{ color: "var(--stage-slate)", marginBottom: "10px" }}>
                    Tree Height: {keysetRecord.treeHeight} ({1 << keysetRecord.treeHeight} one-time
                    signatures · {keysetRecord.usedLeaves.length} locally marked used)
                  </div>
                </>
              ) : (
                <div style={{ color: "#c2c8d0", marginBottom: "10px" }}>
                  No browser WOTS+ keyset is loaded yet. Select a keyset depth (64, 128, or 256
                  keys) and generate &amp; download a fresh post-quantum keyset in 1 click, or
                  import an existing backup JSON. Tokens locked here can <strong>only</strong> be
                  withdrawn, extended, or rotated with this WOTS+ Merkle tree — zero ECDSA custody.
                </div>
              )}

              {/* COMPACT KEYSET DEPTH SELECTOR */}
              <div style={{ marginBottom: "10px" }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    fontSize: "10px",
                    color: "var(--stage-slate)",
                    marginBottom: "6px",
                  }}
                >
                  <span>KEYSET DEPTH (ON-CHAIN UINT256 BITMAP)</span>
                  <span>
                    h={lockerTreeHeight} · {1 << lockerTreeHeight} leaves
                  </span>
                </div>
                <div className="preset-row" style={{ marginBottom: 0 }}>
                  {KEYSET_DEPTH_OPTIONS.map((opt) => (
                    <button
                      key={`locker-depth-${opt.treeHeight}`}
                      type="button"
                      className="preset-chip"
                      data-active={lockerTreeHeight === opt.treeHeight}
                      disabled={generatingKeyset}
                      onClick={() => setLockerTreeHeight(opt.treeHeight)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {generatingKeyset && keysetGenProgress && (
                <div style={{ marginBottom: "10px" }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontSize: "10.5px",
                      color: "var(--cyan)",
                    }}
                  >
                    <span>Deriving {keysetGenProgress.total}-leaf WOTS+ tree...</span>
                    <span>
                      {keysetGenProgress.done} / {keysetGenProgress.total} (
                      {Math.round(
                        (keysetGenProgress.done / Math.max(1, keysetGenProgress.total)) * 100
                      )}
                      %)
                    </span>
                  </div>
                  <div className="progress-track" style={{ marginBottom: 0 }}>
                    <div
                      className="progress-fill"
                      style={{
                        width: `${Math.round(
                          (keysetGenProgress.done / Math.max(1, keysetGenProgress.total)) * 100
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                <button
                  type="button"
                  className="btn-terminal"
                  onClick={() => void handleGenerateAndDownloadKeyset()}
                  disabled={generatingKeyset}
                >
                  <KeyRound size={13} />
                  <span>
                    {generatingKeyset && keysetGenProgress
                      ? `Deriving ${keysetGenProgress.done}/${keysetGenProgress.total} Leaves...`
                      : keysetRecord
                      ? `Generate & Download ${1 << lockerTreeHeight}-Key Keyset`
                      : `Generate & Download ${1 << lockerTreeHeight}-Key WOTS+ Keyset`}
                  </span>
                </button>

                {keysetRecord && (
                  <button
                    type="button"
                    className="btn-terminal btn-terminal--ghost"
                    onClick={() => downloadKeysetJson(keysetRecord)}
                  >
                    <Download size={13} />
                    <span>Download Backup</span>
                  </button>
                )}

                <label
                  className="btn-terminal btn-terminal--ghost"
                  style={{ cursor: "pointer" }}
                >
                  <Upload size={13} />
                  <span>Import JSON</span>
                  <input
                    type="file"
                    accept="application/json"
                    onChange={handleImportKeysetFile}
                    style={{ display: "none" }}
                  />
                </label>
              </div>

              {keysetNotice && (
                <div
                  className={`status-box ${
                    keysetNotice.ok ? "status-box--ok" : "status-box--err"
                  }`}
                >
                  {keysetNotice.msg}
                </div>
              )}
            </div>

            {/* 2-STEP ON-CHAIN EXECUTION */}
            <div className="status-box" style={{ marginTop: 0 }}>
              <div
                style={{
                  color: "var(--stage-chalk)",
                  fontWeight: 600,
                  marginBottom: "8px",
                }}
              >
                7. ON-CHAIN EXECUTION (ELYSIUM {ELYSIUM_CHAIN_ID})
              </div>
              <div style={{ color: "var(--stage-slate)", marginBottom: "10px" }}>
                Locks existing ERC-20 tokens directly inside <code>QuantumTokenLocker</code>{" "}
                (never mints). Supports fee-on-transfer &amp; non-standard ERC-20s via
                balance-delta accounting.
              </div>

              {insufficientBalance && (
                <div className="status-box status-box--err" style={{ marginBottom: "10px" }}>
                  Insufficient wallet balance ({formatTokenAmount(tokenMeta.balance!, tokenMeta.decimals)}{" "}
                  {tokenMeta.symbol ?? "tokens"} available).
                </div>
              )}

              <div style={{ display: "flex", flexWrap: "wrap", gap: "10px" }}>
                {/* STEP 1: APPROVE */}
                {needsApproval ? (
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
                      {approving
                        ? "1. Approving..."
                        : `1. Approve ${tokenMeta.symbol ?? "Token"}`}
                    </span>
                  </button>
                ) : (
                  <div className="locker-step-done">
                    <Check size={13} />
                    <span>
                      {parsedAmount
                        ? `1. Allowance Ready (${tokenMeta.symbol ?? "Token"})`
                        : "1. Enter Amount to Check Allowance"}
                    </span>
                  </div>
                )}

                {/* STEP 2: LOCK & REGISTER PAIR */}
                <button
                  type="submit"
                  className="btn-terminal btn-terminal--emerald"
                  disabled={
                    locking ||
                    !isConnected ||
                    wrongNetwork ||
                    !tokenValid ||
                    !parsedAmount ||
                    !labelValid ||
                    !keysetRecord ||
                    needsApproval ||
                    insufficientBalance
                  }
                  style={{ flex: 1, minWidth: "210px" }}
                >
                  <Lock size={14} />
                  <span>
                    {locking
                      ? "2. Broadcasting createLock()..."
                      : previewPairId
                      ? "2. Lock & Register Pair On-Chain"
                      : "2. Lock Tokens On-Chain"}
                  </span>
                </button>
              </div>

              {!isConnected && (
                <div style={{ color: "var(--amber)", marginTop: "8px", fontSize: "10.5px" }}>
                  Connect your Elysium (99901) wallet in the top bar to approve and lock tokens.
                </div>
              )}
              {wrongNetwork && (
                <div style={{ color: "var(--amber)", marginTop: "8px", fontSize: "10.5px" }}>
                  Wallet is on chain {walletChainId}. Click &ldquo;Switch to Elysium (99901)&rdquo; in
                  the top bar.
                </div>
              )}
            </div>

            {createStatus && (
              <div
                className={`status-box ${
                  createStatus.ok ? "status-box--ok" : "status-box--err"
                }`}
                style={{ marginTop: 0 }}
              >
                <div>{createStatus.msg}</div>
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "12px",
                    marginTop: "6px",
                  }}
                >
                  {createStatus.txHash && (
                    <a
                      href={explorerTxUrl(createStatus.txHash)}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "4px",
                        textDecoration: "underline",
                      }}
                    >
                      <span>Blockscout Tx: {truncateHex(createStatus.txHash, 10, 8)}</span>
                      <ExternalLink size={11} />
                    </a>
                  )}
                  {createStatus.lockId !== undefined && (
                    <span>
                      <strong>Lock ID:</strong> #{createStatus.lockId}
                    </span>
                  )}
                  {createStatus.pairId && (
                    <span>
                      <strong>Pair ID:</strong> {truncateHex(createStatus.pairId, 12, 8)}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </form>

      {/* =================================================================== */}
      {/* SECTION B — LIVE ON-CHAIN PQ LOCKS DIRECTORY & WOTS+ ACTIONS        */}
      {/* =================================================================== */}
      <div className="terminal-panel">
        <div className="panel-heading" style={{ flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <Lock size={15} style={{ color: "var(--cyan)" }} />
            <h2 className="panel-title">
              Section B — Live On-Chain Post-Quantum Locks Directory ({locksData?.lockCount ?? 0})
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
                placeholder="Filter by token CA, ticker, or #lockId..."
              />
            </div>

            <button
              type="button"
              className="btn-terminal btn-terminal--ghost"
              onClick={loadLocks}
              disabled={loadingLocks}
            >
              <RefreshCw size={12} />
              <span>{loadingLocks ? "Syncing..." : "Refresh"}</span>
            </button>
          </div>
        </div>

        {locksData?.rpcError && (
          <div className="status-box status-box--err" style={{ marginBottom: "12px" }}>
            RPC Error reading QuantumTokenLocker: {locksData.rpcError}
          </div>
        )}

        {loadingLocks && !locksData ? (
          <div className="status-box">
            Reading live lock positions from QuantumTokenLocker ({config.lockerAddress}) on Elysium{" "}
            {ELYSIUM_CHAIN_ID}...
          </div>
        ) : (locksData?.lockCount ?? 0) === 0 ? (
          <div className="status-box" style={{ padding: "18px 16px" }}>
            <div style={{ color: "var(--cyan)", fontWeight: 600, marginBottom: "6px" }}>
              0 POST-QUANTUM LOCKS ON-CHAIN YET
            </div>
            <div style={{ color: "#c2c8d0", lineHeight: 1.6 }}>
              <code>QuantumTokenLocker</code> is live and verified on Elysium ({ELYSIUM_CHAIN_ID}) at{" "}
              <a
                href={explorerAddressUrl(config.lockerAddress)}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: "var(--emerald)", textDecoration: "underline" }}
              >
                {config.lockerAddress}
              </a>
              . Be the first to harden a Montra or Elysium ERC-20 treasury under a WOTS+ Merkle
              root using Section A above — optionally auto-registering its quote pair on{" "}
              <code>QuantumDexRouter</code> in the same transaction.
            </div>
          </div>
        ) : filteredLocks.length === 0 ? (
          <div className="status-box">
            No locks match filter &ldquo;{filterQuery}&rdquo;. Clear the search box to view all{" "}
            {locksData?.lockCount ?? 0} on-chain locks.
          </div>
        ) : (
          <div className="locker-list">
            {filteredLocks.map((lock) => {
              const decimals = lock.tokenDecimals ?? 18;
              const remainingBn = BigInt(lock.remainingAmount);
              const initialBn = BigInt(lock.initialAmount);
              const pctRemaining =
                initialBn > 0n ? Number((remainingBn * 100n) / initialBn) : 0;
              const isWithdrawn = remainingBn === 0n;
              const isUnlockable = !isWithdrawn && nowSec >= lock.unlockTime;
              const keysetMatches = Boolean(
                keysetRecord &&
                  keysetRecord.merkleRoot.toLowerCase() === lock.merkleRoot.toLowerCase()
              );
              const nextLeaf =
                keysetRecord && keysetMatches
                  ? findNextUnusedLeafForLock(keysetRecord, lock.usedLeafBitmap, lock.treeHeight)
                  : null;
              const isExpanded = expandedLockId === lock.lockId;

              return (
                <div
                  key={lock.lockId}
                  className="locker-card"
                  data-expanded={isExpanded}
                >
                  {/* CARD TOP SUMMARY */}
                  <div className="locker-card-top">
                    <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                      <span className="locker-id-badge">LOCK #{lock.lockId}</span>
                      <span className="locker-token-ticker">
                        {lock.tokenSymbol ?? truncateHex(lock.token, 6, 4)}
                      </span>
                      <a
                        href={explorerAddressUrl(lock.token)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="locker-ca-link"
                        title={lock.token}
                      >
                        <span>{truncateHex(lock.token, 8, 6)}</span>
                        <ExternalLink size={10} />
                      </a>
                      {lock.label && (
                        <span className="locker-label-pill">{lock.label}</span>
                      )}
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                      <span
                        className="locker-status-pill"
                        data-state={
                          isWithdrawn
                            ? "withdrawn"
                            : isUnlockable
                            ? "unlockable"
                            : "locked"
                        }
                      >
                        {isWithdrawn ? (
                          "FULLY WITHDRAWN"
                        ) : isUnlockable ? (
                          <>
                            <Unlock size={11} />
                            <span>UNLOCKABLE</span>
                          </>
                        ) : (
                          <>
                            <Clock size={11} />
                            <span>LOCKED · {formatCountdown(lock.unlockTime, nowSec)}</span>
                          </>
                        )}
                      </span>

                      <button
                        type="button"
                        className={`btn-terminal ${
                          isExpanded ? "" : "btn-terminal--ghost"
                        }`}
                        style={{ padding: "5px 10px", fontSize: "11px" }}
                        onClick={() => openLockDrawer(lock)}
                      >
                        <KeyRound size={12} />
                        <span>{isExpanded ? "Close Actions" : "WOTS+ Actions"}</span>
                      </button>
                    </div>
                  </div>

                  {/* CARD TELEMETRY GRID */}
                  <div className="locker-card-grid">
                    <div className="locker-metric">
                      <span className="locker-metric-label">REMAINING / INITIAL</span>
                      <span className="locker-metric-val">
                        <strong style={{ color: "var(--emerald)" }}>
                          {formatTokenAmount(lock.remainingAmount, decimals)}
                        </strong>{" "}
                        / {formatTokenAmount(lock.initialAmount, decimals)}{" "}
                        {lock.tokenSymbol ?? ""}
                      </span>
                      <div className="progress-track" style={{ margin: "5px 0 0", height: "5px" }}>
                        <div className="progress-fill" style={{ width: `${pctRemaining}%` }} />
                      </div>
                    </div>

                    <div className="locker-metric">
                      <span className="locker-metric-label">UNLOCK TIMESTAMP</span>
                      <span className="locker-metric-val">
                        {formatUtcTimestamp(lock.unlockTime)}
                      </span>
                      <span className="locker-metric-sub">
                        Created {formatUtcTimestamp(lock.createdAt)}
                      </span>
                    </div>

                    <div className="locker-metric">
                      <span className="locker-metric-label">WOTS+ MERKLE ROOT</span>
                      <span
                        className="locker-metric-val"
                        style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
                      >
                        <span>{truncateHex(lock.merkleRoot, 10, 8)}</span>
                        <button
                          type="button"
                          onClick={() => handleCopyRoot(lock.lockId, lock.merkleRoot)}
                          className="locker-icon-btn"
                          title="Copy full Merkle root"
                        >
                          {copiedRootId === lock.lockId ? (
                            <Check size={11} style={{ color: "var(--emerald)" }} />
                          ) : (
                            <Copy size={11} />
                          )}
                        </button>
                      </span>
                      <span
                        className="locker-metric-sub"
                        style={{
                          color: keysetMatches ? "var(--emerald)" : "var(--stage-slate)",
                        }}
                      >
                        {keysetMatches
                          ? `MATCHES LOCAL KEYSET (Next leaf #${nextLeaf ?? "NONE"})`
                          : "External keyset (import matching JSON to sign)"}
                      </span>
                    </div>

                    <div className="locker-metric">
                      <span className="locker-metric-label">USED LEAVES / DEPOSITOR</span>
                      <span className="locker-metric-val">
                        {lock.usedLeafCount} / {lock.maxLeaves} burned (h={lock.treeHeight})
                      </span>
                      <a
                        href={explorerAddressUrl(lock.depositor)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="locker-metric-sub"
                        style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
                      >
                        <span>By {truncateHex(lock.depositor, 6, 4)}</span>
                        <ArrowUpRight size={10} />
                      </a>
                    </div>
                  </div>

                  {/* EXPANDED WOTS+ ACTION DRAWER */}
                  {isExpanded && (
                    <div className="locker-drawer">
                      <div className="locker-relayer-banner">
                        <ShieldCheck size={14} style={{ flexShrink: 0, color: "var(--cyan)" }} />
                        <span>
                          <strong>Zero ECDSA Custody — Any Relayer Can Submit:</strong> Every
                          withdrawal, timelock extension, and keyset rotation is authorized
                          strictly by a single-use WOTS+ Merkle proof verified on-chain. Any fresh
                          wallet or relayer can submit the transaction; funds transfer strictly to
                          the WOTS+-signed recipient.
                        </span>
                      </div>

                      {!keysetMatches && (
                        <div className="status-box status-box--err" style={{ marginBottom: "12px" }}>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: "10px",
                              flexWrap: "wrap",
                            }}
                          >
                            <span>
                              Your active browser keyset does not match Lock #{lock.lockId}&apos;s
                              Merkle root (<code>{truncateHex(lock.merkleRoot, 10, 8)}</code>).
                              Import the backup JSON for this lock to sign WOTS+ actions.
                            </span>
                            <label
                              className="btn-terminal btn-terminal--ghost"
                              style={{ cursor: "pointer", padding: "5px 10px", fontSize: "11px" }}
                            >
                              <Upload size={12} />
                              <span>Import Matching Keyset JSON</span>
                              <input
                                type="file"
                                accept="application/json"
                                onChange={handleImportKeysetFile}
                                style={{ display: "none" }}
                              />
                            </label>
                          </div>
                        </div>
                      )}

                      {/* DRAWER ACTION SUB-TABS */}
                      <div className="preset-row" style={{ marginBottom: "12px" }}>
                        <button
                          type="button"
                          className="preset-chip"
                          data-active={drawerTab === "withdraw"}
                          onClick={() => {
                            setDrawerTab("withdraw");
                            setDrawerStatus(null);
                          }}
                        >
                          WOTS+ Withdraw
                        </button>
                        <button
                          type="button"
                          className="preset-chip"
                          data-active={drawerTab === "extend"}
                          onClick={() => {
                            setDrawerTab("extend");
                            setDrawerStatus(null);
                          }}
                        >
                          Extend Timelock
                        </button>
                        <button
                          type="button"
                          className="preset-chip"
                          data-active={drawerTab === "rotate"}
                          onClick={() => {
                            setDrawerTab("rotate");
                            setDrawerStatus(null);
                          }}
                        >
                          Rotate Keyset
                        </button>
                      </div>

                      {/* SUB-TAB 1: WOTS+ WITHDRAW */}
                      {drawerTab === "withdraw" && (
                        <div>
                          <div className="field-row-2">
                            <div className="field-group">
                              <label className="field-label" htmlFor={`wd-rec-${lock.lockId}`}>
                                <span>Recipient EVM Address</span>
                                <span className="field-hint">Bound inside unlockDigest</span>
                              </label>
                              <input
                                id={`wd-rec-${lock.lockId}`}
                                className="field-input"
                                value={wdRecipient}
                                onChange={(e) => setWdRecipient(e.target.value)}
                                placeholder="0x... Recipient address"
                                spellCheck={false}
                              />
                            </div>

                            <div className="field-group">
                              <label className="field-label" htmlFor={`wd-amt-${lock.lockId}`}>
                                <span>
                                  Withdraw Amount ({lock.tokenSymbol ?? "TOKEN"})
                                </span>
                                <button
                                  type="button"
                                  className="locker-max-btn"
                                  onClick={() =>
                                    setWdAmount(formatUnits(remainingBn, decimals))
                                  }
                                >
                                  MAX ({formatTokenAmount(remainingBn, decimals)})
                                </button>
                              </label>
                              <input
                                id={`wd-amt-${lock.lockId}`}
                                className="field-input"
                                value={wdAmount}
                                onChange={(e) => setWdAmount(e.target.value)}
                                placeholder="0.0"
                                inputMode="decimal"
                              />
                            </div>
                          </div>

                          {!isUnlockable && !isWithdrawn && (
                            <div
                              className="status-box"
                              style={{
                                marginBottom: "10px",
                                borderColor: "rgba(245, 185, 66, 0.5)",
                                color: "#f8d88a",
                              }}
                            >
                              Timelock active until {formatUtcTimestamp(lock.unlockTime)} (
                              {formatCountdown(lock.unlockTime, nowSec)} remaining). Withdrawals
                              revert on-chain until unlock time is reached.
                            </div>
                          )}

                          <button
                            type="button"
                            className="btn-terminal btn-terminal--emerald"
                            disabled={
                              drawerSubmitting ||
                              !keysetMatches ||
                              nextLeaf === null ||
                              !isUnlockable ||
                              isWithdrawn
                            }
                            onClick={() => handleWithdrawWithWots(lock)}
                          >
                            <Unlock size={13} />
                            <span>
                              {drawerSubmitting
                                ? "Signing WOTS+ Proof & Broadcasting..."
                                : `Sign Leaf #${nextLeaf ?? "?"} & Submit withdrawWithWOTS`}
                            </span>
                          </button>
                        </div>
                      )}

                      {/* SUB-TAB 2: EXTEND TIMELOCK */}
                      {drawerTab === "extend" && (
                        <div>
                          <div className="preset-row">
                            {[
                              { label: "+30d", sec: 30 * 86400 },
                              { label: "+90d", sec: 90 * 86400 },
                              { label: "+180d", sec: 180 * 86400 },
                              { label: "+365d", sec: 365 * 86400 },
                            ].map((opt) => (
                              <button
                                key={opt.label}
                                type="button"
                                className="preset-chip"
                                onClick={() => {
                                  const base = Math.max(nowSec, lock.unlockTime);
                                  setExtDatetime(toDatetimeLocalValue(base + opt.sec));
                                }}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>

                          <div className="field-group">
                            <label className="field-label" htmlFor={`ext-dt-${lock.lockId}`}>
                              <span>New Unlock Date/Time (Strictly Forward)</span>
                              <span className="field-hint">
                                Current: {formatUtcTimestamp(lock.unlockTime)}
                              </span>
                            </label>
                            <input
                              id={`ext-dt-${lock.lockId}`}
                              type="datetime-local"
                              className="field-input"
                              value={extDatetime}
                              onChange={(e) => setExtDatetime(e.target.value)}
                            />
                          </div>

                          <button
                            type="button"
                            className="btn-terminal"
                            disabled={drawerSubmitting || !keysetMatches || nextLeaf === null}
                            onClick={() => handleExtendWithWots(lock)}
                          >
                            <Clock size={13} />
                            <span>
                              {drawerSubmitting
                                ? "Signing WOTS+ Proof & Broadcasting..."
                                : `Sign Leaf #${nextLeaf ?? "?"} & Submit extendUnlockWithWOTS`}
                            </span>
                          </button>
                        </div>
                      )}

                      {/* SUB-TAB 3: ROTATE KEYSET */}
                      {drawerTab === "rotate" && (
                        <div>
                          <div className="preset-row">
                            <button
                              type="button"
                              className="preset-chip"
                              data-active={rotateMode === "generate"}
                              onClick={() => setRotateMode("generate")}
                            >
                              Generate New Local Keyset
                            </button>
                            <button
                              type="button"
                              className="preset-chip"
                              data-active={rotateMode === "custom"}
                              onClick={() => setRotateMode("custom")}
                            >
                              Enter Custom Root / PubSeed
                            </button>
                          </div>

                          {rotateMode === "generate" ? (
                            <div style={{ marginBottom: "12px" }}>
                              <div className="field-group" style={{ marginBottom: "10px" }}>
                                <div className="field-label">
                                  <span>New Keyset Depth</span>
                                  <span className="field-hint">
                                    h={rotateHeight} ({1 << rotateHeight} leaves)
                                  </span>
                                </div>
                                <div className="preset-row" style={{ marginBottom: 0 }}>
                                  {KEYSET_DEPTH_OPTIONS.map((opt) => (
                                    <button
                                      key={`rot-depth-${lock.lockId}-${opt.treeHeight}`}
                                      type="button"
                                      className="preset-chip"
                                      data-active={rotateHeight === opt.treeHeight}
                                      disabled={generatingRotationKeyset}
                                      onClick={() => {
                                        setRotateHeight(opt.treeHeight);
                                        setStagedNewKeyset(null);
                                      }}
                                    >
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              {generatingRotationKeyset && rotationGenProgress && (
                                <div style={{ marginBottom: "10px" }}>
                                  <div
                                    style={{
                                      display: "flex",
                                      justifyContent: "space-between",
                                      fontSize: "10.5px",
                                      color: "var(--cyan)",
                                    }}
                                  >
                                    <span>
                                      Deriving {rotationGenProgress.total}-leaf rotation tree...
                                    </span>
                                    <span>
                                      {rotationGenProgress.done} / {rotationGenProgress.total} (
                                      {Math.round(
                                        (rotationGenProgress.done /
                                          Math.max(1, rotationGenProgress.total)) *
                                          100
                                      )}
                                      %)
                                    </span>
                                  </div>
                                  <div className="progress-track" style={{ marginBottom: 0 }}>
                                    <div
                                      className="progress-fill"
                                      style={{
                                        width: `${Math.round(
                                          (rotationGenProgress.done /
                                            Math.max(1, rotationGenProgress.total)) *
                                            100
                                        )}%`,
                                      }}
                                    />
                                  </div>
                                </div>
                              )}

                              <button
                                type="button"
                                className="btn-terminal btn-terminal--ghost"
                                disabled={generatingRotationKeyset}
                                onClick={() => void handleGenerateStagedRotationKeyset()}
                              >
                                <Download size={13} />
                                <span>
                                  {generatingRotationKeyset && rotationGenProgress
                                    ? `Deriving ${rotationGenProgress.done}/${rotationGenProgress.total}...`
                                    : `Generate & Download ${1 << rotateHeight}-Key Backup`}
                                </span>
                              </button>

                              {stagedNewKeyset && (
                                <div className="status-box status-box--ok">
                                  <div>
                                    STAGED NEW ROOT: {stagedNewKeyset.merkleRoot}
                                  </div>
                                  <div>
                                    PUBSEED: {stagedNewKeyset.pubSeed} (h={stagedNewKeyset.treeHeight} ·{" "}
                                    {1 << stagedNewKeyset.treeHeight} leaves)
                                  </div>
                                </div>
                              )}
                            </div>
                          ) : (
                            <div>
                              <div className="field-group">
                                <label
                                  className="field-label"
                                  htmlFor={`rot-root-${lock.lockId}`}
                                >
                                  <span>New Merkle Root (bytes32)</span>
                                </label>
                                <input
                                  id={`rot-root-${lock.lockId}`}
                                  className="field-input"
                                  value={customNewRoot}
                                  onChange={(e) => setCustomNewRoot(e.target.value)}
                                  placeholder="0x..."
                                  spellCheck={false}
                                />
                              </div>
                              <div className="field-row-2">
                                <div className="field-group">
                                  <label
                                    className="field-label"
                                    htmlFor={`rot-seed-${lock.lockId}`}
                                  >
                                    <span>New PubSeed (bytes32)</span>
                                  </label>
                                  <input
                                    id={`rot-seed-${lock.lockId}`}
                                    className="field-input"
                                    value={customNewPubSeed}
                                    onChange={(e) => setCustomNewPubSeed(e.target.value)}
                                    placeholder="0x..."
                                    spellCheck={false}
                                  />
                                </div>
                                <div className="field-group">
                                  <label
                                    className="field-label"
                                    htmlFor={`rot-ch-${lock.lockId}`}
                                  >
                                    <span>New Tree Height (1..8)</span>
                                  </label>
                                  <input
                                    id={`rot-ch-${lock.lockId}`}
                                    type="number"
                                    min={1}
                                    max={8}
                                    className="field-input"
                                    value={customNewHeight}
                                    onChange={(e) => setCustomNewHeight(Number(e.target.value))}
                                  />
                                </div>
                              </div>
                            </div>
                          )}

                          <button
                            type="button"
                            className="btn-terminal"
                            disabled={
                              drawerSubmitting ||
                              !keysetMatches ||
                              nextLeaf === null ||
                              (rotateMode === "generate" && !stagedNewKeyset)
                            }
                            onClick={() => handleRotateKeysetWithWots(lock)}
                          >
                            <RotateCw size={13} />
                            <span>
                              {drawerSubmitting
                                ? "Signing WOTS+ Proof & Broadcasting..."
                                : `Sign Current Leaf #${nextLeaf ?? "?"} & Submit rotateKeysetWithWOTS`}
                            </span>
                          </button>
                        </div>
                      )}

                      {drawerStatus && (
                        <div
                          className={`status-box ${
                            drawerStatus.ok ? "status-box--ok" : "status-box--err"
                          }`}
                        >
                          <div>{drawerStatus.msg}</div>
                          {drawerStatus.txHash && (
                            <a
                              href={explorerTxUrl(drawerStatus.txHash)}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: "4px",
                                textDecoration: "underline",
                                marginTop: "4px",
                              }}
                            >
                              <span>
                                Blockscout Tx: {truncateHex(drawerStatus.txHash, 10, 8)}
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

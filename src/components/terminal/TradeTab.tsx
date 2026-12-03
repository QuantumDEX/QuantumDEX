"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  type Address,
  type Hex,
  formatUnits,
  isAddress,
  parseUnits,
} from "viem";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import {
  Check,
  Copy,
  KeyRound,
  Lock,
  RefreshCw,
  Send,
  ShieldCheck,
  Unlock,
  X,
  Zap,
} from "lucide-react";
import { QUANTUM_DEX_ROUTER_ABI } from "@/lib/abi";
import {
  CLIENT_TOKEN_MAP,
  CLIENT_TOKEN_PRESETS,
  ELYSIUM_CHAIN_ID,
  ERC20_APPROVE_ABI,
  explorerTxUrl,
  getPublicContractConfig,
  truncateHex,
} from "@/lib/web3";
import {
  computePairId,
  computeQuantumQuoteDigest,
  signWotsDigest,
  verifyWotsProof,
} from "@/lib/wots";
import {
  type StoredKeysetRecord,
  getNextUnusedLeaf,
  hydrateKeyset,
  markLeafUsedInRecord,
} from "@/lib/keysetStorage";
import {
  type SealedQuotePayload,
  buildPrivateDeskUrl,
  decryptSealedQuote,
  encryptSealedQuote,
  generateSealSecret,
  parseSealSecretFromHash,
} from "@/lib/sealedRfq";

interface ApiPair {
  pairId: string;
  baseToken: Address;
  quoteToken: Address;
  baseSymbol: string | null;
  quoteSymbol: string | null;
  totalFills: string;
}

interface ApiQuoteRecord {
  digest: Hex;
  pairId: Hex;
  quote: {
    maker: Address;
    keyEpoch: string;
    baseToken: Address;
    quoteToken: Address;
    makerSellsBase: boolean;
    baseAmount: string;
    quoteAmount: string;
    expiry: string;
    salt: string;
  };
  proof: {
    leafIndex: number;
    signature: Hex[];
    merklePath: Hex[];
  };
  pubSeed: Hex;
  expectedRoot: Hex;
  createdAt: number;
}

interface ApiSealedQuoteRecord {
  id: string;
  pairId: Hex;
  baseToken: Address;
  quoteToken: Address;
  commitment: Hex;
  salt: Hex;
  iv: string;
  ciphertext: string;
  expiry: string;
  status: "sealed" | "filled" | "cancelled";
  fillTxHash: Hex | null;
  createdAt: number;
}

interface UnlockedSealedQuote {
  envelope: ApiSealedQuoteRecord;
  payload: SealedQuotePayload;
  wotsValid: boolean;
  digestMatches: boolean;
}

interface CreatedSealedInvite {
  id: string;
  commitment: Hex;
  secret: string;
  inviteUrl: string;
  leafIndex: number;
  expirySec: string;
}

interface TradeTabProps {
  keysetRecord: StoredKeysetRecord | null;
  onKeysetUpdated: (next: StoredKeysetRecord) => void;
  onSwitchToVault: () => void;
}

const DEFAULT_PAIR_PRESETS: Array<{ label: string; base: Address; quote: Address }> = [
  {
    label: "WHYPE / USDC",
    base: CLIENT_TOKEN_PRESETS[0].address,
    quote: CLIENT_TOKEN_PRESETS[1].address,
  },
  {
    label: "kHYPE / WHYPE",
    base: CLIENT_TOKEN_PRESETS[2].address,
    quote: CLIENT_TOKEN_PRESETS[0].address,
  },
  {
    label: "kHYPE / USDC",
    base: CLIENT_TOKEN_PRESETS[2].address,
    quote: CLIENT_TOKEN_PRESETS[1].address,
  },
  {
    label: "MONTRA / WHYPE",
    base: CLIENT_TOKEN_PRESETS[3].address,
    quote: CLIENT_TOKEN_PRESETS[0].address,
  },
  {
    label: "MONTRA / USDC",
    base: CLIENT_TOKEN_PRESETS[3].address,
    quote: CLIENT_TOKEN_PRESETS[1].address,
  },
  {
    label: "QNTM / WHYPE",
    base: CLIENT_TOKEN_PRESETS[4].address,
    quote: CLIENT_TOKEN_PRESETS[0].address,
  },
  {
    label: "QNTM / USDC",
    base: CLIENT_TOKEN_PRESETS[4].address,
    quote: CLIENT_TOKEN_PRESETS[1].address,
  },
];

function tokenSymbol(addr: string): string {
  return CLIENT_TOKEN_MAP[addr.toLowerCase()]?.symbol ?? truncateHex(addr, 6, 4);
}

function tokenDecimals(addr: string): number {
  return CLIENT_TOKEN_MAP[addr.toLowerCase()]?.decimals ?? 18;
}

function formatExpiryCountdown(expirySecStr: string, nowMs: number): string {
  const diffSec = Number(expirySecStr) - Math.floor(nowMs / 1000);
  if (!Number.isFinite(diffSec) || diffSec <= 0) return "expired";
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

function extractSecretInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const hashIdx = trimmed.indexOf("#");
  if (hashIdx !== -1) {
    const parsed = parseSealSecretFromHash(trimmed.slice(hashIdx));
    if (parsed) return parsed;
  }
  if (trimmed.startsWith("key=")) {
    return decodeURIComponent(trimmed.slice(4)).trim();
  }
  return trimmed;
}

function resolveInviteOrigin(): string {
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      return window.location.origin;
    }
  }
  return "https://qntmdex.fun";
}

export function TradeTab({
  keysetRecord,
  onKeysetUpdated,
  onSwitchToVault,
}: TradeTabProps) {
  const searchParams = useSearchParams();
  const sealedParamId = searchParams.get("sealed")?.trim() || null;

  const { address, isConnected } = useAccount();
  const publicClient = usePublicClient({ chainId: ELYSIUM_CHAIN_ID });
  const { writeContractAsync } = useWriteContract();
  const config = getPublicContractConfig();

  const [mode, setMode] = useState<"book" | "post">("book");
  const [baseToken, setBaseToken] = useState<string>(DEFAULT_PAIR_PRESETS[0].base);
  const [quoteToken, setQuoteToken] = useState<string>(DEFAULT_PAIR_PRESETS[0].quote);
  const [onChainPairs, setOnChainPairs] = useState<ApiPair[]>([]);
  const [quotes, setQuotes] = useState<ApiQuoteRecord[]>([]);
  const [sealedQuotes, setSealedQuotes] = useState<ApiSealedQuoteRecord[]>([]);
  const [showSealedStrip, setShowSealedStrip] = useState<boolean>(true);
  const [storageMode, setStorageMode] = useState<string>("memory");
  const [loadingQuotes, setLoadingQuotes] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Fill state (shared by public quotes and unlocked sealed quotes)
  const [takerIntoVault, setTakerIntoVault] = useState(false);
  const [fillingDigest, setFillingDigest] = useState<string | null>(null);
  const [fillStatus, setFillStatus] = useState<{ ok: boolean; msg: string; tx?: string } | null>(null);

  // Post PQ Quote form state
  const [quotePrivacyMode, setQuotePrivacyMode] = useState<"public" | "sealed">("public");
  const [makerSellsBase, setMakerSellsBase] = useState(true);
  const [baseAmountInput, setBaseAmountInput] = useState("10");
  const [quoteAmountInput, setQuoteAmountInput] = useState("250");
  const [expiryMinutes, setExpiryMinutes] = useState("30");
  const [keyEpochInput, setKeyEpochInput] = useState("1");
  const [previewRouterAddr, setPreviewRouterAddr] = useState<string>(
    config.routerAddress ?? "0x1111111111111111111111111111111111111111"
  );
  const [posting, setPosting] = useState(false);
  const [postStatus, setPostStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [createdSealedInvite, setCreatedSealedInvite] =
    useState<CreatedSealedInvite | null>(null);
  const [copiedField, setCopiedField] = useState<"link" | "key" | null>(null);

  // Sealed Quote Unlock / Decryption Desk state
  const [activeSealedEnvelope, setActiveSealedEnvelope] =
    useState<ApiSealedQuoteRecord | null>(null);
  const [unlockKeyInput, setUnlockKeyInput] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlockedSealed, setUnlockedSealed] = useState<UnlockedSealedQuote | null>(
    null
  );

  // Refresh relative expiry countdowns every 30s
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const selectedPairId = useMemo(() => {
    if (!isAddress(baseToken) || !isAddress(quoteToken)) return null;
    if (baseToken.toLowerCase() === quoteToken.toLowerCase()) return null;
    return computePairId(baseToken, quoteToken);
  }, [baseToken, quoteToken]);

  const loadBook = useCallback(async () => {
    setLoadingQuotes(true);
    try {
      const [pRes, qRes, sRes] = await Promise.all([
        fetch("/api/pairs", { cache: "no-store" }),
        fetch(
          selectedPairId ? `/api/quotes?pairId=${selectedPairId}` : "/api/quotes",
          { cache: "no-store" }
        ),
        fetch(
          selectedPairId
            ? `/api/sealed-quotes?pairId=${selectedPairId}`
            : "/api/sealed-quotes",
          { cache: "no-store" }
        ),
      ]);
      if (pRes.ok) {
        const pJson = (await pRes.json()) as { pairs: ApiPair[] };
        setOnChainPairs(pJson.pairs ?? []);
      }
      if (qRes.ok) {
        const qJson = (await qRes.json()) as {
          quotes: ApiQuoteRecord[];
          storage: string;
        };
        setQuotes(qJson.quotes ?? []);
        setStorageMode(qJson.storage ?? "memory");
      }
      if (sRes.ok) {
        const sJson = (await sRes.json()) as {
          sealedQuotes: ApiSealedQuoteRecord[];
          storage: string;
        };
        setSealedQuotes(sJson.sealedQuotes ?? []);
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingQuotes(false);
    }
  }, [selectedPairId]);

  useEffect(() => {
    loadBook();
  }, [loadBook]);

  const decryptEnvelopeWithKey = useCallback(
    async (envelope: ApiSealedQuoteRecord, rawSecret: string) => {
      const secret = extractSecretInput(rawSecret);
      if (!secret) {
        setUnlockError("Paste the 256-bit private key or full #key= invite link.");
        return;
      }

      setUnlocking(true);
      setUnlockError(null);
      try {
        const payload = await decryptSealedQuote(
          {
            commitment: envelope.commitment,
            salt: envelope.salt,
            iv: envelope.iv,
            ciphertext: envelope.ciphertext,
          },
          secret
        );

        const recomputedDigest = computeQuantumQuoteDigest(
          ELYSIUM_CHAIN_ID,
          payload.routerAddress,
          {
            maker: payload.quote.maker,
            keyEpoch: BigInt(payload.quote.keyEpoch),
            baseToken: payload.quote.baseToken,
            quoteToken: payload.quote.quoteToken,
            makerSellsBase: payload.quote.makerSellsBase,
            baseAmount: BigInt(payload.quote.baseAmount),
            quoteAmount: BigInt(payload.quote.quoteAmount),
            expiry: BigInt(payload.quote.expiry),
            salt: BigInt(payload.quote.salt),
          }
        );

        const digestMatches =
          recomputedDigest.toLowerCase() === payload.digest.toLowerCase();
        const wotsCheck = verifyWotsProof(
          payload.digest,
          payload.pubSeed,
          payload.expectedRoot,
          payload.proof
        );

        setUnlockedSealed({
          envelope,
          payload,
          wotsValid: wotsCheck.valid,
          digestMatches,
        });
      } catch (err) {
        setUnlockedSealed(null);
        setUnlockError(
          err instanceof Error
            ? err.message
            : "Failed to decrypt sealed quote envelope"
        );
      } finally {
        setUnlocking(false);
      }
    },
    []
  );

  // Auto-load & decrypt when visiting /app?tab=trade&sealed=<id>#key=<secret>
  useEffect(() => {
    if (!sealedParamId) return;
    let cancelled = false;

    async function loadDeepLinkedSealedQuote() {
      setMode("book");
      setShowSealedStrip(true);
      setUnlockError(null);
      setUnlockedSealed(null);

      try {
        const res = await fetch(
          `/api/sealed-quotes/${encodeURIComponent(sealedParamId as string)}`,
          { cache: "no-store" }
        );
        const json = (await res.json()) as {
          sealedQuote?: ApiSealedQuoteRecord;
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok || !json.sealedQuote) {
          setUnlockError(
            json.error || `Sealed quote ${sealedParamId} was not found.`
          );
          return;
        }

        const env = json.sealedQuote;
        setActiveSealedEnvelope(env);
        setBaseToken(env.baseToken);
        setQuoteToken(env.quoteToken);

        const fragmentSecret =
          typeof window !== "undefined"
            ? parseSealSecretFromHash(window.location.hash)
            : null;

        if (fragmentSecret) {
          setUnlockKeyInput(fragmentSecret);
          await decryptEnvelopeWithKey(env, fragmentSecret);
        }
      } catch (err) {
        if (!cancelled) {
          setUnlockError(
            err instanceof Error
              ? err.message
              : "Failed to fetch sealed quote envelope"
          );
        }
      }
    }

    loadDeepLinkedSealedQuote();

    function handleHashChange() {
      if (typeof window === "undefined") return;
      const key = parseSealSecretFromHash(window.location.hash);
      if (key) {
        setUnlockKeyInput(key);
        setActiveSealedEnvelope((current) => {
          if (current) {
            void decryptEnvelopeWithKey(current, key);
          }
          return current;
        });
      }
    }

    window.addEventListener("hashchange", handleHashChange);
    return () => {
      cancelled = true;
      window.removeEventListener("hashchange", handleHashChange);
    };
  }, [sealedParamId, decryptEnvelopeWithKey]);

  async function handleFillQuote(
    item: ApiQuoteRecord,
    sealedIdToMarkFilled?: string
  ) {
    setFillStatus(null);
    if (!config.routerAddress) {
      setFillStatus({
        ok: false,
        msg: "Awaiting Elysium Broadcast: NEXT_PUBLIC_QUANTUM_ROUTER_ADDRESS is not configured yet.",
      });
      return;
    }
    if (!isConnected || !address) {
      setFillStatus({ ok: false, msg: "Connect an Elysium (99901) wallet first." });
      return;
    }

    setFillingDigest(item.digest);
    try {
      const payToken = item.quote.makerSellsBase
        ? item.quote.quoteToken
        : item.quote.baseToken;
      const payAmount = BigInt(
        item.quote.makerSellsBase ? item.quote.quoteAmount : item.quote.baseAmount
      );

      // Step 1: Approve ERC-20 spending if allowance is insufficient
      if (publicClient) {
        const currentAllowance = await publicClient.readContract({
          address: payToken,
          abi: ERC20_APPROVE_ABI,
          functionName: "allowance",
          args: [address, config.routerAddress],
        });
        if (currentAllowance < payAmount) {
          const approveTx = await writeContractAsync({
            chainId: ELYSIUM_CHAIN_ID,
            address: payToken,
            abi: ERC20_APPROVE_ABI,
            functionName: "approve",
            args: [config.routerAddress, payAmount],
          });
          await publicClient.waitForTransactionReceipt({ hash: approveTx });
        }
      }

      // Step 2: Execute QuantumDexRouter.fillQuantumQuote
      const signatureTuple = item.proof.signature as unknown as readonly [
        Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
        Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
        Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
        Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
        Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
        Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
        Hex, Hex, Hex, Hex, Hex, Hex, Hex
      ];

      const txHash = await writeContractAsync({
        chainId: ELYSIUM_CHAIN_ID,
        address: config.routerAddress,
        abi: QUANTUM_DEX_ROUTER_ABI,
        functionName: "fillQuantumQuote",
        args: [
          {
            maker: item.quote.maker,
            keyEpoch: BigInt(item.quote.keyEpoch),
            baseToken: item.quote.baseToken,
            quoteToken: item.quote.quoteToken,
            makerSellsBase: item.quote.makerSellsBase,
            baseAmount: BigInt(item.quote.baseAmount),
            quoteAmount: BigInt(item.quote.quoteAmount),
            expiry: BigInt(item.quote.expiry),
            salt: BigInt(item.quote.salt),
          },
          {
            leafIndex: item.proof.leafIndex,
            signature: signatureTuple,
            merklePath: item.proof.merklePath,
          },
          takerIntoVault,
        ],
      });

      // Wait for confirmation before marking a sealed quote filled on the backend
      if (sealedIdToMarkFilled) {
        if (publicClient) {
          await publicClient.waitForTransactionReceipt({ hash: txHash });
        }
        try {
          const patchRes = await fetch(
            `/api/sealed-quotes/${encodeURIComponent(sealedIdToMarkFilled)}`,
            {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ status: "filled", txHash }),
            }
          );
          if (patchRes.ok) {
            const patchJson = (await patchRes.json()) as {
              sealedQuote?: ApiSealedQuoteRecord;
            };
            if (patchJson.sealedQuote) {
              setActiveSealedEnvelope(patchJson.sealedQuote);
              setUnlockedSealed((prev) =>
                prev ? { ...prev, envelope: patchJson.sealedQuote! } : null
              );
            }
          }
        } catch {
          // On-chain fill already succeeded; backend status sync is non-fatal
        }
      }

      setFillStatus({
        ok: true,
        msg: sealedIdToMarkFilled
          ? `Sealed Private RFQ settled on Elysium via WOTS+ leaf #${item.proof.leafIndex}.`
          : `Quote settled on Elysium via WOTS+ leaf #${item.proof.leafIndex}.`,
        tx: txHash,
      });
      await loadBook();
    } catch (err) {
      setFillStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "Failed to settle quote",
      });
    } finally {
      setFillingDigest(null);
    }
  }

  async function handleCopy(text: string, field: "link" | "key") {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // Fallback ignored
    }
  }

  async function handlePostQuote(e: React.FormEvent) {
    e.preventDefault();
    setPostStatus(null);
    setCreatedSealedInvite(null);

    if (!keysetRecord) {
      setPostStatus({
        ok: false,
        msg: "Generate a browser WOTS+ keyset in the Quantum Vault tab before signing quotes.",
      });
      return;
    }

    const nextLeaf = getNextUnusedLeaf(keysetRecord);
    if (nextLeaf === null) {
      setPostStatus({
        ok: false,
        msg: "All WOTS+ leaves in this keyset have been consumed. Rotate to a fresh keyset in the Vault tab.",
      });
      return;
    }

    if (!isAddress(baseToken) || !isAddress(quoteToken)) {
      setPostStatus({ ok: false, msg: "Enter valid EVM addresses for Base and Quote tokens." });
      return;
    }
    if (baseToken.toLowerCase() === quoteToken.toLowerCase()) {
      setPostStatus({ ok: false, msg: "Base and Quote token addresses must be distinct." });
      return;
    }

    const effectiveRouter =
      config.routerAddress ?? (isAddress(previewRouterAddr) ? previewRouterAddr : null);
    if (!effectiveRouter) {
      setPostStatus({ ok: false, msg: "Valid router address is required to compute the quote digest." });
      return;
    }

    const makerAddress: Address =
      address ?? "0x00000000000000000000000000000000000a11ce";

    setPosting(true);
    try {
      const baseDec = tokenDecimals(baseToken);
      const quoteDec = tokenDecimals(quoteToken);
      const baseAmount = parseUnits(baseAmountInput.trim() || "0", baseDec);
      const quoteAmount = parseUnits(quoteAmountInput.trim() || "0", quoteDec);
      if (baseAmount <= 0n || quoteAmount <= 0n) {
        throw new Error("Base and quote amounts must be greater than zero.");
      }

      const expMin = Math.max(1, Number(expiryMinutes) || 30);
      const expiry = BigInt(Math.floor(Date.now() / 1000) + expMin * 60);
      const keyEpoch = BigInt(Math.max(1, Number(keyEpochInput) || 1));
      const salt = BigInt(Date.now()) * 1000n + BigInt(nextLeaf);

      const quoteData = {
        maker: makerAddress,
        keyEpoch,
        baseToken: baseToken as Address,
        quoteToken: quoteToken as Address,
        makerSellsBase,
        baseAmount,
        quoteAmount,
        expiry,
        salt,
      };

      const digest = computeQuantumQuoteDigest(
        ELYSIUM_CHAIN_ID,
        effectiveRouter,
        quoteData
      );
      const pairId = computePairId(quoteData.baseToken, quoteData.quoteToken);

      const hydrated = hydrateKeyset(keysetRecord);
      const proof = signWotsDigest(hydrated, nextLeaf, digest);
      const localCheck = verifyWotsProof(
        digest,
        hydrated.pubSeed,
        hydrated.merkleRoot,
        proof
      );
      if (!localCheck.valid) {
        throw new Error("Local WOTS+ proof self-check failed.");
      }

      if (quotePrivacyMode === "sealed") {
        // Pipeline #2: Sealed Private RFQ (pure Keccak256 + WebCrypto AES-256-GCM)
        const secret = generateSealSecret();
        const sealedPayload: SealedQuotePayload = {
          version: 1,
          digest,
          pairId,
          routerAddress: effectiveRouter,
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
            leafIndex: proof.leafIndex,
            signature: [...proof.signature],
            merklePath: [...proof.merklePath],
          },
          pubSeed: hydrated.pubSeed,
          expectedRoot: hydrated.merkleRoot,
        };

        const envelope = await encryptSealedQuote(sealedPayload, secret);

        // PRIVACY INVARIANT: Send ONLY opaque ciphertext + commitment + pairId + expiry
        const res = await fetch("/api/sealed-quotes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pairId,
            baseToken: quoteData.baseToken,
            quoteToken: quoteData.quoteToken,
            commitment: envelope.commitment,
            salt: envelope.salt,
            iv: envelope.iv,
            ciphertext: envelope.ciphertext,
            expiry: quoteData.expiry.toString(),
          }),
        });

        const json = (await res.json()) as {
          error?: string;
          ok?: boolean;
          sealedQuote?: ApiSealedQuoteRecord;
        };
        if (!res.ok || !json.sealedQuote) {
          throw new Error(
            json.error || `Server rejected sealed quote (HTTP ${res.status})`
          );
        }

        const updatedRecord = markLeafUsedInRecord(keysetRecord, nextLeaf);
        onKeysetUpdated(updatedRecord);

        const inviteUrl = buildPrivateDeskUrl(
          json.sealedQuote.id,
          secret,
          resolveInviteOrigin()
        );

        setCreatedSealedInvite({
          id: json.sealedQuote.id,
          commitment: envelope.commitment,
          secret,
          inviteUrl,
          leafIndex: nextLeaf,
          expirySec: quoteData.expiry.toString(),
        });
        setPostStatus({
          ok: true,
          msg: `Sealed WOTS+ quote with leaf #${nextLeaf} using 256-bit AES-GCM + Keccak256 commitment ${truncateHex(envelope.commitment, 10, 8)}. Server received zero amounts, prices, or keys.`,
        });
        await loadBook();
        return;
      }

      // Public RFQ Book flow (100% preserved)
      const res = await fetch("/api/quotes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          routerAddress: config.routerAddress ? undefined : effectiveRouter,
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
            leafIndex: proof.leafIndex,
            signature: [...proof.signature],
            merklePath: [...proof.merklePath],
          },
          pubSeed: hydrated.pubSeed,
          expectedRoot: hydrated.merkleRoot,
        }),
      });

      const json = (await res.json()) as { error?: string; ok?: boolean };
      if (!res.ok) {
        throw new Error(json.error || `Server rejected quote (HTTP ${res.status})`);
      }

      const updatedRecord = markLeafUsedInRecord(keysetRecord, nextLeaf);
      onKeysetUpdated(updatedRecord);

      setPostStatus({
        ok: true,
        msg: `Signed & verified WOTS+ quote with leaf #${nextLeaf}. Digest ${truncateHex(digest, 10, 8)} published to /api/quotes.`,
      });
      setMode("book");
      await loadBook();
    } catch (err) {
      setPostStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "Failed to sign and publish quote",
      });
    } finally {
      setPosting(false);
    }
  }

  function openUnlockModal(envelope: ApiSealedQuoteRecord) {
    setActiveSealedEnvelope(envelope);
    setUnlockKeyInput("");
    setUnlockError(null);
    setUnlockedSealed(null);
    setFillStatus(null);
  }

  function closeUnlockPanel() {
    setActiveSealedEnvelope(null);
    setUnlockKeyInput("");
    setUnlockError(null);
    setUnlockedSealed(null);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      {/* PAIR SELECTOR + MODE SWITCH */}
      <div className="terminal-panel">
        <div className="panel-heading">
          <h2 className="panel-title">Quote Pair Selection &amp; RFQ Mode</h2>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="tab-btn"
              data-active={mode === "book"}
              onClick={() => setMode("book")}
            >
              <Zap size={13} />
              <span>
                Verified Quote Book ({quotes.length}
                {sealedQuotes.length > 0 ? ` + ${sealedQuotes.length} Sealed` : ""})
              </span>
            </button>
            <button
              type="button"
              className="tab-btn"
              data-active={mode === "post"}
              onClick={() => setMode("post")}
            >
              <Send size={13} />
              <span>Post PQ Quote</span>
            </button>
          </div>
        </div>

        <div className="preset-row">
          {DEFAULT_PAIR_PRESETS.map((preset) => {
            const active =
              baseToken.toLowerCase() === preset.base.toLowerCase() &&
              quoteToken.toLowerCase() === preset.quote.toLowerCase();
            return (
              <button
                key={preset.label}
                type="button"
                className="preset-chip"
                data-active={active}
                onClick={() => {
                  setBaseToken(preset.base);
                  setQuoteToken(preset.quote);
                }}
              >
                {preset.label}
              </button>
            );
          })}
          {onChainPairs.map((pair) => {
            const label = `${pair.baseSymbol ?? truncateHex(pair.baseToken, 6, 4)} / ${
              pair.quoteSymbol ?? truncateHex(pair.quoteToken, 6, 4)
            }`;
            const active =
              baseToken.toLowerCase() === pair.baseToken.toLowerCase() &&
              quoteToken.toLowerCase() === pair.quoteToken.toLowerCase();
            return (
              <button
                key={pair.pairId}
                type="button"
                className="preset-chip"
                data-active={active}
                onClick={() => {
                  setBaseToken(pair.baseToken);
                  setQuoteToken(pair.quoteToken);
                }}
              >
                {label} (On-Chain)
              </button>
            );
          })}
        </div>

        <div className="field-row-2">
          <div className="field-group" style={{ marginBottom: 0 }}>
            <label className="field-label" htmlFor="trade-base-token">
              <span>Base Token Address</span>
              <span className="field-hint">{tokenSymbol(baseToken)}</span>
            </label>
            <input
              id="trade-base-token"
              className="field-input"
              value={baseToken}
              onChange={(e) => setBaseToken(e.target.value)}
            />
          </div>
          <div className="field-group" style={{ marginBottom: 0 }}>
            <label className="field-label" htmlFor="trade-quote-token">
              <span>Quote Token Address</span>
              <span className="field-hint">{tokenSymbol(quoteToken)}</span>
            </label>
            <input
              id="trade-quote-token"
              className="field-input"
              value={quoteToken}
              onChange={(e) => setQuoteToken(e.target.value)}
            />
          </div>
        </div>

        <div
          style={{
            marginTop: "10px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "8px",
            fontFamily: "var(--font-mono), monospace",
            fontSize: "11px",
            color: "var(--stage-slate)",
          }}
        >
          <span>
            Pair ID: {selectedPairId ? truncateHex(selectedPairId, 12, 8) : "Invalid pair"}
          </span>
          <span>Book Storage: {storageMode.toUpperCase()}</span>
        </div>
      </div>

      {/* MODE 1: VERIFIED RFQ QUOTE BOOK + SEALED COMMITMENTS DESK */}
      {mode === "book" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          {/* CLIENT-SIDE SEALED QUOTE UNLOCK / SETTLEMENT PANEL */}
          {(activeSealedEnvelope || unlockError) && (
            <div
              className="terminal-panel"
              style={{
                borderColor: unlockedSealed
                  ? "rgba(45, 245, 152, 0.55)"
                  : "rgba(124, 92, 255, 0.6)",
              }}
            >
              <div className="panel-heading">
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <Lock size={14} style={{ color: "var(--cyan)" }} />
                  <h2 className="panel-title">
                    Sealed Private RFQ Desk{" "}
                    {activeSealedEnvelope ? `// ${activeSealedEnvelope.id}` : ""}
                  </h2>
                  {unlockedSealed && (
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "5px",
                        padding: "3px 8px",
                        background: "rgba(45, 245, 152, 0.14)",
                        border: "1px solid rgba(45, 245, 152, 0.65)",
                        color: "var(--emerald)",
                        fontFamily: "var(--font-mono), monospace",
                        fontSize: "10.5px",
                        fontWeight: 600,
                      }}
                    >
                      <ShieldCheck size={12} />
                      COMMITMENT MATCHED (KECCAK256)
                    </span>
                  )}
                  {unlockedSealed && unlockedSealed.wotsValid && unlockedSealed.digestMatches && (
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "5px",
                        padding: "3px 8px",
                        background: "rgba(0, 212, 255, 0.12)",
                        border: "1px solid rgba(0, 212, 255, 0.55)",
                        color: "var(--cyan)",
                        fontFamily: "var(--font-mono), monospace",
                        fontSize: "10.5px",
                      }}
                    >
                      WOTS+ 67-CHAIN PROOF VERIFIED
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="btn-terminal btn-terminal--ghost"
                  style={{ padding: "4px 8px" }}
                  onClick={closeUnlockPanel}
                >
                  <X size={12} />
                  <span>Close</span>
                </button>
              </div>

              {activeSealedEnvelope && (
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "10px 18px",
                    marginBottom: "12px",
                    padding: "8px 10px",
                    background: "#070a0e",
                    border: "1px solid var(--stage-grid)",
                    fontFamily: "var(--font-mono), monospace",
                    fontSize: "11px",
                    color: "#b7bec8",
                  }}
                >
                  <span>
                    Pair: <strong>{tokenSymbol(activeSealedEnvelope.baseToken)} / {tokenSymbol(activeSealedEnvelope.quoteToken)}</strong>
                  </span>
                  <span>
                    Commitment: <strong style={{ color: "var(--cyan)" }}>{truncateHex(activeSealedEnvelope.commitment, 12, 8)}</strong>
                  </span>
                  <span>
                    Status:{" "}
                    <strong
                      style={{
                        color:
                          activeSealedEnvelope.status === "filled"
                            ? "var(--emerald)"
                            : activeSealedEnvelope.status === "cancelled"
                            ? "var(--danger)"
                            : "var(--amber)",
                      }}
                    >
                      {activeSealedEnvelope.status.toUpperCase()}
                    </strong>
                  </span>
                  <span>
                    Expires in: <strong>{formatExpiryCountdown(activeSealedEnvelope.expiry, nowMs)}</strong>
                  </span>
                </div>
              )}

              {activeSealedEnvelope && !unlockedSealed && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void decryptEnvelopeWithKey(activeSealedEnvelope, unlockKeyInput);
                  }}
                  style={{ display: "flex", flexDirection: "column", gap: "10px" }}
                >
                  <div className="field-group" style={{ marginBottom: 0 }}>
                    <label className="field-label" htmlFor="sealed-unlock-key">
                      <span>256-Bit Symmetric Seal Key (or full #key= invite link)</span>
                      <span className="field-hint">Decrypted 100% locally via WebCrypto AES-256-GCM</span>
                    </label>
                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                      <input
                        id="sealed-unlock-key"
                        className="field-input"
                        style={{ flex: 1, minWidth: "240px" }}
                        placeholder="Paste base64url key or https://qntmdex.fun/app?tab=trade&sealed=...#key=..."
                        value={unlockKeyInput}
                        onChange={(e) => setUnlockKeyInput(e.target.value)}
                      />
                      <button
                        type="submit"
                        className="btn-terminal"
                        disabled={unlocking || !unlockKeyInput.trim()}
                      >
                        <Unlock size={13} />
                        <span>{unlocking ? "Decrypting..." : "Decrypt Locally"}</span>
                      </button>
                    </div>
                  </div>
                </form>
              )}

              {unlockError && (
                <div className="status-box status-box--err">{unlockError}</div>
              )}

              {unlockedSealed && (
                <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                  {(() => {
                    const p = unlockedSealed.payload;
                    const bDec = tokenDecimals(p.quote.baseToken);
                    const qDec = tokenDecimals(p.quote.quoteToken);
                    const bFmt = formatUnits(BigInt(p.quote.baseAmount), bDec);
                    const qFmt = formatUnits(BigInt(p.quote.quoteAmount), qDec);
                    const bNum = Number(bFmt);
                    const qNum = Number(qFmt);
                    const impliedPrice =
                      bNum > 0 && Number.isFinite(qNum / bNum)
                        ? (qNum / bNum).toLocaleString(undefined, {
                            maximumFractionDigits: 6,
                          })
                        : "—";
                    const expDate = new Date(Number(p.quote.expiry) * 1000);
                    const isExpired =
                      BigInt(p.quote.expiry) <= BigInt(Math.floor(nowMs / 1000));
                    const isFilled = unlockedSealed.envelope.status === "filled";
                    const isCancelled =
                      unlockedSealed.envelope.status === "cancelled";

                    const apiStyleRecord: ApiQuoteRecord = {
                      digest: p.digest,
                      pairId: p.pairId,
                      quote: p.quote,
                      proof: p.proof,
                      pubSeed: p.pubSeed,
                      expectedRoot: p.expectedRoot,
                      createdAt: unlockedSealed.envelope.createdAt,
                    };

                    return (
                      <>
                        <div className="data-table-wrap">
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>Side</th>
                                <th>Base Amount</th>
                                <th>Quote Amount</th>
                                <th>Implied Price</th>
                                <th>Maker</th>
                                <th>Leaf / Epoch</th>
                                <th>Expires</th>
                              </tr>
                            </thead>
                            <tbody>
                              <tr>
                                <td
                                  style={{
                                    color: p.quote.makerSellsBase
                                      ? "var(--emerald)"
                                      : "var(--cyan)",
                                  }}
                                >
                                  {p.quote.makerSellsBase
                                    ? "MAKER SELLS BASE"
                                    : "MAKER BUYS BASE"}
                                </td>
                                <td>
                                  <strong>
                                    {bFmt} {tokenSymbol(p.quote.baseToken)}
                                  </strong>
                                </td>
                                <td>
                                  <strong>
                                    {qFmt} {tokenSymbol(p.quote.quoteToken)}
                                  </strong>
                                </td>
                                <td>
                                  {impliedPrice} {tokenSymbol(p.quote.quoteToken)} /{" "}
                                  {tokenSymbol(p.quote.baseToken)}
                                </td>
                                <td>{truncateHex(p.quote.maker, 6, 4)}</td>
                                <td>
                                  Leaf #{p.proof.leafIndex} // Ep {p.quote.keyEpoch}
                                </td>
                                <td>{expDate.toLocaleTimeString()}</td>
                              </tr>
                            </tbody>
                          </table>
                        </div>

                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            flexWrap: "wrap",
                            gap: "10px",
                          }}
                        >
                          <label
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "6px",
                              fontFamily: "var(--font-mono), monospace",
                              fontSize: "11px",
                              color: "#c2c8d0",
                              cursor: "pointer",
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={takerIntoVault}
                              onChange={(e) => setTakerIntoVault(e.target.checked)}
                            />
                            <span>Receive settlement proceeds into PQ Vault</span>
                          </label>

                          <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                            {isFilled && unlockedSealed.envelope.fillTxHash && (
                              <a
                                href={explorerTxUrl(unlockedSealed.envelope.fillTxHash)}
                                target="_blank"
                                rel="noreferrer"
                                className="btn-terminal btn-terminal--ghost"
                              >
                                Settled Tx: {truncateHex(unlockedSealed.envelope.fillTxHash, 8, 6)}
                              </a>
                            )}
                            <button
                              type="button"
                              className="btn-terminal btn-terminal--emerald"
                              disabled={
                                !config.routerAddress ||
                                fillingDigest === p.digest ||
                                isFilled ||
                                isCancelled ||
                                isExpired ||
                                !unlockedSealed.wotsValid ||
                                !unlockedSealed.digestMatches
                              }
                              onClick={() =>
                                handleFillQuote(
                                  apiStyleRecord,
                                  unlockedSealed.envelope.id
                                )
                              }
                            >
                              <Zap size={13} />
                              <span>
                                {!config.routerAddress
                                  ? "Awaiting Broadcast"
                                  : isFilled
                                  ? "Already Settled"
                                  : isCancelled
                                  ? "Cancelled"
                                  : isExpired
                                  ? "Quote Expired"
                                  : fillingDigest === p.digest
                                  ? "Settling On-Chain..."
                                  : "Fill Sealed Quote On-Chain"}
                              </span>
                            </button>
                          </div>
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}
            </div>
          )}

          {/* DEDICATED SEALED COMMITMENTS STRIP */}
          <div className="terminal-panel">
            <div className="panel-heading" style={{ marginBottom: showSealedStrip ? "12px" : 0, paddingBottom: showSealedStrip ? "10px" : 0, borderBottom: showSealedStrip ? "1px solid var(--stage-grid)" : "none" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <Lock size={14} style={{ color: "var(--cyan)" }} />
                <h2 className="panel-title">
                  Sealed Commitments ({sealedQuotes.length})
                </h2>
                <span
                  style={{
                    fontFamily: "var(--font-mono), monospace",
                    fontSize: "10px",
                    color: "var(--stage-slate)",
                  }}
                >
                  KECCAK256 + AES-256-GCM // ZERO LEAKED AMOUNTS OR PRICES
                </span>
              </div>
              <button
                type="button"
                className="btn-terminal btn-terminal--ghost"
                style={{ padding: "5px 9px", fontSize: "11px" }}
                onClick={() => setShowSealedStrip((v) => !v)}
              >
                {showSealedStrip ? "Hide Strip" : `Show (${sealedQuotes.length})`}
              </button>
            </div>

            {showSealedStrip && (
              sealedQuotes.length === 0 ? (
                <div className="status-box" style={{ marginTop: 0 }}>
                  No live sealed commitments for {tokenSymbol(baseToken)} /{" "}
                  {tokenSymbol(quoteToken)}. Switch to <strong>Post PQ Quote</strong>{" "}
                  and select <strong>Sealed Private RFQ (Hash-Committed)</strong> to
                  create a private desk link.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                  {sealedQuotes.map((env) => (
                    <div
                      key={env.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                        gap: "10px",
                        padding: "9px 12px",
                        background: "#070a0f",
                        border:
                          activeSealedEnvelope?.id === env.id
                            ? "1px solid var(--cyan)"
                            : "1px solid var(--stage-grid)",
                        fontFamily: "var(--font-mono), monospace",
                        fontSize: "11.5px",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "10px",
                          flexWrap: "wrap",
                        }}
                      >
                        <span
                          style={{
                            padding: "2px 6px",
                            background: "rgba(124, 92, 255, 0.18)",
                            border: "1px solid rgba(124, 92, 255, 0.6)",
                            color: "#cfc4ff",
                            fontSize: "10px",
                            fontWeight: 600,
                          }}
                        >
                          SEALED
                        </span>
                        <span style={{ color: "var(--stage-chalk)" }}>
                          {truncateHex(env.commitment, 10, 8)}
                        </span>
                        <span style={{ color: "var(--stage-slate)" }}>·</span>
                        <span style={{ color: "#b7bec8" }}>
                          {tokenSymbol(env.baseToken)} / {tokenSymbol(env.quoteToken)}
                        </span>
                        <span style={{ color: "var(--stage-slate)" }}>·</span>
                        <span style={{ color: "var(--amber)" }}>
                          expires in {formatExpiryCountdown(env.expiry, nowMs)}
                        </span>
                      </div>

                      <button
                        type="button"
                        className="btn-terminal btn-terminal--ghost"
                        style={{ padding: "5px 10px", fontSize: "11px" }}
                        onClick={() => openUnlockModal(env)}
                      >
                        <KeyRound size={12} />
                        <span>Unlock with Key</span>
                      </button>
                    </div>
                  ))}
                </div>
              )
            )}
          </div>

          {/* PUBLIC VERIFIED RFQ QUOTE BOOK */}
          <div className="terminal-panel">
            <div className="panel-heading">
              <h2 className="panel-title">
                Live Hash-Verified RFQ Quotes ({tokenSymbol(baseToken)} / {tokenSymbol(quoteToken)})
              </h2>
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <label
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "6px",
                    fontFamily: "var(--font-mono), monospace",
                    fontSize: "11px",
                    color: "#c2c8d0",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={takerIntoVault}
                    onChange={(e) => setTakerIntoVault(e.target.checked)}
                  />
                  <span>Receive into PQ Vault</span>
                </label>
                <button
                  type="button"
                  className="btn-terminal btn-terminal--ghost"
                  onClick={loadBook}
                  disabled={loadingQuotes}
                >
                  <RefreshCw size={12} />
                  <span>Refresh</span>
                </button>
              </div>
            </div>

            {quotes.length === 0 ? (
              <div className="status-box">
                No active WOTS+-verified quotes for this pair yet. Switch to{" "}
                <strong>Post PQ Quote</strong> to sign and submit a real 67-chain
                hash-authenticated quote.
              </div>
            ) : (
              <div className="data-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Side</th>
                      <th>Base Amount</th>
                      <th>Quote Amount</th>
                      <th>Maker</th>
                      <th>Leaf / Epoch</th>
                      <th>Expires</th>
                      <th>Settlement</th>
                    </tr>
                  </thead>
                  <tbody>
                    {quotes.map((item) => {
                      const bDec = tokenDecimals(item.quote.baseToken);
                      const qDec = tokenDecimals(item.quote.quoteToken);
                      const bFmt = formatUnits(BigInt(item.quote.baseAmount), bDec);
                      const qFmt = formatUnits(BigInt(item.quote.quoteAmount), qDec);
                      const expDate = new Date(Number(item.quote.expiry) * 1000);
                      return (
                        <tr key={item.digest}>
                          <td
                            style={{
                              color: item.quote.makerSellsBase
                                ? "var(--emerald)"
                                : "var(--cyan)",
                            }}
                          >
                            {item.quote.makerSellsBase ? "MAKER SELLS BASE" : "MAKER BUYS BASE"}
                          </td>
                          <td>
                            {bFmt} {tokenSymbol(item.quote.baseToken)}
                          </td>
                          <td>
                            {qFmt} {tokenSymbol(item.quote.quoteToken)}
                          </td>
                          <td>{truncateHex(item.quote.maker, 6, 4)}</td>
                          <td>
                            Leaf #{item.proof.leafIndex} // Ep {item.quote.keyEpoch}
                          </td>
                          <td>{expDate.toLocaleTimeString()}</td>
                          <td>
                            <button
                              type="button"
                              className="btn-terminal btn-terminal--emerald"
                              disabled={!config.routerAddress || fillingDigest === item.digest}
                              onClick={() => handleFillQuote(item)}
                            >
                              {!config.routerAddress
                                ? "Awaiting Broadcast"
                                : fillingDigest === item.digest
                                ? "Settling..."
                                : "Fill Quote"}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {fillStatus && (
              <div
                className={`status-box ${
                  fillStatus.ok ? "status-box--ok" : "status-box--err"
                }`}
              >
                <div>{fillStatus.msg}</div>
                {fillStatus.tx && (
                  <a
                    href={explorerTxUrl(fillStatus.tx)}
                    target="_blank"
                    rel="noreferrer"
                    style={{ textDecoration: "underline", marginTop: "4px", display: "inline-block" }}
                  >
                    View transaction on Elysium Blockscout: {truncateHex(fillStatus.tx, 10, 8)}
                  </a>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* MODE 2: POST PQ QUOTE (PUBLIC BOOK vs SEALED PRIVATE RFQ) */
        <form className="terminal-panel" onSubmit={handlePostQuote}>
          <div className="panel-heading">
            <h2 className="panel-title">Sign &amp; Publish WOTS+ Maker Quote</h2>
            <span
              style={{
                fontFamily: "var(--font-mono), monospace",
                fontSize: "11px",
                color: keysetRecord ? "var(--emerald)" : "var(--amber)",
              }}
            >
              {keysetRecord
                ? `Next Unused Leaf: #${getNextUnusedLeaf(keysetRecord) ?? "EXHAUSTED"} / ${1 << keysetRecord.treeHeight} (h=${keysetRecord.treeHeight})`
                : "No Browser Keyset Loaded"}
            </span>
          </div>

          {/* PUBLIC BOOK vs SEALED PRIVATE RFQ TOGGLE */}
          <div
            style={{
              display: "flex",
              gap: "8px",
              flexWrap: "wrap",
              marginBottom: "14px",
            }}
          >
            <button
              type="button"
              className="tab-btn"
              data-active={quotePrivacyMode === "public"}
              onClick={() => {
                setQuotePrivacyMode("public");
                setCreatedSealedInvite(null);
              }}
            >
              <Zap size={13} />
              <span>Public Book</span>
            </button>
            <button
              type="button"
              className="tab-btn"
              data-active={quotePrivacyMode === "sealed"}
              onClick={() => setQuotePrivacyMode("sealed")}
            >
              <Lock size={13} />
              <span>Sealed Private RFQ (Hash-Committed)</span>
            </button>
          </div>

          {quotePrivacyMode === "sealed" && (
            <div
              className="status-box"
              style={{
                marginTop: 0,
                marginBottom: "14px",
                borderColor: "rgba(124, 92, 255, 0.55)",
                color: "#d9d2ff",
              }}
            >
              <strong>Pure Post-Quantum Sealed RFQ (Keccak256 + AES-256-GCM):</strong>{" "}
              Your WOTS+ quote, amounts, price, maker root, and 67-chain signature are
              encrypted locally in-browser with a fresh 256-bit key. The server stores{" "}
              <strong>only</strong> opaque ciphertext, the Keccak256 commitment, pair ID,
              and expiry. Share the private <code>#key=</code> invite link directly with
              your counterparty to settle on <code>QuantumDexRouter</code>.
            </div>
          )}

          {!keysetRecord && (
            <div className="status-box" style={{ marginBottom: "14px" }}>
              Generate a 64, 128, or 256-leaf WOTS+ keyset locally in your browser to sign RFQ quotes.{" "}
              <button
                type="button"
                className="btn-terminal btn-terminal--ghost"
                style={{ marginLeft: "8px", padding: "4px 8px" }}
                onClick={onSwitchToVault}
              >
                Open Quantum Vault Tab
              </button>
            </div>
          )}

          <div className="preset-row">
            <button
              type="button"
              className="preset-chip"
              data-active={makerSellsBase}
              onClick={() => setMakerSellsBase(true)}
            >
              Maker Sells {tokenSymbol(baseToken)} for {tokenSymbol(quoteToken)}
            </button>
            <button
              type="button"
              className="preset-chip"
              data-active={!makerSellsBase}
              onClick={() => setMakerSellsBase(false)}
            >
              Maker Sells {tokenSymbol(quoteToken)} for {tokenSymbol(baseToken)}
            </button>
          </div>

          <div className="field-row-2">
            <div className="field-group">
              <label className="field-label" htmlFor="post-base-amt">
                <span>Base Amount ({tokenSymbol(baseToken)})</span>
                <span className="field-hint">{tokenDecimals(baseToken)} dec</span>
              </label>
              <input
                id="post-base-amt"
                className="field-input"
                value={baseAmountInput}
                onChange={(e) => setBaseAmountInput(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="post-quote-amt">
                <span>Quote Amount ({tokenSymbol(quoteToken)})</span>
                <span className="field-hint">{tokenDecimals(quoteToken)} dec</span>
              </label>
              <input
                id="post-quote-amt"
                className="field-input"
                value={quoteAmountInput}
                onChange={(e) => setQuoteAmountInput(e.target.value)}
              />
            </div>
          </div>

          <div className="field-row-2">
            <div className="field-group">
              <label className="field-label" htmlFor="post-expiry-min">
                <span>Expiry Window (Minutes)</span>
              </label>
              <input
                id="post-expiry-min"
                className="field-input"
                value={expiryMinutes}
                onChange={(e) => setExpiryMinutes(e.target.value)}
              />
            </div>
            <div className="field-group">
              <label className="field-label" htmlFor="post-key-epoch">
                <span>Vault Keyset Epoch</span>
              </label>
              <input
                id="post-key-epoch"
                className="field-input"
                value={keyEpochInput}
                onChange={(e) => setKeyEpochInput(e.target.value)}
              />
            </div>
          </div>

          {!config.routerAddress && (
            <div className="field-group">
              <label className="field-label" htmlFor="post-router-addr">
                <span>Domain Router Address (Pre-Deploy Verification)</span>
                <span className="field-hint">Used for domain-separated quoteDigest</span>
              </label>
              <input
                id="post-router-addr"
                className="field-input"
                value={previewRouterAddr}
                onChange={(e) => setPreviewRouterAddr(e.target.value)}
              />
            </div>
          )}

          <button
            type="submit"
            className="btn-terminal"
            disabled={posting || !keysetRecord}
          >
            {quotePrivacyMode === "sealed" ? (
              <Lock size={14} />
            ) : (
              <ShieldCheck size={14} />
            )}
            <span>
              {posting
                ? quotePrivacyMode === "sealed"
                  ? "Signing WOTS+ & Sealing with AES-256-GCM..."
                  : "Computing 67-Chain WOTS+ Proof..."
                : quotePrivacyMode === "sealed"
                ? "Sign WOTS+ Quote & Seal Privately"
                : "Sign WOTS+ Quote & Submit"}
            </span>
          </button>

          {postStatus && (
            <div
              className={`status-box ${
                postStatus.ok ? "status-box--ok" : "status-box--err"
              }`}
            >
              {postStatus.msg}
            </div>
          )}

          {/* PRIVATE DESK INVITE LINK DISPLAY AFTER SEALING */}
          {createdSealedInvite && (
            <div
              className="status-box"
              style={{
                marginTop: "12px",
                borderColor: "rgba(45, 245, 152, 0.55)",
                background: "#06100c",
                color: "var(--stage-chalk)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  flexWrap: "wrap",
                  marginBottom: "8px",
                }}
              >
                <strong style={{ color: "var(--emerald)" }}>
                  PRIVATE DESK INVITE READY // LEAF #{createdSealedInvite.leafIndex}
                </strong>
                <span style={{ color: "var(--cyan)", fontSize: "10.5px" }}>
                  COMMITMENT {truncateHex(createdSealedInvite.commitment, 10, 8)}
                </span>
              </div>

              <div
                style={{
                  padding: "8px 10px",
                  background: "#040709",
                  border: "1px solid #1d332a",
                  marginBottom: "10px",
                  fontSize: "11px",
                  color: "#c7f9e1",
                  wordBreak: "break-all",
                }}
              >
                {createdSealedInvite.inviteUrl}
              </div>

              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn-terminal btn-terminal--emerald"
                  onClick={() =>
                    handleCopy(createdSealedInvite.inviteUrl, "link")
                  }
                >
                  {copiedField === "link" ? <Check size={13} /> : <Copy size={13} />}
                  <span>
                    {copiedField === "link"
                      ? "Copied Private Desk Link!"
                      : "Copy Private Desk Link"}
                  </span>
                </button>

                <button
                  type="button"
                  className="btn-terminal btn-terminal--ghost"
                  onClick={() => handleCopy(createdSealedInvite.secret, "key")}
                >
                  {copiedField === "key" ? <Check size={13} /> : <KeyRound size={13} />}
                  <span>
                    {copiedField === "key" ? "Copied 256-Bit Key!" : "Copy Raw Key"}
                  </span>
                </button>
              </div>

              <div
                style={{
                  marginTop: "10px",
                  fontSize: "10.5px",
                  color: "#98c6b2",
                }}
              >
                <strong>Browser-Only Key Guarantee:</strong> The{" "}
                <code>#key=</code> URL fragment is never sent over HTTP and never
                leaves your browser or server logs. Save or transmit this link
                directly to your counterparty — Quantum DEX cannot recover lost
                keys.
              </div>
            </div>
          )}
        </form>
      )}
    </div>
  );
}

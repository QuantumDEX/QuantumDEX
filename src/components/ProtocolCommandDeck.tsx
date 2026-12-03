"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  BookOpen,
  ExternalLink,
  KeyRound,
  Lock,
  Repeat,
  Shield,
} from "lucide-react";
import {
  ELYSIUM_CHAIN_ID,
  explorerAddressUrl,
  getPublicContractConfig,
  truncateHex,
} from "@/lib/web3";

interface LocksApiSummary {
  lockCount: number;
  lockerAddress?: string;
}

interface SealedApiSummary {
  count: number;
  storage?: string;
}

interface PairsApiSummary {
  pairCount: number;
  routerAddress?: string;
}

interface HtlcApiSummary {
  swapCount: number;
  htlcAddress?: string;
}

interface DeckTelemetry {
  loading: boolean;
  lockCount: number | null;
  lockerAddress: string;
  sealedCount: number | null;
  sealedStorage: string | null;
  pairCount: number | null;
  routerAddress: string;
  swapCount: number | null;
  htlcAddress: string;
}

const DEFAULT_VAULT_FALLBACK = "0x1957f8eA5E6bbcF26d5D06C735CF9231FF4Eb05f";
const DEFAULT_ROUTER_FALLBACK = "0xEd547718Cc99e322fbD777363CeE88a75dD2C06c";

export function ProtocolCommandDeck() {
  const publicConfig = getPublicContractConfig();
  const vaultAddress = publicConfig.vaultAddress || DEFAULT_VAULT_FALLBACK;

  const [telemetry, setTelemetry] = useState<DeckTelemetry>({
    loading: true,
    lockCount: null,
    lockerAddress: publicConfig.lockerAddress,
    sealedCount: null,
    sealedStorage: null,
    pairCount: null,
    routerAddress: publicConfig.routerAddress || DEFAULT_ROUTER_FALLBACK,
    swapCount: null,
    htlcAddress: publicConfig.htlcAddress,
  });

  useEffect(() => {
    let active = true;

    async function loadDeckTelemetry() {
      const [pairsRes, locksRes, sealedRes, htlcRes] = await Promise.allSettled([
        fetch("/api/pairs", { cache: "no-store" }).then((r) =>
          r.ok ? (r.json() as Promise<PairsApiSummary>) : null
        ),
        fetch("/api/locks", { cache: "no-store" }).then((r) =>
          r.ok ? (r.json() as Promise<LocksApiSummary>) : null
        ),
        fetch("/api/sealed-quotes", { cache: "no-store" }).then((r) =>
          r.ok ? (r.json() as Promise<SealedApiSummary>) : null
        ),
        fetch("/api/htlc", { cache: "no-store" }).then((r) =>
          r.ok ? (r.json() as Promise<HtlcApiSummary>) : null
        ),
      ]);

      if (!active) return;

      const pairsData = pairsRes.status === "fulfilled" ? pairsRes.value : null;
      const locksData = locksRes.status === "fulfilled" ? locksRes.value : null;
      const sealedData = sealedRes.status === "fulfilled" ? sealedRes.value : null;
      const htlcData = htlcRes.status === "fulfilled" ? htlcRes.value : null;

      setTelemetry((prev) => ({
        loading: false,
        lockCount:
          locksData && typeof locksData.lockCount === "number"
            ? locksData.lockCount
            : prev.lockCount,
        lockerAddress: locksData?.lockerAddress || prev.lockerAddress,
        sealedCount:
          sealedData && typeof sealedData.count === "number"
            ? sealedData.count
            : prev.sealedCount,
        sealedStorage: sealedData?.storage ?? prev.sealedStorage,
        pairCount:
          pairsData && typeof pairsData.pairCount === "number"
            ? pairsData.pairCount
            : prev.pairCount,
        routerAddress: pairsData?.routerAddress || prev.routerAddress,
        swapCount:
          htlcData && typeof htlcData.swapCount === "number"
            ? htlcData.swapCount
            : prev.swapCount,
        htlcAddress: htlcData?.htlcAddress || prev.htlcAddress,
      }));
    }

    void loadDeckTelemetry();
    const timer = window.setInterval(() => void loadDeckTelemetry(), 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const storageLabel =
    telemetry.sealedStorage === "postgres"
      ? "POSTGRES LIVE"
      : telemetry.sealedStorage
      ? `${telemetry.sealedStorage.toUpperCase()} RELAY`
      : null;

  return (
    <section
      className="pcd-section"
      aria-label="Live 4-Module Protocol Command Deck"
    >
      <div className="pcd-header">
        <div className="desk-eyebrow-group">
          <span className="desk-step-badge">02</span>
          <span className="desk-eyebrow-label">
            PROTOCOL COMMAND DECK // 4 SHIPPED MODULES ON ELYSIUM {ELYSIUM_CHAIN_ID}
          </span>
        </div>
        <span className="pcd-header-meta">
          LIVE TELEMETRY · ZERO MOCKS · DIRECT RPC &amp; POSTGRES
        </span>
      </div>

      <div className="pcd-grid">
        {/* MODULE 01: MONTRA TOKEN HARDENING */}
        <article className="pcd-card pcd-card--amber">
          <div className="pcd-card-top">
            <div className="pcd-module-tag">
              <Shield size={13} />
              <span>01 // TOKEN LOCKER</span>
            </div>
            <span className="pcd-status-pill">
              <span className="pcd-status-dot" />
              <span>LIVE · ELYSIUM {ELYSIUM_CHAIN_ID}</span>
            </span>
          </div>

          <h2 className="pcd-card-title">Montra Token Hardening</h2>
          <p className="pcd-card-desc">
            Lock any Montra/Elysium ERC-20 behind a WOTS+ timelock and
            auto-register <code>TOKEN/MONTRA</code> or <code>TOKEN/WHYPE</code>{" "}
            quantum-resistant quote pairs in 1 tx.
          </p>

          <div className="pcd-telemetry-row">
            <div className="pcd-stat-box">
              <span className="pcd-stat-label">LIVE WOTS+ LOCKS</span>
              {telemetry.loading ? (
                <span className="pcd-shimmer" aria-label="Loading lock count" />
              ) : (
                <span className="pcd-stat-value pcd-stat-value--emerald">
                  {telemetry.lockCount !== null ? telemetry.lockCount : "--"}
                </span>
              )}
            </div>

            <div className="pcd-stat-box">
              <span className="pcd-stat-label">QuantumTokenLocker</span>
              <a
                href={explorerAddressUrl(telemetry.lockerAddress)}
                target="_blank"
                rel="noopener noreferrer"
                className="pcd-contract-link"
                title={telemetry.lockerAddress}
              >
                <code>{truncateHex(telemetry.lockerAddress, 8, 6)}</code>
                <ExternalLink size={11} />
              </a>
            </div>
          </div>

          <div className="pcd-card-actions">
            <Link href="/app?tab=locker" className="pcd-cta pcd-cta--primary">
              <span className="keycap keycap--amber">L</span>
              <span>Harden Montra Token</span>
              <ArrowRight size={13} />
            </Link>
          </div>
        </article>

        {/* MODULE 02: SEALED PRIVATE RFQ */}
        <article className="pcd-card pcd-card--violet">
          <div className="pcd-card-top">
            <div className="pcd-module-tag">
              <Lock size={13} />
              <span>02 // ENCRYPTED OTC</span>
            </div>
            <span className="pcd-status-pill">
              <span className="pcd-status-dot" />
              <span>LIVE · ELYSIUM {ELYSIUM_CHAIN_ID}</span>
            </span>
          </div>

          <h2 className="pcd-card-title">Sealed Private RFQ</h2>
          <p className="pcd-card-desc">
            Hash-committed quotes encrypted client-side with AES-256-GCM{" "}
            <code>#key=</code> invite links. Zero elliptic-curve ZK, zero leaked
            size/price to bots.
          </p>

          <div className="pcd-telemetry-row">
            <div className="pcd-stat-box">
              <span className="pcd-stat-label">ACTIVE SEALED QUOTES</span>
              {telemetry.loading ? (
                <span className="pcd-shimmer" aria-label="Loading sealed quotes" />
              ) : (
                <span className="pcd-stat-value pcd-stat-value--cyan">
                  {telemetry.sealedCount !== null ? telemetry.sealedCount : "--"}
                </span>
              )}
            </div>

            <div className="pcd-stat-box">
              <span className="pcd-stat-label">ENVELOPE STORAGE</span>
              {telemetry.loading ? (
                <span className="pcd-shimmer pcd-shimmer--wide" />
              ) : (
                <div className="pcd-storage-row">
                  <span className="pcd-storage-badge">
                    {storageLabel ?? "ONLINE"}
                  </span>
                  <a
                    href={explorerAddressUrl(telemetry.routerAddress)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="pcd-contract-link"
                    title={`QuantumDexRouter ${telemetry.routerAddress}`}
                  >
                    <code>{truncateHex(telemetry.routerAddress, 6, 4)}</code>
                    <ExternalLink size={11} />
                  </a>
                </div>
              )}
            </div>
          </div>

          <div className="pcd-card-actions">
            <Link href="/app?tab=trade" className="pcd-cta pcd-cta--primary">
              <span className="keycap keycap--violet">T</span>
              <span>Open Sealed RFQ Desk</span>
              <ArrowRight size={13} />
            </Link>
          </div>
        </article>

        {/* MODULE 03: 256-KEY BUNDLES & MAKER SDK */}
        <article className="pcd-card pcd-card--cyan">
          <div className="pcd-card-top">
            <div className="pcd-module-tag">
              <KeyRound size={13} />
              <span>03 // VAULT &amp; SDK</span>
            </div>
            <span className="pcd-status-pill">
              <span className="pcd-status-dot" />
              <span>LIVE · ELYSIUM {ELYSIUM_CHAIN_ID}</span>
            </span>
          </div>

          <h2 className="pcd-card-title">256-Key Bundles &amp; Maker SDK</h2>
          <p className="pcd-card-desc">
            Selectable 64 / 128 / 256-leaf WOTS+ trees over the on-chain{" "}
            <code>uint256</code> leaf bitmap + headless TypeScript quoting CLI (
            <code>sdk/maker-bot.ts</code>).
          </p>

          <div className="pcd-telemetry-row">
            <div className="pcd-stat-box">
              <span className="pcd-stat-label">LIVE REGISTERED PAIRS</span>
              {telemetry.loading ? (
                <span className="pcd-shimmer" aria-label="Loading pair count" />
              ) : (
                <span className="pcd-stat-value pcd-stat-value--cyan">
                  {telemetry.pairCount !== null ? telemetry.pairCount : "--"}
                </span>
              )}
            </div>

            <div className="pcd-stat-box">
              <span className="pcd-stat-label">QuantumQuoteVault</span>
              <a
                href={explorerAddressUrl(vaultAddress)}
                target="_blank"
                rel="noopener noreferrer"
                className="pcd-contract-link"
                title={vaultAddress}
              >
                <code>{truncateHex(vaultAddress, 8, 6)}</code>
                <ExternalLink size={11} />
              </a>
            </div>
          </div>

          <div className="pcd-card-actions">
            <Link href="/app?tab=vault" className="pcd-cta pcd-cta--primary">
              <span className="keycap keycap--cyan">V</span>
              <span>Open Vault</span>
              <ArrowRight size={13} />
            </Link>
            <Link href="/docs" className="pcd-cta pcd-cta--ghost">
              <BookOpen size={13} />
              <span>Maker SDK Docs</span>
            </Link>
          </div>
        </article>

        {/* MODULE 04: CROSS-CHAIN ATOMIC SWAPS */}
        <article className="pcd-card pcd-card--emerald">
          <div className="pcd-card-top">
            <div className="pcd-module-tag">
              <Repeat size={13} />
              <span>04 // ZERO-BRIDGE HTLC</span>
            </div>
            <span className="pcd-status-pill">
              <span className="pcd-status-dot" />
              <span>LIVE · ELYSIUM {ELYSIUM_CHAIN_ID}</span>
            </span>
          </div>

          <h2 className="pcd-card-title">Cross-Chain Atomic Swaps</h2>
          <p className="pcd-card-desc">
            Permissionless Keccak256 Hash-Time-Locked Contracts supporting
            native HYPE and ERC-20s across EVM chains with zero ECDSA bridges.
          </p>

          <div className="pcd-telemetry-row">
            <div className="pcd-stat-box">
              <span className="pcd-stat-label">ON-CHAIN HTLC SWAPS</span>
              {telemetry.loading ? (
                <span className="pcd-shimmer" aria-label="Loading HTLC swap count" />
              ) : (
                <span className="pcd-stat-value pcd-stat-value--emerald">
                  {telemetry.swapCount !== null ? telemetry.swapCount : "--"}
                </span>
              )}
            </div>

            <div className="pcd-stat-box">
              <span className="pcd-stat-label">QuantumHTLC</span>
              <a
                href={explorerAddressUrl(telemetry.htlcAddress)}
                target="_blank"
                rel="noopener noreferrer"
                className="pcd-contract-link"
                title={telemetry.htlcAddress}
              >
                <code>{truncateHex(telemetry.htlcAddress, 8, 6)}</code>
                <ExternalLink size={11} />
              </a>
            </div>
          </div>

          <div className="pcd-card-actions">
            <Link href="/app?tab=htlc" className="pcd-cta pcd-cta--primary">
              <span className="keycap keycap--emerald">H</span>
              <span>Launch Atomic Swaps</span>
              <ArrowRight size={13} />
            </Link>
          </div>
        </article>
      </div>
    </section>
  );
}

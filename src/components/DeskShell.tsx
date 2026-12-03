"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  useAccount,
  useChainId,
  useConnect,
  useDisconnect,
  useSwitchChain,
} from "wagmi";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  ShieldCheck,
  X as CloseIcon,
} from "lucide-react";
import { BrandMark } from "./BrandMark";
import { BayerDitherCanvas } from "./BayerDitherCanvas";
import { useStageSync } from "./Providers";
import {
  ELYSIUM_CHAIN_ID,
  explorerAddressUrl,
  getPublicContractConfig,
  truncateHex,
} from "@/lib/web3";

interface HealthTelemetry {
  ok: boolean;
  chainId: number;
  rpcReachable: boolean;
  blockNumber: string | null;
  vaultAddress: string;
  routerAddress: string;
  deployed: boolean;
  quoteStorage: string;
  wotsSpec: {
    hash: string;
    winternitzW: number;
    chains: number;
    defaultTreeHeight: number;
  };
}

export function DeskShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { activeScene, setActiveScene } = useStageSync();

  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const { connect, connectors, isPending: isConnecting } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain, isPending: isSwitching } = useSwitchChain();

  const publicConfig = getPublicContractConfig();

  const [health, setHealth] = useState<HealthTelemetry | null>(null);
  const [noteDismissed, setNoteDismissed] = useState(false);
  const [copiedCa, setCopiedCa] = useState(false);
  const [copiedTopbarCa, setCopiedTopbarCa] = useState(false);
  const topbarCopyTimerRef = useRef<number | null>(null);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);

  useEffect(() => {
    return () => {
      if (topbarCopyTimerRef.current !== null) {
        window.clearTimeout(topbarCopyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    async function loadHealth() {
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as HealthTelemetry;
        if (active) setHealth(json);
      } catch {
        // Ignore transient poll errors
      }
    }
    loadHealth();
    const timer = window.setInterval(loadHealth, 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  // Global keyboard shortcuts (T, P, V, L, H, W, D, C) when not typing in form fields
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      const key = e.key.toLowerCase();
      if (key === "t") {
        e.preventDefault();
        router.push("/app");
      } else if (key === "p" || key === "c") {
        e.preventDefault();
        router.push("/app?tab=pairs");
      } else if (key === "v") {
        e.preventDefault();
        router.push("/app?tab=vault");
      } else if (key === "l") {
        e.preventDefault();
        router.push("/app?tab=locker");
      } else if (key === "h") {
        e.preventDefault();
        router.push("/app?tab=htlc");
      } else if (key === "w") {
        e.preventDefault();
        router.push("/app?tab=verify");
      } else if (key === "d") {
        e.preventDefault();
        router.push("/docs");
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [router]);

  const wrongNetwork = isConnected && chainId !== ELYSIUM_CHAIN_ID;

  function handleWalletClick() {
    if (!isConnected) {
      const injectedConnector = connectors[0];
      if (injectedConnector) {
        connect({ connector: injectedConnector, chainId: ELYSIUM_CHAIN_ID });
      }
      return;
    }
    if (wrongNetwork) {
      switchChain({ chainId: ELYSIUM_CHAIN_ID });
      return;
    }
    disconnect();
  }

  async function handleCopyCa() {
    if (!publicConfig.qntmTokenCa) return;
    try {
      await navigator.clipboard.writeText(publicConfig.qntmTokenCa);
      setCopiedCa(true);
      window.setTimeout(() => setCopiedCa(false), 1800);
    } catch {
      // Clipboard blocked
    }
  }

  async function handleCopyTopbarCa() {
    const ca = publicConfig.qntmTokenCa;
    if (!ca) return;
    try {
      await navigator.clipboard.writeText(ca);
      setCopiedTopbarCa(true);
      if (topbarCopyTimerRef.current !== null) {
        window.clearTimeout(topbarCopyTimerRef.current);
      }
      topbarCopyTimerRef.current = window.setTimeout(() => {
        setCopiedTopbarCa(false);
        topbarCopyTimerRef.current = null;
      }, 1500);
    } catch {
      // Clipboard blocked
    }
  }

  return (
    <div className="desk-root">
      {/* STICKY TOP BAR */}
      <header className="topbar">
        <div className="topbar-left">
          <Link href="/" aria-label="Quantum DEX Home">
            <BrandMark />
          </Link>

          <nav className="topbar-nav" aria-label="Primary Navigation">
            <Link
              href="/app"
              className="nav-item"
              data-active={pathname === "/app"}
            >
              <span className="keycap keycap--cyan">T</span>
              <span>Terminal</span>
            </Link>
            <Link href="/app?tab=pairs" className="nav-item">
              <span className="keycap keycap--emerald">P</span>
              <span>Pairs</span>
            </Link>
            <Link href="/app?tab=vault" className="nav-item">
              <span className="keycap keycap--violet">V</span>
              <span>Vault</span>
            </Link>
            <Link href="/app?tab=locker" className="nav-item">
              <span className="keycap keycap--amber">L</span>
              <span>Locker</span>
            </Link>
            <Link href="/app?tab=htlc" className="nav-item">
              <span className="keycap keycap--emerald">H</span>
              <span>Atomic</span>
            </Link>
            <Link href="/app?tab=verify" className="nav-item">
              <span className="keycap keycap--cyan">W</span>
              <span>WOTS+ Verify</span>
            </Link>
            <Link
              href="/docs"
              className="nav-item"
              data-active={pathname === "/docs"}
            >
              <span className="keycap keycap--chalk">D</span>
              <span>Docs</span>
            </Link>
            <a
              href={publicConfig.socialXUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="nav-item"
              aria-label="Official Quantum DEX on X (@QntmDex)"
            >
              <span className="keycap keycap--ink">X</span>
              <span>@QntmDex</span>
            </a>
            <a
              href={publicConfig.githubUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="nav-item"
              aria-label="Official Quantum DEX repository on GitHub"
            >
              <span className="keycap keycap--ink">G</span>
              <span>GitHub</span>
            </a>
            {publicConfig.qntmTokenCa ? (
              <button
                type="button"
                onClick={handleCopyTopbarCa}
                className={`nav-item nav-item--ca ${
                  copiedTopbarCa ? "nav-item--ca-copied" : ""
                }`}
                title={publicConfig.qntmTokenCa}
                data-ca={publicConfig.qntmTokenCa}
                aria-label={
                  copiedTopbarCa
                    ? "Copied $QNTM Contract Address"
                    : `Copy $QNTM Contract Address ${publicConfig.qntmTokenCa}`
                }
              >
                <span className="keycap keycap--ink">CA</span>
                <span className="nav-ca-label">
                  {copiedTopbarCa
                    ? "Copied!"
                    : truncateHex(publicConfig.qntmTokenCa, 6, 4)}
                </span>
                {copiedTopbarCa ? (
                  <Check size={12} className="nav-ca-icon" aria-hidden="true" />
                ) : (
                  <Copy size={12} className="nav-ca-icon" aria-hidden="true" />
                )}
              </button>
            ) : (
              <button
                type="button"
                disabled
                aria-disabled="true"
                className="nav-item nav-item--ca nav-item--ca-tba"
                title="$QNTM Contract Address launching soon"
                aria-label="$QNTM Contract Address not yet published"
              >
                <span>CA · TBA</span>
              </button>
            )}
          </nav>
        </div>

        <div className="topbar-right">
          <Link href="/app?tab=pairs" className="cta-create">
            <span className="keycap keycap--emerald">C</span>
            <span>Create Pair</span>
          </Link>

          <button
            type="button"
            onClick={handleWalletClick}
            className={`btn-wallet ${wrongNetwork ? "btn-wallet--warn" : ""}`}
            disabled={isConnecting || isSwitching}
          >
            {isConnected ? (
              wrongNetwork ? (
                <span>Switch to Elysium (99901)</span>
              ) : (
                <>
                  <span className="wallet-dot" />
                  <span>{truncateHex(address ?? "", 6, 4)}</span>
                </>
              )
            ) : isConnecting ? (
              <span>Connecting...</span>
            ) : (
              <span>Connect wallet</span>
            )}
          </button>
        </div>
      </header>

      {/* MAIN DESK SHELL + PERSISTENT RIGHT INSPECTOR RAIL */}
      <div className="desk-body">
        <main className="desk-main">{children}</main>

        <aside className="inspector-rail" aria-label="Quantum Telemetry Inspector">
          <button
            type="button"
            className="rail-mobile-toggle"
            onClick={() => setMobileRailOpen((prev) => !prev)}
          >
            <span>INSPECTOR RAIL // ELYSIUM 99901</span>
            {mobileRailOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>

          <div
            className="rail-cards"
            data-collapsed={mobileRailOpen ? "false" : "true"}
          >
            {/* 1. TOP SQUARE BAYER-DITHERED CANVAS */}
            <BayerDitherCanvas
              scene={activeScene}
              onSelectScene={(idx) => setActiveScene(idx)}
            />

            {/* 2. DEDICATED $QNTM TOKEN CA SLOT + LIVE ELYSIUM TELEMETRY */}
            <div className="desk-card">
              <div className="rail-eyebrow">
                <span>$QNTM TOKEN CA</span>
                <ShieldCheck size={13} />
              </div>

              {publicConfig.qntmTokenCa ? (
                <>
                  <div className="ca-row">
                    <span>{truncateHex(publicConfig.qntmTokenCa, 8, 6)}</span>
                    <button
                      type="button"
                      onClick={handleCopyCa}
                      className="rail-dismiss"
                      aria-label="Copy $QNTM Contract Address"
                      title="Copy $QNTM CA"
                    >
                      {copiedCa ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                  </div>
                  <div className="rail-btn-row">
                    <button
                      type="button"
                      className="rail-small-btn"
                      onClick={handleCopyCa}
                    >
                      {copiedCa ? "Copied" : "Copy CA"}
                    </button>
                    <a
                      href={explorerAddressUrl(publicConfig.qntmTokenCa)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rail-small-btn"
                    >
                      <span>Blockscout</span>
                      <ExternalLink size={11} />
                    </a>
                  </div>
                </>
              ) : (
                <div className="ca-row ca-row--tba">
                  <span className="ca-tba-label">CA · TBA (LAUNCHING SOON)</span>
                  <button
                    type="button"
                    disabled
                    aria-disabled="true"
                    className="rail-dismiss rail-dismiss--muted"
                    aria-label="$QNTM Contract Address not yet published"
                    title="CA launching soon"
                  >
                    <Copy size={12} />
                  </button>
                </div>
              )}

              <div className="rail-telemetry-block">
                <div className="rail-kv">
                  <span className="rail-kv-label">Chain ID</span>
                  <span className="rail-kv-val">{ELYSIUM_CHAIN_ID}</span>
                </div>
                <div className="rail-kv">
                  <span className="rail-kv-label">Live Block</span>
                  <span className="rail-kv-val">
                    {health?.blockNumber
                      ? `#${Number(health.blockNumber).toLocaleString()}`
                      : health
                      ? "RPC Offline"
                      : "Syncing..."}
                  </span>
                </div>
                <div className="rail-kv">
                  <span className="rail-kv-label">WOTS+ Spec</span>
                  <span className="rail-kv-val">w=16 / 67 chains</span>
                </div>
                <div className="rail-kv">
                  <span className="rail-kv-label">Contracts</span>
                  <span className="rail-kv-val">
                    {health?.deployed ? "Live Broadcast" : "Pre-Deploy Ready"}
                  </span>
                </div>
              </div>

              <a
                href={publicConfig.socialXUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="rail-x-link"
                aria-label="Follow @QntmDex on X"
              >
                <span className="rail-x-left">
                  <span className="keycap keycap--ink">X</span>
                  <span>@QntmDex</span>
                </span>
                <ExternalLink size={12} />
              </a>
              <a
                href={publicConfig.githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="rail-x-link rail-gh-link"
                aria-label="Explore Quantum DEX open-source repository on GitHub"
              >
                <span className="rail-x-left">
                  <span className="keycap keycap--emerald">G</span>
                  <span>Open Source · GitHub</span>
                </span>
                <ArrowUpRight size={13} />
              </a>
            </div>

            {/* 3. DISMISSIBLE PROTOCOL NOTE CARD */}
            {!noteDismissed && (
              <div className="desk-card">
                <div className="rail-eyebrow">
                  <span>PROTOCOL NOTE</span>
                  <button
                    type="button"
                    className="rail-dismiss"
                    onClick={() => setNoteDismissed(true)}
                    aria-label="Dismiss Protocol Note"
                  >
                    <CloseIcon size={13} />
                  </button>
                </div>
                <p className="rail-note-text">
                  Every maker quote and vault withdrawal on Quantum DEX is
                  authenticated strictly by on-chain Keccak256 WOTS+ Merkle
                  proofs (67 Winternitz chains, single-use leaf bitmaps).
                </p>
              </div>
            )}

            {/* 4. BOTTOM ACTION DOCK CARD */}
            <Link href="/app?tab=pairs" className="dock-card">
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <span className="keycap keycap--emerald">C</span>
                <div>
                  <div className="dock-title">Launch Terminal</div>
                  <div className="dock-sub">Create PQ Pair // Trade RFQ</div>
                </div>
              </div>
              <ArrowUpRight size={17} />
            </Link>
          </div>
        </aside>
      </div>
    </div>
  );
}

"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Copy, ExternalLink, Terminal } from "lucide-react";
import {
  ELYSIUM_CHAIN_ID,
  explorerAddressUrl,
  getPublicContractConfig,
  truncateHex,
} from "@/lib/web3";
import type { HealthResponse } from "./types";

const HEADLINES: ReadonlyArray<readonly [string, string]> = [
  ["NO ECDSA.", "JUST HASHES."],
  ["QUANTUM-LOCKED", "QUOTE PAIRS."],
  ["67 CHAINS.", "PURE KECCAK."],
];

const SCRAMBLE_GLYPHS = "0123456789ABCDEF#/+_";

interface KineticHeroProps {
  health: HealthResponse | null;
}

export function KineticHero({ health }: KineticHeroProps) {
  const publicConfig = getPublicContractConfig();
  const [headlineIdx, setHeadlineIdx] = useState(0);
  const [displayText, setDisplayText] = useState(
    `${HEADLINES[0][0]}\n${HEADLINES[0][1]}`
  );
  const [reducedMotion, setReducedMotion] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const fullTarget = `${HEADLINES[headlineIdx][0]}\n${HEADLINES[headlineIdx][1]}`;
    if (reducedMotion) {
      setDisplayText(fullTarget);
      return;
    }

    let frame = 0;
    const totalFrames = fullTarget.length + 10;
    let cancelled = false;
    let nextTimer: number | null = null;

    const intervalId = window.setInterval(() => {
      if (cancelled) return;
      frame += 1;
      const revealed = Math.min(fullTarget.length, frame);

      let out = "";
      for (let i = 0; i < fullTarget.length; i++) {
        const ch = fullTarget[i];
        if (ch === "\n" || ch === " ") {
          out += ch;
        } else if (i < revealed) {
          out += ch;
        } else if (i < revealed + 4) {
          out +=
            SCRAMBLE_GLYPHS[(i * 7 + frame * 3) % SCRAMBLE_GLYPHS.length];
        }
      }
      setDisplayText(out);

      if (frame >= totalFrames) {
        window.clearInterval(intervalId);
        setDisplayText(fullTarget);
        nextTimer = window.setTimeout(() => {
          if (!cancelled) {
            setHeadlineIdx((prev) => (prev + 1) % HEADLINES.length);
          }
        }, 3200);
      }
    }, 38);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      if (nextTimer !== null) window.clearTimeout(nextTimer);
    };
  }, [headlineIdx, reducedMotion]);

  async function copyValue(key: string, value: string) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 1700);
    } catch {
      // Clipboard API unavailable
    }
  }

  const routerAddress =
    health?.routerAddress || publicConfig.routerAddress || "";
  const vaultAddress =
    health?.vaultAddress || publicConfig.vaultAddress || "";

  const displayLines = displayText.split("\n");
  const line1 = displayLines[0] ?? "";
  const line2 = displayLines[1] ?? "";

  const cliCommand = "curl -s https://qntmdex.fun/api/health";

  const healthJsonPreview = health
    ? JSON.stringify(
        {
          ok: health.ok,
          chainId: health.chainId,
          blockNumber: health.blockNumber ?? "syncing",
          deployed: health.deployed,
          wotsSpec: {
            hash: health.wotsSpec?.hash ?? "keccak256",
            winternitzW: health.wotsSpec?.winternitzW ?? 16,
            chains: health.wotsSpec?.chains ?? 67,
            treeHeight: health.wotsSpec?.defaultTreeHeight ?? 6,
          },
        },
        null,
        2
      )
    : JSON.stringify(
        {
          status: "querying /api/health ...",
          chainId: ELYSIUM_CHAIN_ID,
          wotsSpec: {
            hash: "keccak256",
            winternitzW: 16,
            chains: 67,
          },
        },
        null,
        2
      );

  return (
    <section className="hero-desk" aria-label="Quantum DEX Hero">
      <div className="hero-top-row">
        <div className="desk-eyebrow-group">
          <span className="desk-step-badge">01</span>
          <span className="desk-eyebrow-label">
            POST-QUANTUM RFQ DEX · ELYSIUM {ELYSIUM_CHAIN_ID}
          </span>
        </div>

        <div className="hero-status-pill">
          <span
            className="hero-status-dot"
            data-live={health?.rpcReachable ? "true" : "false"}
          />
          <span>
            {health?.blockNumber
              ? `BLOCK #${Number(health.blockNumber).toLocaleString()}`
              : health
              ? "RPC CHECKING"
              : "SYNCING ELYSIUM"}
          </span>
        </div>
      </div>

      <div className="hero-grid">
        {/* LEFT COLUMN: KINETIC HEADLINE + COPY + CONTRACTS + CTAs */}
        <div className="hero-left">
          <h1
            className="hero-pixel-headline"
            aria-label={`${HEADLINES[headlineIdx][0]} ${HEADLINES[headlineIdx][1]}`}
          >
            <span className="hero-pixel-line">{line1 || "\u00A0"}</span>
            <span className="hero-pixel-line">
              {line2}
              <span
                className="hero-cursor"
                data-static={reducedMotion ? "true" : "false"}
                aria-hidden="true"
              />
            </span>
          </h1>

          <p className="hero-sub">
            Trade post-quantum RFQ pairs and custody ERC-20 liquidity on Elysium
            without elliptic-curve signatures. Every maker quote and vault
            withdrawal is authenticated on-chain via Keccak256 WOTS+ Merkle
            proofs (67 Winternitz chains, single-use leaf bitmaps).
          </p>

          {/* INLINE LIVE CONTRACT COPY STRIP */}
          <div className="hero-contract-strip">
            <div className="hero-contract-chip">
              <span className="hero-contract-role">ROUTER</span>
              <code className="hero-contract-addr">
                {routerAddress
                  ? truncateHex(routerAddress, 8, 6)
                  : "Awaiting Broadcast"}
              </code>
              {routerAddress && (
                <div className="hero-contract-actions">
                  <button
                    type="button"
                    className="hero-icon-btn"
                    onClick={() => copyValue("router", routerAddress)}
                    aria-label="Copy QuantumDexRouter address"
                    title="Copy Router Address"
                  >
                    {copiedKey === "router" ? (
                      <Check size={12} />
                    ) : (
                      <Copy size={12} />
                    )}
                  </button>
                  <a
                    href={explorerAddressUrl(routerAddress)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hero-icon-btn"
                    aria-label="View QuantumDexRouter on Blockscout"
                    title="Open Router on Blockscout"
                  >
                    <ExternalLink size={12} />
                  </a>
                </div>
              )}
            </div>

            <div className="hero-contract-chip">
              <span className="hero-contract-role">VAULT</span>
              <code className="hero-contract-addr">
                {vaultAddress
                  ? truncateHex(vaultAddress, 8, 6)
                  : "Awaiting Broadcast"}
              </code>
              {vaultAddress && (
                <div className="hero-contract-actions">
                  <button
                    type="button"
                    className="hero-icon-btn"
                    onClick={() => copyValue("vault", vaultAddress)}
                    aria-label="Copy QuantumQuoteVault address"
                    title="Copy Vault Address"
                  >
                    {copiedKey === "vault" ? (
                      <Check size={12} />
                    ) : (
                      <Copy size={12} />
                    )}
                  </button>
                  <a
                    href={explorerAddressUrl(vaultAddress)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hero-icon-btn"
                    aria-label="View QuantumQuoteVault on Blockscout"
                    title="Open Vault on Blockscout"
                  >
                    <ExternalLink size={12} />
                  </a>
                </div>
              )}
            </div>

            <div
              className={`hero-contract-chip hero-contract-chip--qntm ${
                publicConfig.qntmTokenCa ? "" : "hero-contract-chip--tba"
              }`}
            >
              <span className="hero-contract-role hero-contract-role--qntm">
                $QNTM CA
              </span>
              {publicConfig.qntmTokenCa ? (
                <>
                  <code className="hero-contract-addr">
                    {truncateHex(publicConfig.qntmTokenCa, 8, 6)}
                  </code>
                  <div className="hero-contract-actions">
                    <button
                      type="button"
                      className="hero-icon-btn"
                      onClick={() =>
                        copyValue("qntm", publicConfig.qntmTokenCa!)
                      }
                      aria-label="Copy $QNTM token address"
                      title="Copy $QNTM CA"
                    >
                      {copiedKey === "qntm" ? (
                        <Check size={12} />
                      ) : (
                        <Copy size={12} />
                      )}
                    </button>
                    <a
                      href={explorerAddressUrl(publicConfig.qntmTokenCa)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hero-icon-btn"
                      aria-label="View $QNTM token on Elysium Blockscout"
                      title="Open $QNTM on Blockscout"
                    >
                      <ExternalLink size={12} />
                    </a>
                  </div>
                </>
              ) : (
                <>
                  <code className="hero-contract-addr hero-contract-addr--tba">
                    CA · TBA (LAUNCHING SOON)
                  </code>
                  <div className="hero-contract-actions">
                    <button
                      type="button"
                      disabled
                      aria-disabled="true"
                      className="hero-icon-btn hero-icon-btn--muted"
                      aria-label="$QNTM Contract Address launching soon"
                      title="CA launching soon"
                    >
                      <Copy size={12} />
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* PRIMARY KEYCAP CTA ROW */}
          <div className="hero-cta-row">
            <Link href="/app" className="btn-desk-primary">
              <span className="keycap keycap--cyan">T</span>
              <span>Launch Terminal</span>
              <ArrowRight size={14} />
            </Link>
            <a href="#builder" className="btn-desk-secondary">
              <span className="keycap keycap--emerald">C</span>
              <span>Create PQ Pair</span>
            </a>
          </div>
        </div>

        {/* RIGHT COLUMN: RETRO CLI TERMINAL PREVIEW CARD */}
        <div className="hero-cli-card" aria-label="Live API Health Verification">
          <div className="hero-cli-bar">
            <div className="hero-cli-title">
              <Terminal size={12} />
              <span>LIVE HEALTH VERIFY // ELYSIUM {ELYSIUM_CHAIN_ID}</span>
            </div>
            <button
              type="button"
              className="hero-cli-copy"
              onClick={() => copyValue("cli", cliCommand)}
              aria-label="Copy curl health command"
            >
              {copiedKey === "cli" ? (
                <>
                  <Check size={11} />
                  <span>COPIED</span>
                </>
              ) : (
                <>
                  <Copy size={11} />
                  <span>COPY CMD</span>
                </>
              )}
            </button>
          </div>

          <div className="hero-cli-cmd">
            <span className="hero-cli-prompt">$</span>
            <span>{cliCommand}</span>
          </div>

          <pre className="hero-cli-output">{healthJsonPreview}</pre>

          <div className="hero-cli-foot">
            <span>
              STATUS:{" "}
              <strong
                style={{
                  color: health?.deployed ? "var(--emerald)" : "var(--cyan)",
                }}
              >
                {health?.deployed ? "200 OK · LIVE ON-CHAIN" : "200 OK · READY"}
              </strong>
            </span>
            <span>keccak256 // w=16 // 67 chains</span>
          </div>
        </div>
      </div>

      {/* CRISP PIXEL-ICON TAGLINE BAR */}
      <div className="hero-tagline-bar">
        <div className="hero-tagline-item">
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            shapeRendering="crispEdges"
            aria-hidden="true"
          >
            <rect x="2" y="1" width="10" height="2" fill="#111315" />
            <rect x="1" y="3" width="2" height="5" fill="#111315" />
            <rect x="11" y="3" width="2" height="5" fill="#111315" />
            <rect x="3" y="8" width="2" height="2" fill="#111315" />
            <rect x="9" y="8" width="2" height="2" fill="#111315" />
            <rect x="5" y="10" width="4" height="2" fill="#111315" />
            <rect x="5" y="4" width="4" height="4" fill="#00d4ff" />
          </svg>
          <span>KECCAK256 WOTS+ CUSTODY</span>
        </div>

        <div className="hero-tagline-item">
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            shapeRendering="crispEdges"
            aria-hidden="true"
          >
            <rect x="6" y="1" width="2" height="2" fill="#111315" />
            <rect x="3" y="5" width="2" height="2" fill="#111315" />
            <rect x="9" y="5" width="2" height="2" fill="#111315" />
            <rect x="1" y="10" width="2" height="2" fill="#2df598" />
            <rect x="5" y="10" width="2" height="2" fill="#2df598" />
            <rect x="8" y="10" width="2" height="2" fill="#2df598" />
            <rect x="11" y="10" width="2" height="2" fill="#2df598" />
            <rect x="4" y="3" width="6" height="1" fill="#111315" />
            <rect x="2" y="8" width="10" height="1" fill="#111315" />
          </svg>
          <span>64-LEAF BROWSER MERKLE TREES</span>
        </div>

        <div className="hero-tagline-item">
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            shapeRendering="crispEdges"
            aria-hidden="true"
          >
            <rect x="1" y="3" width="8" height="2" fill="#111315" />
            <rect x="9" y="2" width="2" height="4" fill="#7c5cff" />
            <rect x="11" y="3" width="2" height="2" fill="#7c5cff" />
            <rect x="5" y="9" width="8" height="2" fill="#111315" />
            <rect x="3" y="8" width="2" height="4" fill="#00d4ff" />
            <rect x="1" y="9" width="2" height="2" fill="#00d4ff" />
          </svg>
          <span>ATOMIC VAULT-LOCKED RFQ</span>
        </div>

        <div className="hero-tagline-item">
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            shapeRendering="crispEdges"
            aria-hidden="true"
          >
            <rect x="2" y="2" width="10" height="10" fill="none" stroke="#111315" strokeWidth="2" />
            <rect x="5" y="5" width="4" height="4" fill="#2df598" />
          </svg>
          <span>PERMISSIONLESS PAIR FACTORY</span>
        </div>
      </div>
    </section>
  );
}

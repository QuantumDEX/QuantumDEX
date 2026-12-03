"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ExternalLink, Minus, Plus } from "lucide-react";
import { BrandMark } from "@/components/BrandMark";
import {
  ELYSIUM_CHAIN_ID,
  explorerAddressUrl,
  getPublicContractConfig,
  truncateHex,
} from "@/lib/web3";
import type { HealthResponse } from "./types";

interface FaqItem {
  q: string;
  a: string;
}

const FAQ_ITEMS: readonly FaqItem[] = [
  {
    q: "Why WOTS+ instead of standard ECDSA signatures?",
    a: "Standard secp256k1 ECDSA signatures are vulnerable to Shor's algorithm once fault-tolerant quantum computers arrive. Winternitz One-Time Signatures Plus (WOTS+) with w=16 and 67 Keccak256 chains rely solely on symmetric hash preimage resistance — preserving a 128-bit post-quantum security margin under Grover's algorithm while remaining native and gas-efficient inside the EVM.",
  },
  {
    q: "If someone steals my MetaMask private key, can they drain my Quantum Vault?",
    a: "No. Once you register a WOTS+ Merkle root and hold balances in QuantumQuoteVault, withdrawals require a valid 67-chain WOTS+ proof verified against your on-chain Merkle root, and rotating an active funded keyset reverts with RotationRequiresPQProof() unless authorized by a current WOTS+ proof. An attacker holding only your ECDSA key cannot forge a WOTS+ signature or hijack your vaulted funds.",
  },
  {
    q: "What happens when I use all 64 leaves in my browser keyset?",
    a: "Each WOTS+ leaf is strictly one-time-use and tracked via a single-slot uint256 leaf-burn bitmap on-chain. Before consuming leaf #63, reserve your final unused leaf to sign a QuantumQuoteVault.rotateKeysetWithPQProof transaction that commits a fresh 64-leaf Merkle root and bumps your account epoch — keeping custody seamless and uninterrupted.",
  },
  {
    q: "Why do I still need a regular wallet or relayer to pay EVM gas?",
    a: "EVM Layer-1/Layer-2 execution currently requires an outer transaction sender to pay gas in native HYPE. Quantum DEX cleanly separates gas transport from custody and trade authorization: any fresh EOA or third-party relayer can submit withdrawWithPQProof or fillQuantumQuote transactions, because authorization comes strictly from the WOTS+ Merkle proof rather than msg.sender.",
  },
  {
    q: "How can I independently verify Solidity <-> TypeScript cryptographic parity?",
    a: "Both contracts/src/WOTSPlusVerifier.sol and src/lib/wots.ts share an identical 71-byte domain-separated Keccak256 chain step layout (pubSeed || leafIndex || chainIdx || step || x). You can run npx tsx scripts/test-wots-parity.ts locally, inspect live proofs via POST /api/verify, or test any digest interactively inside the Terminal's Live WOTS+ Inspector (/app?tab=verify).",
  },
  {
    q: "How do I list a new token or Montra pair on Quantum DEX?",
    a: "Pair creation is 100% permissionless. Paste any Elysium ERC-20 token address (such as MONTRA at 0x063F7Cc5339f92a5FD7BaF3D22233044FdA1F327) into the Section 05 Pair Builder above or the Terminal Pair Factory (/app?tab=pairs), pick a quote asset, and call QuantumDexRouter.createPair(base, quote) in a single transaction.",
  },
];

// 4x4 ordered Bayer threshold matrix (0..15)
const BAYER_4X4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

function PixelNoiseBand() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    function draw() {
      if (!canvas || !ctx) return;
      const rect = canvas.getBoundingClientRect();
      const pixelSize = 4;
      const cols = Math.max(16, Math.ceil(rect.width / pixelSize));
      const rows = Math.max(12, Math.ceil(rect.height / pixelSize));

      canvas.width = cols;
      canvas.height = rows;

      ctx.fillStyle = "#050608";
      ctx.fillRect(0, 0, cols, rows);

      for (let y = 0; y < rows; y++) {
        // Density ramps from 0 at top to dense noise near bottom edge
        const t = y / Math.max(1, rows - 1);
        const density = Math.pow(t, 1.85) * 0.96;

        for (let x = 0; x < cols; x++) {
          const threshold = (BAYER_4X4[y & 3][x & 3] + 0.5) / 16;
          // Deterministic hash perturbation for organic pixel noise feel
          const h = ((x * 374761393 + y * 668265263) ^ (x * 1274126177)) >>> 0;
          const jitter = ((h % 100) / 100 - 0.5) * 0.22;
          const val = density + jitter;

          if (val > threshold) {
            const bandHash = (h >>> 8) % 100;
            if (bandHash < 42) {
              ctx.fillStyle = "#f2f4f0"; // chalk
            } else if (bandHash < 76) {
              ctx.fillStyle = "#00d4ff"; // quantum cyan
            } else {
              ctx.fillStyle = "#2df598"; // phosphor emerald
            }
            ctx.fillRect(x, y, 1, 1);
          }
        }
      }
    }

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  return (
    <div className="footer-noise-wrap" aria-hidden="true">
      <canvas ref={canvasRef} className="footer-noise-canvas" />
    </div>
  );
}

interface FaqFooterSectionProps {
  health: HealthResponse | null;
}

export function FaqFooterSection({ health }: FaqFooterSectionProps) {
  const [openIndex, setOpenIndex] = useState<number | null>(0);
  const publicConfig = getPublicContractConfig();

  const routerAddress =
    health?.routerAddress || publicConfig.routerAddress || "";
  const vaultAddress = health?.vaultAddress || publicConfig.vaultAddress || "";

  return (
    <>
      {/* SECTION 07A: FAQ ACCORDION */}
      <section className="desk-section" aria-label="Frequent Questions">
        <div className="desk-section-bar">
          <div className="desk-eyebrow-group">
            <span className="desk-step-badge">07</span>
            <span className="desk-eyebrow-label">
              FREQUENT QUESTIONS // PROTOCOL &amp; SECURITY MODEL
            </span>
          </div>
          <span className="desk-section-meta">6 TECHNICAL ANSWERS</span>
        </div>

        <div className="faq-list">
          {FAQ_ITEMS.map((item, idx) => {
            const isOpen = openIndex === idx;
            return (
              <div
                key={item.q}
                className="faq-row"
                data-open={isOpen ? "true" : "false"}
              >
                <button
                  type="button"
                  className="faq-trigger"
                  aria-expanded={isOpen}
                  onClick={() => setOpenIndex(isOpen ? null : idx)}
                >
                  <span className="faq-num">
                    {String(idx + 1).padStart(2, "0")}
                  </span>
                  <span className="faq-question">{item.q}</span>
                  <span className="faq-toggle-box" aria-hidden="true">
                    {isOpen ? <Minus size={14} /> : <Plus size={14} />}
                  </span>
                </button>
                {isOpen && (
                  <div className="faq-answer">
                    <p>{item.a}</p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* SECTION 07B: OBSIDIAN FOOTER + FULL-BLEED 1-BIT PIXEL NOISE BAND */}
      <footer className="obsidian-footer">
        <div className="obsidian-footer-inner">
          <div className="footer-brand-col">
            <div className="footer-brand-dark">
              <BrandMark size={30} />
            </div>
            <p className="footer-tagline">
              Hash-based WOTS+ post-quantum RFQ trading and Merkle vault custody
              on Elysium (Chain {ELYSIUM_CHAIN_ID}). Pure Keccak256 verification
              — zero elliptic-curve custody risk.
            </p>
          </div>

          <div className="footer-links-col">
            <div className="footer-col-title">PROTOCOL</div>
            <div className="footer-link-list">
              <Link href="/app" className="footer-link">
                Launch Terminal (/app)
              </Link>
              <Link href="/app?tab=locker" className="footer-link">
                Montra Token Locker
              </Link>
              <Link href="/app?tab=htlc" className="footer-link">
                Cross-Chain Atomic Swaps
              </Link>
              <Link href="/app?tab=verify" className="footer-link">
                Live WOTS+ Inspector
              </Link>
              <Link href="/docs" className="footer-link">
                Cryptographic Spec &amp; SDK (/docs)
              </Link>
            </div>
          </div>

          <div className="footer-links-col">
            <div className="footer-col-title">ON-CHAIN &amp; SOCIAL</div>
            <div className="footer-link-list">
              {vaultAddress ? (
                <a
                  href={explorerAddressUrl(vaultAddress)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="footer-link"
                >
                  <span>Vault: {truncateHex(vaultAddress, 8, 6)}</span>
                  <ExternalLink size={11} />
                </a>
              ) : (
                <span className="footer-link-muted">
                  Vault: Awaiting Broadcast
                </span>
              )}

              {routerAddress ? (
                <a
                  href={explorerAddressUrl(routerAddress)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="footer-link"
                >
                  <span>Router: {truncateHex(routerAddress, 8, 6)}</span>
                  <ExternalLink size={11} />
                </a>
              ) : (
                <span className="footer-link-muted">
                  Router: Awaiting Broadcast
                </span>
              )}

              <a
                href={explorerAddressUrl(publicConfig.lockerAddress)}
                target="_blank"
                rel="noopener noreferrer"
                className="footer-link"
              >
                <span>Locker: {truncateHex(publicConfig.lockerAddress, 8, 6)}</span>
                <ExternalLink size={11} />
              </a>

              <a
                href={explorerAddressUrl(publicConfig.htlcAddress)}
                target="_blank"
                rel="noopener noreferrer"
                className="footer-link"
              >
                <span>HTLC: {truncateHex(publicConfig.htlcAddress, 8, 6)}</span>
                <ExternalLink size={11} />
              </a>

              <a
                href={publicConfig.socialXUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="footer-link footer-x-link"
                aria-label="Follow @QntmDex on X"
              >
                <span className="keycap keycap--cyan">X</span>
                <span>@QntmDex</span>
                <ExternalLink size={11} />
              </a>

              <a
                href={publicConfig.githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="footer-link"
                aria-label="Quantum DEX source code on GitHub"
              >
                <span className="keycap keycap--emerald">G</span>
                <span>GitHub</span>
                <ExternalLink size={11} />
              </a>

              <a
                href={`${publicConfig.githubUrl}/issues`}
                target="_blank"
                rel="noopener noreferrer"
                className="footer-link"
                aria-label="Contribute to Quantum DEX via GitHub Issues"
              >
                <span className="keycap keycap--chalk">P</span>
                <span>Contribute</span>
                <ExternalLink size={11} />
              </a>
            </div>
          </div>
        </div>

        <div className="footer-status-strip">
          <div className="footer-status-left">
            <span
              className="hero-status-dot"
              data-live={health?.rpcReachable ? "true" : "false"}
            />
            <span>
              ELYSIUM CHAIN {ELYSIUM_CHAIN_ID} //{" "}
              {health?.blockNumber
                ? `BLOCK #${Number(health.blockNumber).toLocaleString()}`
                : "RPC SYNCING"}
            </span>
          </div>
          <div className="footer-status-right">
            <span>WOTS+ KECCAK256 · w=16 · 67 CHAINS · HEIGHT 6</span>
          </div>
        </div>

        <PixelNoiseBand />
      </footer>
    </>
  );
}

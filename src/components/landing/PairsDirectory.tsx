"use client";

import React, { useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Copy, ExternalLink } from "lucide-react";
import {
  CLIENT_TOKEN_MAP,
  ELYSIUM_CHAIN_ID,
  explorerAddressUrl,
  truncateHex,
} from "@/lib/web3";
import type { LivePairItem, PairsResponse } from "./types";

interface PairsDirectoryProps {
  pairsData: PairsResponse | null;
  loading: boolean;
}

function resolveSymbol(addr: string, apiSymbol: string | null): string {
  if (apiSymbol) return apiSymbol;
  const preset = CLIENT_TOKEN_MAP[addr.toLowerCase()];
  if (preset) return preset.symbol;
  return truncateHex(addr, 6, 4);
}

function isKhypeWhypePair(pair: LivePairItem): boolean {
  const base = (
    pair.baseSymbol ||
    CLIENT_TOKEN_MAP[pair.baseToken.toLowerCase()]?.symbol ||
    ""
  ).toLowerCase();
  const quote = (
    pair.quoteSymbol ||
    CLIENT_TOKEN_MAP[pair.quoteToken.toLowerCase()]?.symbol ||
    ""
  ).toLowerCase();
  return (
    (base === "khype" && quote === "whype") ||
    (base === "whype" && quote === "khype")
  );
}

export function PairsDirectory({ pairsData, loading }: PairsDirectoryProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const pairs = pairsData?.pairs ?? [];
  const khypeRef = pairsData?.referencePrices?.[0] ?? null;

  async function handleCopy(pairId: string) {
    try {
      await navigator.clipboard.writeText(pairId);
      setCopiedId(pairId);
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === pairId ? null : curr));
      }, 1700);
    } catch {
      // Clipboard blocked
    }
  }

  return (
    <section
      className="desk-section"
      aria-label="Live On-Chain Quote Pairs Directory"
    >
      <div className="desk-section-bar">
        <div className="desk-eyebrow-group">
          <span className="desk-step-badge">04</span>
          <span className="desk-eyebrow-label">
            LIVE QUOTE PAIRS ON ELYSIUM // {pairs.length} ON-CHAIN
          </span>
        </div>

        <Link href="/app?tab=pairs" className="btn-desk-outline">
          <span>Open Terminal / Explore all</span>
          <ArrowRight size={13} />
        </Link>
      </div>

      <div className="pairs-dir-body">
        {loading && pairs.length === 0 ? (
          <div className="pairs-dir-grid">
            {[0, 1, 2].map((skeleton) => (
              <div key={skeleton} className="pair-dir-card pair-dir-card--muted">
                <div className="pair-dir-title">QUERYING ROUTER...</div>
                <div className="pair-dir-meta">
                  Reading QuantumDexRouter.getPairs() on Elysium {ELYSIUM_CHAIN_ID}
                </div>
              </div>
            ))}
          </div>
        ) : pairs.length === 0 ? (
          <div className="pairs-empty-box">
            <div>
              <strong>No pairs returned from QuantumDexRouter yet.</strong>
            </div>
            <p style={{ margin: "6px 0 0", color: "var(--desk-muted)" }}>
              {pairsData?.rpcError
                ? `RPC notice: ${pairsData.rpcError}`
                : "Deploy the first permissionless post-quantum quote pair in Section 05 below or inside the Terminal."}
            </p>
          </div>
        ) : (
          <div className="pairs-dir-grid">
            {pairs.map((pair, idx) => {
              const baseSym = resolveSymbol(pair.baseToken, pair.baseSymbol);
              const quoteSym = resolveSymbol(pair.quoteToken, pair.quoteSymbol);
              const showAeroRef = Boolean(khypeRef && isKhypeWhypePair(pair));
              const isKhypeBase = baseSym.toLowerCase() === "khype";

              return (
                <article key={pair.pairId} className="pair-dir-card">
                  <div className="pair-dir-card-top">
                    <span className="pair-dir-index">
                      PAIR #{String(idx + 1).padStart(2, "0")}
                    </span>
                    <span className="pair-dir-fills">
                      {pair.totalFills} FILLS
                    </span>
                  </div>

                  <h3 className="pair-dir-title">
                    {baseSym} <span className="pair-dir-slash">/</span>{" "}
                    {quoteSym}
                  </h3>

                  <div className="pair-dir-id-row">
                    <span className="pair-dir-id-label">PAIR ID</span>
                    <code className="pair-dir-id-val">
                      {truncateHex(pair.pairId, 10, 6)}
                    </code>
                    <button
                      type="button"
                      className="hero-icon-btn"
                      onClick={() => handleCopy(pair.pairId)}
                      aria-label={`Copy pairId for ${baseSym}/${quoteSym}`}
                      title="Copy Pair ID"
                    >
                      {copiedId === pair.pairId ? (
                        <Check size={12} />
                      ) : (
                        <Copy size={12} />
                      )}
                    </button>
                  </div>

                  {showAeroRef && khypeRef && (
                    <a
                      href={explorerAddressUrl(khypeRef.poolAddress)}
                      target="_blank"
                      rel="noreferrer"
                      className="pair-dir-ref-badge"
                    >
                      <span className="pair-dir-ref-dot" />
                      <span>
                        AERO SPOT:{" "}
                        {isKhypeBase
                          ? `1 kHYPE = ${khypeRef.whypePerKhype.toFixed(5)} WHYPE`
                          : `1 WHYPE = ${khypeRef.khypePerWhype.toFixed(5)} kHYPE`}
                      </span>
                      <ExternalLink size={10} />
                    </a>
                  )}

                  <div className="pair-dir-foot">
                    <span className="pair-dir-tokens">
                      {truncateHex(pair.baseToken, 6, 4)} ·{" "}
                      {truncateHex(pair.quoteToken, 6, 4)}
                    </span>
                    <Link href="/app?tab=trade" className="pair-dir-trade-link">
                      <span>Trade Pair</span>
                      <ArrowRight size={12} />
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

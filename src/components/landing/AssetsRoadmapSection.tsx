"use client";

import React, { useMemo, useState } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import {
  CLIENT_TOKEN_PRESETS,
  explorerAddressUrl,
  truncateHex,
} from "@/lib/web3";
import type { PairsResponse } from "./types";

type AssetFilter = "All" | "Core" | "Ecosystem";

interface AssetMeta {
  symbol: string;
  name: string;
  address: string;
  decimals: number;
  category: "Core" | "Ecosystem";
}

const VERIFIED_ASSETS: readonly AssetMeta[] = CLIENT_TOKEN_PRESETS.map((t) => ({
  symbol: t.symbol,
  name: t.name,
  address: t.address,
  decimals: t.decimals,
  category:
    t.symbol === "WHYPE" || t.symbol === "USDC" ? "Core" : "Ecosystem",
}));

const ROADMAP_ITEMS = [
  {
    code: "R-01",
    title: "Persistent Postgres Quote Relayer",
    summary:
      "Multi-region RFQ persistence, indexed maker quote books, and sub-second WebSocket proof distribution across Elysium relays.",
  },
  {
    code: "R-02",
    title: "Multi-Fill Batch WOTS+ Verification",
    summary:
      "Amortized calldata settlement letting takers sweep multiple hash-authenticated maker quotes in a single atomic transaction.",
  },
  {
    code: "R-03",
    title: "Variable-Height XMSS / SPHINCS+ Keysets",
    summary:
      "High-frequency maker trees scaling beyond 64-256 leaves for institutional post-quantum market making without frequent epoch rotation.",
  },
  {
    code: "R-04",
    title: "Native $QNTM Fee Routing & Relayer Incentives",
    summary:
      "Protocol fee routing and permissionless gas-relayer incentive mechanics for WOTS+ proof submission, activating post-launch.",
  },
] as const;

interface AssetsRoadmapSectionProps {
  pairsData: PairsResponse | null;
}

export function AssetsRoadmapSection({ pairsData }: AssetsRoadmapSectionProps) {
  const [filter, setFilter] = useState<AssetFilter>("All");
  const [copiedAddr, setCopiedAddr] = useState<string | null>(null);

  const pairCountsByAddress = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const pair of pairsData?.pairs ?? []) {
      const b = pair.baseToken.toLowerCase();
      const q = pair.quoteToken.toLowerCase();
      counts[b] = (counts[b] ?? 0) + 1;
      if (q !== b) {
        counts[q] = (counts[q] ?? 0) + 1;
      }
    }
    return counts;
  }, [pairsData]);

  const filteredAssets = useMemo(() => {
    if (filter === "All") return VERIFIED_ASSETS;
    return VERIFIED_ASSETS.filter((a) => a.category === filter);
  }, [filter]);

  async function handleCopy(address: string) {
    try {
      await navigator.clipboard.writeText(address);
      setCopiedAddr(address);
      window.setTimeout(() => {
        setCopiedAddr((curr) => (curr === address ? null : curr));
      }, 1700);
    } catch {
      // Clipboard blocked
    }
  }

  return (
    <section
      className="desk-section"
      aria-label="Verified Elysium Assets and Protocol Roadmap"
    >
      {/* TOP PART: VERIFIED ELYSIUM ASSETS */}
      <div className="desk-section-bar">
        <div className="desk-eyebrow-group">
          <span className="desk-step-badge">06</span>
          <span className="desk-eyebrow-label">VERIFIED ELYSIUM ASSETS</span>
        </div>

        <div
          className="asset-filter-row"
          role="tablist"
          aria-label="Filter verified assets"
        >
          {(["All", "Core", "Ecosystem"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={filter === tab}
              className="asset-filter-pill"
              data-active={filter === tab}
              onClick={() => setFilter(tab)}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      <div className="assets-grid">
        {filteredAssets.map((asset) => {
          const liveCount = pairCountsByAddress[asset.address.toLowerCase()] ?? 0;
          return (
            <article key={asset.address} className="asset-card">
              <div className="asset-card-top">
                <span className="asset-cat-badge">{asset.category}</span>
                <span className="asset-dec-tag">{asset.decimals} DEC</span>
              </div>

              <h3 className="asset-symbol">{asset.symbol}</h3>
              <div className="asset-name">{asset.name}</div>

              <div className="asset-ca-row">
                <code>{truncateHex(asset.address, 6, 4)}</code>
                <div className="hero-contract-actions">
                  <button
                    type="button"
                    className="hero-icon-btn"
                    onClick={() => handleCopy(asset.address)}
                    aria-label={`Copy ${asset.symbol} contract address`}
                    title="Copy Address"
                  >
                    {copiedAddr === asset.address ? (
                      <Check size={12} />
                    ) : (
                      <Copy size={12} />
                    )}
                  </button>
                  <a
                    href={explorerAddressUrl(asset.address)}
                    target="_blank"
                    rel="noreferrer"
                    className="hero-icon-btn"
                    aria-label={`View ${asset.symbol} on Blockscout`}
                    title="View on Blockscout"
                  >
                    <ExternalLink size={12} />
                  </a>
                </div>
              </div>

              <div className="asset-card-foot">
                <span className="asset-pair-label">LIVE PAIRS</span>
                <strong className="asset-pair-count">
                  {pairsData ? liveCount : "--"}
                </strong>
              </div>
            </article>
          );
        })}
      </div>

      {/* BOTTOM PART: NEXT UP · PROTOCOL ROADMAP */}
      <div className="roadmap-divider-bar">
        <span className="desk-eyebrow-label">NEXT UP · PROTOCOL ROADMAP</span>
        <span className="desk-section-meta">
          ARCHITECTURAL MILESTONES (NOT YET LIVE)
        </span>
      </div>

      <div className="roadmap-grid">
        {ROADMAP_ITEMS.map((item) => (
          <article key={item.code} className="roadmap-card">
            <div className="roadmap-card-top">
              <span className="roadmap-code">{item.code}</span>
              <span className="roadmap-upcoming-badge">UPCOMING</span>
            </div>
            <h3 className="roadmap-title">{item.title}</h3>
            <p className="roadmap-summary">{item.summary}</p>
          </article>
        ))}
      </div>
    </section>
  );
}

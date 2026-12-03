"use client";

import React, { useState } from "react";
import { Check, Copy, ExternalLink, ShieldCheck } from "lucide-react";
import {
  ELYSIUM_CHAIN_ID,
  explorerAddressUrl,
  getPublicContractConfig,
  truncateHex,
} from "@/lib/web3";
import type { HealthResponse } from "@/components/landing/types";

const DEFAULT_VAULT_ADDRESS = "0x1957f8eA5E6bbcF26d5D06C735CF9231FF4Eb05f";
const DEFAULT_ROUTER_ADDRESS = "0xEd547718Cc99e322fbD777363CeE88a75dD2C06c";

interface ContractItem {
  id: string;
  name: string;
  role: string;
  badge: string;
  accent: "cyan" | "emerald" | "violet" | "amber";
  address: string;
  inlineNote?: string;
}

interface VerifiedContractsStripProps {
  health: HealthResponse | null;
}

export function VerifiedContractsStrip({ health }: VerifiedContractsStripProps) {
  const publicConfig = getPublicContractConfig();
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const vaultAddress =
    health?.vaultAddress || publicConfig.vaultAddress || DEFAULT_VAULT_ADDRESS;
  const routerAddress =
    health?.routerAddress ||
    publicConfig.routerAddress ||
    DEFAULT_ROUTER_ADDRESS;
  const lockerAddress = publicConfig.lockerAddress;
  const htlcAddress = publicConfig.htlcAddress;

  const contracts: readonly ContractItem[] = [
    {
      id: "verifier",
      name: "WOTSPlusVerifier",
      role: "67-Chain Keccak256 Library",
      badge: "INLINE LIB",
      accent: "cyan",
      address: vaultAddress,
      inlineNote: "Embedded in Vault & Locker",
    },
    {
      id: "vault",
      name: "QuantumQuoteVault",
      role: "PQ Custody & uint256 Bitmap",
      badge: "CUSTODY",
      accent: "cyan",
      address: vaultAddress,
    },
    {
      id: "router",
      name: "QuantumDexRouter",
      role: "Atomic RFQ & Pair Factory",
      badge: "SETTLEMENT",
      accent: "violet",
      address: routerAddress,
    },
    {
      id: "locker",
      name: "QuantumTokenLocker",
      role: "WOTS+ Timelocks & Auto-Pair",
      badge: "HARDENING",
      accent: "amber",
      address: lockerAddress,
    },
    {
      id: "htlc",
      name: "QuantumHTLC",
      role: "Zero-Bridge Atomic Swaps",
      badge: "CROSS-CHAIN",
      accent: "emerald",
      address: htlcAddress,
    },
  ];

  async function handleCopy(id: string, address: string) {
    try {
      await navigator.clipboard.writeText(address);
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === id ? null : curr));
      }, 1600);
    } catch {
      // Clipboard blocked
    }
  }

  return (
    <section
      id="verified-contracts"
      className="vcs-section"
      aria-label="Verified Contracts on Elysium 99901"
    >
      <div className="vcs-header">
        <div className="vcs-header-left">
          <ShieldCheck size={14} className="vcs-header-icon" />
          <span className="vcs-eyebrow">
            VERIFIED CONTRACTS // ELYSIUM CHAIN {ELYSIUM_CHAIN_ID}
          </span>
        </div>
        <div className="vcs-header-right">
          <span className="vcs-count-pill">5 / 5 LIVE ON-CHAIN</span>
          <a
            href={`${publicConfig.githubUrl}/tree/main/contracts/src`}
            target="_blank"
            rel="noopener noreferrer"
            className="vcs-source-link"
          >
            <span>Solidity Source</span>
            <ExternalLink size={11} />
          </a>
        </div>
      </div>

      <div className="vcs-grid">
        {contracts.map((item) => (
          <article
            key={item.id}
            className={`vcs-card vcs-card--${item.accent}`}
          >
            <div className="vcs-card-top">
              <span className={`vcs-badge vcs-badge--${item.accent}`}>
                {item.badge}
              </span>
              <span className="vcs-live-dot" title="Live on Elysium 99901" />
            </div>

            <h3 className="vcs-name">{item.name}</h3>
            <div className="vcs-role">
              {item.role}
              {item.inlineNote ? ` · ${item.inlineNote}` : ""}
            </div>

            <div className="vcs-addr-bar">
              <code className="vcs-addr" title={item.address}>
                {truncateHex(item.address, 8, 6)}
              </code>
              <div className="vcs-actions">
                <button
                  type="button"
                  className="vcs-action-btn"
                  onClick={() => void handleCopy(item.id, item.address)}
                  aria-label={`Copy ${item.name} address`}
                  title={`Copy ${item.address}`}
                >
                  {copiedId === item.id ? (
                    <Check size={12} />
                  ) : (
                    <Copy size={12} />
                  )}
                </button>
                <a
                  href={explorerAddressUrl(item.address)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="vcs-action-btn"
                  aria-label={`View ${item.name} on Blockscout`}
                  title="Inspect on Elysium Blockscout"
                >
                  <ExternalLink size={12} />
                </a>
              </div>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

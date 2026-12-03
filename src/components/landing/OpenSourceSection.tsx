"use client";

import React from "react";
import { ArrowRight, ExternalLink } from "lucide-react";
import { getPublicContractConfig } from "@/lib/web3";

interface EngineeringTrack {
  code: string;
  tag: string;
  title: string;
  description: string;
}

const ENGINEERING_TRACKS: readonly EngineeringTrack[] = [
  {
    code: "01",
    tag: "SOLIDITY / YUL",
    title: "Gas Golfing WOTS+",
    description:
      "Optimize WOTSPlusVerifier.sol assembly & calldata packing below ~83k gas.",
  },
  {
    code: "02",
    tag: "CRYPTOGRAPHY",
    title: "Stateful & Stateless Trees",
    description:
      "Prototype variable-height XMSS / SPHINCS+ verifiers for high-frequency makers.",
  },
  {
    code: "03",
    tag: "SECURITY / FOUNDRY",
    title: "Fuzzing & Formal Audits",
    description:
      "Expand Foundry invariants and Solidity <-> TypeScript parity vectors.",
  },
  {
    code: "04",
    tag: "INFRA / SDK",
    title: "Relayer & MM Tooling",
    description:
      "Build open-source market-making bots, SDKs, and multi-chain adapters.",
  },
] as const;

export function OpenSourceSection() {
  const { githubUrl } = getPublicContractConfig();
  const issuesUrl = `${githubUrl}/issues`;

  return (
    <section
      className="contrib-section"
      aria-label="Open Source Contributors — Defend Crypto"
    >
      {/* TOP BAR */}
      <div className="contrib-top-bar">
        <div className="contrib-eyebrow-badge">
          <span className="contrib-eyebrow-dot" aria-hidden="true" />
          <span>OPEN SOURCE · DEFEND CRYPTO</span>
        </div>
        <span className="contrib-top-meta">
          PUBLIC REPOSITORY // VERIFIABLE ON-CHAIN CRYPTOGRAPHY
        </span>
      </div>

      {/* OBSIDIAN EDITORIAL BANNER */}
      <div className="contrib-hero-band">
        <div className="contrib-hero-copy">
          <h2 className="contrib-headline">
            ECDSA HAS AN EXPIRATION DATE. HELP HARDEN ON-CHAIN CRYPTO.
          </h2>
          <p className="contrib-subcopy">
            Every line of Quantum DEX—Solidity WOTS+ verification, Merkle vault
            custody, and cross-language parity tests—is public and verifiable.
            If you care about keeping crypto secure past Q-Day, fork the repo
            and build with us.
          </p>
        </div>

        <div className="contrib-actions">
          <a
            href={githubUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-contrib-primary"
          >
            <span className="keycap keycap--emerald">G</span>
            <span>Contribute on GitHub</span>
            <ArrowRight size={14} />
          </a>

          <a
            href={issuesUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-contrib-secondary"
          >
            <span className="keycap keycap--cyan">P</span>
            <span>Open Issues &amp; PRs</span>
            <ExternalLink size={13} />
          </a>
        </div>
      </div>

      {/* 4 COMPACT BORDERED ENGINEERING TRACKS */}
      <div className="contrib-tracks-grid">
        {ENGINEERING_TRACKS.map((track) => (
          <article key={track.code} className="contrib-track-card">
            <div className="contrib-track-head">
              <span className="contrib-track-num">TRACK {track.code}</span>
              <span className="contrib-track-tag">{track.tag}</span>
            </div>
            <h3 className="contrib-track-title">{track.title}</h3>
            <p className="contrib-track-desc">{track.description}</p>
          </article>
        ))}
      </div>
    </section>
  );
}

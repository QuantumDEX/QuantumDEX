"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, Shield, Terminal } from "lucide-react";
import { QuantumParticleStage } from "@/components/QuantumParticleStage";
import { QuantumProofVisualizer } from "@/components/QuantumProofVisualizer";
import { ProtocolCommandDeck } from "@/components/ProtocolCommandDeck";
import { VerifiedContractsStrip } from "@/components/VerifiedContractsStrip";
import { useStageSync } from "@/components/Providers";
import { KineticHero } from "@/components/landing/KineticHero";
import { BlueprintGrid } from "@/components/landing/BlueprintGrid";
import { PairsDirectory } from "@/components/landing/PairsDirectory";
import { PairBuilderSection } from "@/components/landing/PairBuilderSection";
import { AssetsRoadmapSection } from "@/components/landing/AssetsRoadmapSection";
import { OpenSourceSection } from "@/components/landing/OpenSourceSection";
import { FaqFooterSection } from "@/components/landing/FaqFooterSection";
import type { HealthResponse, PairsResponse } from "@/components/landing/types";

const CHAPTERS = [
  {
    num: "01",
    eyebrow: "POST-QUANTUM QUOTE PAIRS",
    headline: "Eliminate Shor-vulnerable ECDSA from DEX settlement.",
    lead: "Elliptic-curve signatures on secp256k1 collapse under fault-tolerant quantum computers. Quantum DEX replaces curve-based custody and order auth with pure Keccak256 WOTS+ Merkle proofs verified on-chain on Elysium.",
    shortTitle: "Post-Quantum Quote Pairs",
    shortDesc:
      "Every vault withdrawal and maker RFQ quote is authorized strictly by hash-based Winternitz chains.",
  },
  {
    num: "02",
    eyebrow: "64 / 128 / 256-LEAF KEYSET",
    headline: "Generate up to 256 one-time keys locally. Commit one root.",
    lead: "Spin up a height-6, height-7, or height-8 WOTS+ Merkle tree directly inside your browser or Maker SDK using deterministic Keccak256 domain separation. Only the 32-byte Merkle root and pubSeed touch Elysium.",
    shortTitle: "256-Leaf Browser & SDK Keyset",
    shortDesc:
      "Single-slot uint256 leaf-burn bitmap guarantees each one-time leaf can never be replayed.",
  },
  {
    num: "03",
    eyebrow: "HASH-VERIFIED & SEALED RFQ",
    headline: "67 Winternitz chains. Public or AES-256-GCM sealed fills.",
    lead: "Makers sign off-chain RFQ quotes across 64 digest nibbles + 3 checksum nibbles (w=16) or seal them client-side with Keccak256 commitments and #key= links. Takers settle atomically through QuantumDexRouter.",
    shortTitle: "Hash-Verified & Sealed RFQ",
    shortDesc:
      "95.2k median gas for full 67-chain WOTS+ verification directly inside the EVM.",
  },
  {
    num: "04",
    eyebrow: "LOCKS & ZERO-BRIDGE HTLC",
    headline: "Harden Montra tokens and swap cross-chain with pure hashes.",
    lead: "Lock any Elysium ERC-20 behind QuantumTokenLocker with 1-tx pair auto-registration, or execute zero-bridge native HYPE and ERC-20 atomic swaps across EVM chains via QuantumHTLC.",
    shortTitle: "WOTS+ Locks & Atomic Swaps",
    shortDesc:
      "Zero bridge multisigs, zero ECDSA validators, 100% relayer-agnostic claims and unlocks.",
  },
] as const;

const STICKY_TOP_OFFSET = 70;

export default function LandingPage() {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const { setActiveScene, setScrollProgress } = useStageSync();

  const [activeChapter, setActiveChapter] = useState(0);
  const [morphProgress, setMorphProgress] = useState(0);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [pairsData, setPairsData] = useState<PairsResponse | null>(null);
  const [loadingPairs, setLoadingPairs] = useState(true);
  const [proofTriggerNonce, setProofTriggerNonce] = useState(0);

  const fetchTelemetry = useCallback(async () => {
    try {
      const [hRes, pRes] = await Promise.all([
        fetch("/api/health", { cache: "no-store" }),
        fetch("/api/pairs", { cache: "no-store" }),
      ]);
      if (hRes.ok) {
        setHealth((await hRes.json()) as HealthResponse);
      }
      if (pRes.ok) {
        setPairsData((await pRes.json()) as PairsResponse);
      }
    } catch {
      // Handled cleanly in UI
    } finally {
      setLoadingPairs(false);
    }
  }, []);

  useEffect(() => {
    function handleScroll() {
      const el = scrollContainerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const scrollable = Math.max(
        1,
        el.offsetHeight - Math.max(320, window.innerHeight - STICKY_TOP_OFFSET)
      );
      const passed = Math.max(
        0,
        Math.min(scrollable, STICKY_TOP_OFFSET - rect.top)
      );
      const ratio = passed / scrollable;
      const continuous = ratio * 3;
      const idx = Math.max(0, Math.min(3, Math.round(continuous)));

      setMorphProgress(continuous);
      setActiveChapter(idx);
      setActiveScene(idx);
      setScrollProgress(ratio);
    }

    handleScroll();
    window.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener("resize", handleScroll);
    return () => {
      window.removeEventListener("scroll", handleScroll);
      window.removeEventListener("resize", handleScroll);
    };
  }, [setActiveScene, setScrollProgress]);

  useEffect(() => {
    fetchTelemetry();
    const timer = window.setInterval(fetchTelemetry, 20_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [fetchTelemetry]);

  function scrollToChapter(idx: number) {
    setActiveChapter(idx);
    setActiveScene(idx);
    setMorphProgress(idx);

    const el = scrollContainerRef.current;
    if (!el) return;
    const isDesktop = window.innerWidth >= 1024;
    if (!isDesktop) return;

    const scrollable = Math.max(
      1,
      el.offsetHeight - Math.max(320, window.innerHeight - STICKY_TOP_OFFSET)
    );
    const elTop = el.getBoundingClientRect().top + window.scrollY;
    const targetY = Math.max(
      0,
      elTop - STICKY_TOP_OFFSET + (scrollable * idx) / 3
    );
    window.scrollTo({ top: targetY, behavior: "smooth" });
  }

  const chapter = CHAPTERS[activeChapter];

  return (
    <>
      {/* SECTION 01 — TIGHTENED LIGHT DESK KINETIC HERO */}
      <KineticHero
        health={health}
        onRunLiveProof={() => setProofTriggerNonce((n) => n + 1)}
      />

      {/* HERO CENTERPIECE — LIVE INTERACTIVE KECCAK256 PROOF VISUALIZER */}
      <QuantumProofVisualizer
        triggerNonce={proofTriggerNonce}
        routerAddress={health?.routerAddress}
      />

      {/* SECTION 02 — LIVE 4-MODULE PROTOCOL COMMAND DECK */}
      <ProtocolCommandDeck />

      {/* VERIFIED 5-CONTRACT ELYSIUM STRIP */}
      <VerifiedContractsStrip health={health} />

      {/* SECTION 03 — DARK 3D PARTICLE THEATER */}
      <section
        className="obsidian-stage"
        aria-label="Interactive 3D Post-Quantum Architecture Theater"
      >
        <div className="theater-section-strip">
          <div className="desk-eyebrow-group">
            <span className="step-square">03</span>
            <span className="step-eyebrow">
              3D PARTICLE ARCHITECTURE THEATER // SCROLL TO MORPH
            </span>
          </div>
          <span className="theater-strip-meta">
            CHAPTER {chapter.num} / 04 · SYNCED WITH BAYER INSPECTOR
          </span>
        </div>

        <div ref={scrollContainerRef} className="theater-scroll-shell">
          <div className="theater-sticky">
            {/* LEFT NARRATIVE COLUMN */}
            <div className="theater-narrative">
              <div>
                <div className="theater-hero-meta">
                  <span className="step-square">{chapter.num}</span>
                  <span className="step-eyebrow">{chapter.eyebrow}</span>
                </div>

                <h2 className="theater-headline">{chapter.headline}</h2>
                <p className="theater-lead">{chapter.lead}</p>

                <div
                  className="chapter-list"
                  role="tablist"
                  aria-label="Protocol Architecture Chapters"
                >
                  {CHAPTERS.map((item, idx) => {
                    const isActive = idx === activeChapter;
                    return (
                      <button
                        key={item.num}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        className="chapter-row"
                        data-active={isActive}
                        onClick={() => scrollToChapter(idx)}
                      >
                        <div className="chapter-row-top">
                          <span>
                            {item.num} // {item.eyebrow}
                          </span>
                          <span>{isActive ? "ACTIVE" : "SELECT"}</span>
                        </div>
                        <div className="chapter-row-title">
                          {item.shortTitle}
                        </div>
                        {isActive && (
                          <p className="chapter-row-desc">{item.shortDesc}</p>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="theater-actions">
                <Link href="/app" className="btn-stage-primary">
                  <Terminal size={14} />
                  <span>Open PQ Terminal</span>
                  <ArrowRight size={14} />
                </Link>
                <Link href="/app?tab=verify" className="btn-stage-secondary">
                  <Shield size={14} />
                  <span>Test Live WOTS+ Proof</span>
                </Link>
              </div>
            </div>

            {/* RIGHT 3D POINT-CLOUD ENGINE */}
            <QuantumParticleStage
              morphProgress={morphProgress}
              activeChapter={activeChapter}
            />
          </div>
        </div>
      </section>

      {/* INTERACTIVE BLUEPRINT GRID */}
      <BlueprintGrid />

      {/* LIVE ON-CHAIN PAIRS DIRECTORY */}
      <PairsDirectory pairsData={pairsData} loading={loadingPairs} />

      {/* EMBEDDED ON-PAGE PQ PAIR BUILDER (#builder) */}
      <PairBuilderSection
        health={health}
        pairsData={pairsData}
        onPairCreated={fetchTelemetry}
      />

      {/* SUPPORTED ELYSIUM ASSETS + NEXT UP ROADMAP GRID */}
      <AssetsRoadmapSection pairsData={pairsData} />

      {/* OPEN-SOURCE CONTRIBUTOR CALLOUT */}
      <OpenSourceSection />

      {/* FAQ ACCORDION + FULL-BLEED PIXEL-NOISE FOOTER */}
      <FaqFooterSection health={health} />
    </>
  );
}

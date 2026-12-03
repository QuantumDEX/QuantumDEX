"use client";

import React, { useState } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

interface BlueprintStage {
  code: "03.1" | "03.2" | "03.3";
  stepNum: number;
  shortLabel: string;
  title: string;
  description: string;
  contractRef: string;
  highlightTag: string;
}

const BLUEPRINT_STAGES: readonly BlueprintStage[] = [
  {
    code: "03.1",
    stepNum: 1,
    shortLabel: "Keyset Commitment",
    title: "Keyset Commitment",
    description:
      "Browser generates 64 one-time WOTS+ leaves (Keccak256) and registers only the 32-byte Merkle root and pubSeed on QuantumQuoteVault. Private chain preimages stay strictly local.",
    contractRef: "QuantumQuoteVault.registerKeyset(root, pubSeed, 6)",
    highlightTag: "LOCAL KEYGEN // 32B ROOT COMMIT",
  },
  {
    code: "03.2",
    stepNum: 2,
    shortLabel: "Hash-Signed RFQ Quotes",
    title: "Hash-Signed RFQ Quotes",
    description:
      "Makers sign structured quote digests across 67 Winternitz chains (w=16) with zero elliptic-curve recovery; takers inspect proofs and live quote payloads via /api/quotes.",
    contractRef: "POST /api/quotes // 64 digest + 3 checksum chains",
    highlightTag: "OFF-CHAIN RELAY // 67-CHAIN PROOF",
  },
  {
    code: "03.3",
    stepNum: 3,
    shortLabel: "Atomic Settlement & Leaf Burn",
    title: "Atomic Settlement & Leaf Burn",
    description:
      "QuantumDexRouter.fillQuantumQuote verifies the Merkle proof on-chain, flips the uint256 leaf-burn bitmap bit, and keeps maker proceeds quantum-locked inside the Vault.",
    contractRef: "QuantumDexRouter.fillQuantumQuote(quote, proof)",
    highlightTag: "ON-CHAIN VERIFY // BITMAP BURN",
  },
];

export function BlueprintGrid() {
  const [activeIdx, setActiveIdx] = useState(0);
  const active = BLUEPRINT_STAGES[activeIdx];

  return (
    <section
      className="desk-section"
      aria-label="Interactive Protocol Blueprint"
    >
      <div className="desk-section-bar">
        <div className="desk-eyebrow-group">
          <span className="desk-step-badge">03</span>
          <span className="desk-eyebrow-label">
            INTERACTIVE PROTOCOL BLUEPRINT // WOTS+ EXECUTION PATH
          </span>
        </div>
        <Link href="/docs" className="desk-inline-link">
          <span>Read Full Cryptographic Spec</span>
          <ArrowRight size={13} />
        </Link>
      </div>

      <div className="blueprint-grid">
        {/* LEFT COLUMN (2x1 STACKED CELLS) */}
        <div className="blueprint-left-col">
          {/* TOP-LEFT CELL: GIANT STEP NUMBER + TABS + 1-2-3 PROGRESS */}
          <div className="blueprint-narrative-cell">
            <div className="blueprint-step-header">
              <div className="blueprint-giant-num">{active.code}</div>

              <div
                className="blueprint-progress"
                aria-label="Blueprint stage progress"
              >
                {BLUEPRINT_STAGES.map((stage, idx) => (
                  <React.Fragment key={stage.code}>
                    <button
                      type="button"
                      className="blueprint-progress-node"
                      data-active={idx === activeIdx}
                      data-passed={idx < activeIdx}
                      onClick={() => setActiveIdx(idx)}
                      aria-label={`Select stage ${stage.code} ${stage.title}`}
                    >
                      {stage.stepNum}
                    </button>
                    {idx < BLUEPRINT_STAGES.length - 1 && (
                      <span
                        className="blueprint-progress-rail"
                        data-passed={idx < activeIdx}
                        aria-hidden="true"
                      />
                    )}
                  </React.Fragment>
                ))}
              </div>
            </div>

            {/* CLICKABLE STEP TABS */}
            <div
              className="blueprint-tabs"
              role="tablist"
              aria-label="Protocol Blueprint Stages"
            >
              {BLUEPRINT_STAGES.map((stage, idx) => (
                <button
                  key={stage.code}
                  type="button"
                  role="tab"
                  aria-selected={idx === activeIdx}
                  className="blueprint-tab"
                  data-active={idx === activeIdx}
                  onClick={() => setActiveIdx(idx)}
                >
                  <span className="blueprint-tab-code">{stage.code}</span>
                  <span>{stage.shortLabel}</span>
                </button>
              ))}
            </div>

            <div className="blueprint-copy">
              <div className="blueprint-tag">{active.highlightTag}</div>
              <h2 className="blueprint-title">{active.title}</h2>
              <p className="blueprint-desc">{active.description}</p>
              <div className="blueprint-call-sig">
                <code>{active.contractRef}</code>
              </div>
            </div>
          </div>

          {/* BOTTOM-LEFT CELL: 3 ENGINEERING STAT CALLOUTS */}
          <div className="blueprint-stats-row">
            <div className="blueprint-stat-cell">
              <div className="blueprint-stat-val">~83k gas</div>
              <div className="blueprint-stat-label">WOTS+ on-chain verify</div>
            </div>
            <div className="blueprint-stat-cell">
              <div className="blueprint-stat-val">67 chains</div>
              <div className="blueprint-stat-label">w=16 Keccak256</div>
            </div>
            <div className="blueprint-stat-cell">
              <div className="blueprint-stat-val">0 ECDSA</div>
              <div className="blueprint-stat-label">Pure hash auth</div>
            </div>
          </div>
        </div>

        {/* RIGHT PANE: CRISP INLINE SVG ARCHITECTURAL FLOW DIAGRAM */}
        <div className="blueprint-diagram-pane">
          <div className="blueprint-diagram-head">
            <span>EXECUTION FLOW // CLICK STAGE TO INSPECT</span>
            <span>STAGE {active.code} ACTIVE</span>
          </div>

          <div className="blueprint-svg-wrap">
            <svg
              viewBox="0 0 480 430"
              className="blueprint-svg"
              role="img"
              aria-label="Quantum DEX architectural flow from 03.1 Keyset Commitment to 03.2 Quote Relay to 03.3 Vault Settlement"
            >
              <defs>
                <pattern
                  id="bp-grid"
                  width="24"
                  height="24"
                  patternUnits="userSpaceOnUse"
                >
                  <path
                    d="M 24 0 L 0 0 0 24"
                    fill="none"
                    stroke="rgba(20, 22, 25, 0.08)"
                    strokeWidth="1"
                  />
                </pattern>
                <marker
                  id="bp-arrow-active"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#111315" />
                </marker>
                <marker
                  id="bp-arrow-muted"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#7c838b" />
                </marker>
              </defs>

              {/* ARCHITECTURAL GRID BACKGROUND */}
              <rect width="480" height="430" fill="#e9ece8" />
              <rect width="480" height="430" fill="url(#bp-grid)" />

              {/* VERTICAL SPINE CONNECTORS */}
              <line
                x1="240"
                y1="122"
                x2="240"
                y2="162"
                stroke={activeIdx >= 1 ? "#111315" : "#7c838b"}
                strokeWidth={activeIdx === 0 || activeIdx === 1 ? "2" : "1.2"}
                strokeDasharray={activeIdx >= 1 ? undefined : "4 3"}
                markerEnd={
                  activeIdx >= 1
                    ? "url(#bp-arrow-active)"
                    : "url(#bp-arrow-muted)"
                }
              />
              <rect
                x="252"
                y="131"
                width="174"
                height="18"
                fill="#f4f6f3"
                stroke="#141619"
                strokeWidth="1"
              />
              <text
                x="260"
                y="143"
                fill="#111315"
                fontFamily="var(--font-mono), monospace"
                fontSize="9.5"
              >
                32B MERKLE ROOT + PUBSEED
              </text>

              <line
                x1="240"
                y1="264"
                x2="240"
                y2="304"
                stroke={activeIdx === 2 ? "#111315" : "#7c838b"}
                strokeWidth={activeIdx === 1 || activeIdx === 2 ? "2" : "1.2"}
                strokeDasharray={activeIdx === 2 ? undefined : "4 3"}
                markerEnd={
                  activeIdx === 2
                    ? "url(#bp-arrow-active)"
                    : "url(#bp-arrow-muted)"
                }
              />
              <rect
                x="252"
                y="273"
                width="184"
                height="18"
                fill="#f4f6f3"
                stroke="#141619"
                strokeWidth="1"
              />
              <text
                x="260"
                y="285"
                fill="#111315"
                fontFamily="var(--font-mono), monospace"
                fontSize="9.5"
              >
                bytes32[67] SIG + 6-NODE PATH
              </text>

              {/* STAGE 03.1 NODE: KEYSET COMMITMENT */}
              <g
                onClick={() => setActiveIdx(0)}
                style={{ cursor: "pointer" }}
              >
                {activeIdx === 0 && (
                  <rect
                    x="32"
                    y="24"
                    width="420"
                    height="98"
                    fill="#00d4ff"
                  />
                )}
                <rect
                  x="28"
                  y="20"
                  width="420"
                  height="98"
                  fill={activeIdx === 0 ? "#050608" : "#f4f6f3"}
                  stroke="#141619"
                  strokeWidth={activeIdx === 0 ? "2" : "1.2"}
                />
                <rect
                  x="42"
                  y="34"
                  width="42"
                  height="20"
                  fill={activeIdx === 0 ? "#00d4ff" : "#141619"}
                />
                <text
                  x="63"
                  y="48"
                  textAnchor="middle"
                  fill={activeIdx === 0 ? "#050608" : "#f4f6f3"}
                  fontFamily="var(--font-mono), monospace"
                  fontSize="11"
                  fontWeight="500"
                >
                  03.1
                </text>
                <text
                  x="96"
                  y="48"
                  fill={activeIdx === 0 ? "#f2f4f0" : "#111315"}
                  fontFamily="var(--font-mono), monospace"
                  fontSize="12"
                  fontWeight="500"
                >
                  BROWSER KEYSET COMMITMENT
                </text>
                <text
                  x="42"
                  y="74"
                  fill={activeIdx === 0 ? "#c2c8d0" : "#5a6066"}
                  fontFamily="var(--font-mono), monospace"
                  fontSize="10.5"
                >
                  64 WOTS+ LEAVES (HEIGHT 6) -&gt; KECCAK256 MERKLE TREE
                </text>
                <text
                  x="42"
                  y="96"
                  fill={activeIdx === 0 ? "#00d4ff" : "#111315"}
                  fontFamily="var(--font-mono), monospace"
                  fontSize="10"
                >
                  [CLIENT LOCAL] secret preimages never leave device
                </text>
                {/* Mini Merkle icon on right */}
                <g transform="translate(382, 42)">
                  <rect
                    x="18"
                    y="0"
                    width="10"
                    height="10"
                    fill={activeIdx === 0 ? "#00d4ff" : "#141619"}
                  />
                  <line
                    x1="23"
                    y1="10"
                    x2="11"
                    y2="24"
                    stroke={activeIdx === 0 ? "#6c737c" : "#5a6066"}
                    strokeWidth="1.2"
                  />
                  <line
                    x1="23"
                    y1="10"
                    x2="35"
                    y2="24"
                    stroke={activeIdx === 0 ? "#6c737c" : "#5a6066"}
                    strokeWidth="1.2"
                  />
                  <rect
                    x="6"
                    y="24"
                    width="10"
                    height="10"
                    fill={activeIdx === 0 ? "#2df598" : "#5a6066"}
                  />
                  <rect
                    x="30"
                    y="24"
                    width="10"
                    height="10"
                    fill={activeIdx === 0 ? "#2df598" : "#5a6066"}
                  />
                  <rect
                    x="0"
                    y="44"
                    width="7"
                    height="7"
                    fill={activeIdx === 0 ? "#f2f4f0" : "#141619"}
                  />
                  <rect
                    x="13"
                    y="44"
                    width="7"
                    height="7"
                    fill={activeIdx === 0 ? "#f2f4f0" : "#141619"}
                  />
                  <rect
                    x="26"
                    y="44"
                    width="7"
                    height="7"
                    fill={activeIdx === 0 ? "#f2f4f0" : "#141619"}
                  />
                  <rect
                    x="39"
                    y="44"
                    width="7"
                    height="7"
                    fill={activeIdx === 0 ? "#f2f4f0" : "#141619"}
                  />
                </g>
              </g>

              {/* STAGE 03.2 NODE: QUOTE RELAY */}
              <g
                onClick={() => setActiveIdx(1)}
                style={{ cursor: "pointer" }}
              >
                {activeIdx === 1 && (
                  <rect
                    x="32"
                    y="168"
                    width="420"
                    height="98"
                    fill="#7c5cff"
                  />
                )}
                <rect
                  x="28"
                  y="164"
                  width="420"
                  height="98"
                  fill={activeIdx === 1 ? "#050608" : "#f4f6f3"}
                  stroke="#141619"
                  strokeWidth={activeIdx === 1 ? "2" : "1.2"}
                />
                <rect
                  x="42"
                  y="178"
                  width="42"
                  height="20"
                  fill={activeIdx === 1 ? "#7c5cff" : "#141619"}
                />
                <text
                  x="63"
                  y="192"
                  textAnchor="middle"
                  fill="#f4f6f3"
                  fontFamily="var(--font-mono), monospace"
                  fontSize="11"
                  fontWeight="500"
                >
                  03.2
                </text>
                <text
                  x="96"
                  y="192"
                  fill={activeIdx === 1 ? "#f2f4f0" : "#111315"}
                  fontFamily="var(--font-mono), monospace"
                  fontSize="12"
                  fontWeight="500"
                >
                  HASH-SIGNED RFQ QUOTE RELAY
                </text>
                <text
                  x="42"
                  y="218"
                  fill={activeIdx === 1 ? "#c2c8d0" : "#5a6066"}
                  fontFamily="var(--font-mono), monospace"
                  fontSize="10.5"
                >
                  64 DIGEST NIBBLES + 3 CHECKSUM CHAINS (w=16)
                </text>
                <text
                  x="42"
                  y="240"
                  fill={activeIdx === 1 ? "#b8a6ff" : "#111315"}
                  fontFamily="var(--font-mono), monospace"
                  fontSize="10"
                >
                  [/api/quotes] takers inspect &amp; verify proof pre-fill
                </text>
                {/* Mini Chain bars on right */}
                <g transform="translate(384, 186)">
                  {[0, 1, 2, 3, 4, 5].map((bar) => (
                    <rect
                      key={bar}
                      x={bar * 8}
                      y={24 - ((bar * 7) % 18)}
                      width="5"
                      height={22 + ((bar * 7) % 18)}
                      fill={
                        activeIdx === 1
                          ? bar >= 4
                            ? "#7c5cff"
                            : "#00d4ff"
                          : "#141619"
                      }
                    />
                  ))}
                </g>
              </g>

              {/* STAGE 03.3 NODE: VAULT SETTLEMENT */}
              <g
                onClick={() => setActiveIdx(2)}
                style={{ cursor: "pointer" }}
              >
                {activeIdx === 2 && (
                  <rect
                    x="32"
                    y="312"
                    width="420"
                    height="98"
                    fill="#2df598"
                  />
                )}
                <rect
                  x="28"
                  y="308"
                  width="420"
                  height="98"
                  fill={activeIdx === 2 ? "#050608" : "#f4f6f3"}
                  stroke="#141619"
                  strokeWidth={activeIdx === 2 ? "2" : "1.2"}
                />
                <rect
                  x="42"
                  y="322"
                  width="42"
                  height="20"
                  fill={activeIdx === 2 ? "#2df598" : "#141619"}
                />
                <text
                  x="63"
                  y="336"
                  textAnchor="middle"
                  fill={activeIdx === 2 ? "#050608" : "#f4f6f3"}
                  fontFamily="var(--font-mono), monospace"
                  fontSize="11"
                  fontWeight="500"
                >
                  03.3
                </text>
                <text
                  x="96"
                  y="336"
                  fill={activeIdx === 2 ? "#f2f4f0" : "#111315"}
                  fontFamily="var(--font-mono), monospace"
                  fontSize="12"
                  fontWeight="500"
                >
                  ATOMIC SETTLEMENT &amp; LEAF BURN
                </text>
                <text
                  x="42"
                  y="362"
                  fill={activeIdx === 2 ? "#c2c8d0" : "#5a6066"}
                  fontFamily="var(--font-mono), monospace"
                  fontSize="10.5"
                >
                  WOTSPlusVerifier.verify() -&gt; FLIP uint256 BITMAP
                </text>
                <text
                  x="42"
                  y="384"
                  fill={activeIdx === 2 ? "#2df598" : "#111315"}
                  fontFamily="var(--font-mono), monospace"
                  fontSize="10"
                >
                  [QuantumQuoteVault] maker proceeds stay PQ-locked
                </text>
                {/* Mini Bitmap grid on right */}
                <g transform="translate(384, 330)">
                  {[0, 1, 2, 3].map((row) =>
                    [0, 1, 2, 3].map((col) => {
                      const burned = row === 0 && col < 3;
                      return (
                        <rect
                          key={`${row}-${col}`}
                          x={col * 11}
                          y={row * 11}
                          width="8"
                          height="8"
                          fill={
                            burned
                              ? activeIdx === 2
                                ? "#2df598"
                                : "#141619"
                              : "none"
                          }
                          stroke={activeIdx === 2 ? "#6c737c" : "#5a6066"}
                          strokeWidth="1"
                        />
                      );
                    })
                  )}
                </g>
              </g>
            </svg>
          </div>
        </div>
      </div>
    </section>
  );
}

"use client";

import React, { useMemo, useState } from "react";
import { type Hex, isHex, keccak256, toBytes } from "viem";
import { AlertTriangle, CheckCircle2, KeyRound, ShieldCheck, XCircle } from "lucide-react";
import {
  WOTS_SPEC,
  type WotsKeyset,
  type WotsProof,
  type WotsVerificationResult,
  digestToNibbles,
  generateWotsKeyset,
  signWotsDigest,
  verifyWotsProof,
} from "@/lib/wots";
import { truncateHex } from "@/lib/web3";

const DEFAULT_PARITY_SEED = keccak256(toBytes("QUANTUM_DEX_PARITY_VECTOR_V1"));

function flipLastByte(hex: Hex): Hex {
  const lastByte = parseInt(hex.slice(-2), 16);
  const flipped = (lastByte ^ 0xff).toString(16).padStart(2, "0");
  return `${hex.slice(0, -2)}${flipped}` as Hex;
}

export function VerifyTab() {
  const [keyset, setKeyset] = useState<WotsKeyset>(() =>
    generateWotsKeyset(4, DEFAULT_PARITY_SEED)
  );
  const [treeHeight, setTreeHeight] = useState<number>(4);
  const [messageInput, setMessageInput] = useState<string>(
    "QUANTUM_DEX_QUOTE_V1 // WHYPE/USDC // 20 WHYPE -> 500 USDC"
  );
  const [leafIndex, setLeafIndex] = useState<number>(5);
  const [proof, setProof] = useState<WotsProof | null>(null);
  const [tampered, setTampered] = useState<boolean>(false);
  const [localResult, setLocalResult] = useState<WotsVerificationResult | null>(null);
  const [apiResult, setApiResult] = useState<WotsVerificationResult | null>(null);
  const [verifyingApi, setVerifyingApi] = useState<boolean>(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const activeDigest: Hex = useMemo(() => {
    const trimmed = messageInput.trim();
    if (isHex(trimmed) && trimmed.length === 66) {
      return trimmed as Hex;
    }
    return keccak256(toBytes(trimmed));
  }, [messageInput]);

  const activeNibbles = useMemo(() => digestToNibbles(activeDigest), [activeDigest]);

  const effectiveProof: WotsProof | null = useMemo(() => {
    if (!proof) return null;
    if (!tampered) return proof;
    const alteredSig = [...proof.signature];
    alteredSig[12] = flipLastByte(alteredSig[12]);
    return {
      ...proof,
      signature: alteredSig,
    };
  }, [proof, tampered]);

  function handleGenerateTestKeyset(height: number) {
    const fresh = generateWotsKeyset(height);
    setTreeHeight(height);
    setKeyset(fresh);
    setLeafIndex(0);
    setProof(null);
    setTampered(false);
    setLocalResult(null);
    setApiResult(null);
    setApiError(null);
  }

  async function runVerification(candidateProof: WotsProof, ks: WotsKeyset, digest: Hex) {
    const local = verifyWotsProof(digest, ks.pubSeed, ks.merkleRoot, candidateProof);
    setLocalResult(local);

    setVerifyingApi(true);
    setApiError(null);
    try {
      const res = await fetch("/api/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          digest,
          pubSeed: ks.pubSeed,
          expectedRoot: ks.merkleRoot,
          proof: {
            leafIndex: candidateProof.leafIndex,
            signature: [...candidateProof.signature],
            merklePath: [...candidateProof.merklePath],
          },
        }),
      });
      const json = (await res.json()) as WotsVerificationResult & { error?: string };
      if (!res.ok) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      setApiResult(json);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Server verification failed");
      setApiResult(null);
    } finally {
      setVerifyingApi(false);
    }
  }

  async function handleSignAndVerify() {
    const maxLeaf = (1 << keyset.treeHeight) - 1;
    const clampedLeaf = Math.max(0, Math.min(maxLeaf, leafIndex));
    setLeafIndex(clampedLeaf);
    setTampered(false);
    const generated = signWotsDigest(keyset, clampedLeaf, activeDigest);
    setProof(generated);
    await runVerification(generated, keyset, activeDigest);
  }

  async function handleToggleTamper() {
    if (!proof) return;
    const nextTampered = !tampered;
    setTampered(nextTampered);
    const alteredSig = [...proof.signature];
    if (nextTampered) {
      alteredSig[12] = flipLastByte(alteredSig[12]);
    }
    const nextProof: WotsProof = { ...proof, signature: alteredSig };
    await runVerification(nextProof, keyset, activeDigest);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <div className="terminal-grid-2">
        {/* SIGNER & CONTROLS */}
        <div className="terminal-panel">
          <div className="panel-heading">
            <h2 className="panel-title">Interactive WOTS+ Signer &amp; Tamper Lab</h2>
            <span
              style={{
                fontFamily: "var(--font-mono), monospace",
                fontSize: "10.5px",
                color: "var(--cyan)",
              }}
            >
              w={WOTS_SPEC.winternitzW} // {WOTS_SPEC.chains} CHAINS // KECCAK256
            </span>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "12px" }}>
            <button
              type="button"
              className="btn-terminal btn-terminal--ghost"
              onClick={() => handleGenerateTestKeyset(4)}
            >
              <KeyRound size={13} />
              <span>Fresh 16-Leaf Keyset (h=4)</span>
            </button>
            <button
              type="button"
              className="btn-terminal btn-terminal--ghost"
              onClick={() => handleGenerateTestKeyset(6)}
            >
              <KeyRound size={13} />
              <span>Fresh 64-Leaf Keyset (h=6)</span>
            </button>
          </div>

          <div className="status-box" style={{ marginBottom: "12px" }}>
            <div>Expected Merkle Root (h={treeHeight}): {keyset.merkleRoot}</div>
            <div>PubSeed: {keyset.pubSeed}</div>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="verify-msg">
              <span>Message String or Raw 32-Byte Hex Digest</span>
              <span className="field-hint">Auto-hashed with keccak256 if text</span>
            </label>
            <textarea
              id="verify-msg"
              rows={2}
              className="field-textarea"
              value={messageInput}
              onChange={(e) => setMessageInput(e.target.value)}
            />
          </div>

          <div className="field-row-2">
            <div className="field-group">
              <label className="field-label" htmlFor="verify-leaf">
                <span>One-Time Leaf Index</span>
                <span className="field-hint">0..{(1 << keyset.treeHeight) - 1}</span>
              </label>
              <input
                id="verify-leaf"
                type="number"
                min={0}
                max={(1 << keyset.treeHeight) - 1}
                className="field-input"
                value={leafIndex}
                onChange={(e) => setLeafIndex(Number(e.target.value))}
              />
            </div>
            <div className="field-group">
              <label className="field-label">
                <span>Computed 32-Byte Digest</span>
              </label>
              <div className="field-input" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                {truncateHex(activeDigest, 12, 10)}
              </div>
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
            <button
              type="button"
              className="btn-terminal"
              onClick={handleSignAndVerify}
            >
              <ShieldCheck size={14} />
              <span>Sign with WOTS+ Leaf &amp; Verify</span>
            </button>

            <button
              type="button"
              className="btn-terminal btn-terminal--danger"
              onClick={handleToggleTamper}
              disabled={!proof}
            >
              <AlertTriangle size={14} />
              <span>{tampered ? "Restore Authentic Byte" : "Tamper 1 Byte (Chain #12)"}</span>
            </button>
          </div>
        </div>

        {/* VERIFICATION OUTPUT */}
        <div className="terminal-panel">
          <div className="panel-heading">
            <h2 className="panel-title">Dual Verification Result (Browser + POST /api/verify)</h2>
          </div>

          {!localResult ? (
            <div className="status-box">
              Click <strong>Sign with WOTS+ Leaf &amp; Verify</strong> to generate a real
              67-chain Winternitz proof and validate it both locally in-browser and
              server-side via <code>POST /api/verify</code>.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              <div
                className={`status-box ${
                  localResult.valid ? "status-box--ok" : "status-box--err"
                }`}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: 500 }}>
                  {localResult.valid ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                  <span>
                    LOCAL CLIENT VERIFIER:{" "}
                    {localResult.valid ? "VALID PROOF" : "FORGERY REJECTED"}
                  </span>
                </div>
                <div style={{ marginTop: "4px" }}>
                  Reconstructed Root: {localResult.reconstructedRoot}
                </div>
                <div>
                  Expected Root:      {keyset.merkleRoot}
                </div>
                <div>
                  Chains Checked: {localResult.chainsChecked} // Tree Depth:{" "}
                  {localResult.treeDepth}
                </div>
              </div>

              <div
                className={`status-box ${
                  apiResult?.valid ? "status-box--ok" : "status-box--err"
                }`}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: 500 }}>
                  {verifyingApi ? (
                    <span>SERVER POST /api/verify: VERIFYING...</span>
                  ) : apiError ? (
                    <span>SERVER ERROR: {apiError}</span>
                  ) : apiResult?.valid ? (
                    <>
                      <CheckCircle2 size={14} />
                      <span>SERVER POST /api/verify: VALID PROOF (100% PARITY)</span>
                    </>
                  ) : (
                    <>
                      <XCircle size={14} />
                      <span>SERVER POST /api/verify: FORGERY REJECTED</span>
                    </>
                  )}
                </div>
                {apiResult && (
                  <>
                    <div style={{ marginTop: "4px" }}>
                      Reconstructed Root: {apiResult.reconstructedRoot}
                    </div>
                    <div>
                      Chains Checked: {apiResult.chainsChecked} // Tree Depth:{" "}
                      {apiResult.treeDepth}
                    </div>
                  </>
                )}
              </div>

              {effectiveProof && (
                <div className="status-box">
                  <div style={{ color: "var(--cyan)", marginBottom: "6px" }}>
                    MERKLE AUTHENTICATION PATH ({effectiveProof.merklePath.length} LEVELS)
                  </div>
                  {effectiveProof.merklePath.map((node, lv) => (
                    <div key={lv} style={{ fontSize: "10.5px" }}>
                      L{lv} ({((effectiveProof.leafIndex >> lv) & 1) === 0 ? "R-SIB" : "L-SIB"}):{" "}
                      {node}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 67 WINTERNITZ CHAINS INSPECTOR */}
      {effectiveProof && (
        <div className="terminal-panel">
          <div className="panel-heading">
            <h2 className="panel-title">
              67 Winternitz Chains (64 Digest Nibbles + 3 Checksum Nibbles)
            </h2>
            <span
              style={{
                fontFamily: "var(--font-mono), monospace",
                fontSize: "10.5px",
                color: tampered ? "var(--danger)" : "var(--emerald)",
              }}
            >
              {tampered ? "CHAIN #12 TAMPERED (1 BYTE FLIPPED)" : "ALL 67 CHAINS INTACT"}
            </span>
          </div>

          <div className="chain-grid">
            {effectiveProof.signature.map((sigHex, idx) => {
              const isChecksum = idx >= 64;
              const isTamperedChain = tampered && idx === 12;
              return (
                <div
                  key={idx}
                  className={`chain-item ${isChecksum ? "chain-item--checksum" : ""}`}
                  style={
                    isTamperedChain
                      ? { borderColor: "var(--danger)", color: "#ff8fa3" }
                      : undefined
                  }
                >
                  <div>
                    #{String(idx).padStart(2, "0")} {isChecksum ? "CSUM" : "MSG"} // d=
                    {activeNibbles[idx]} ({15 - activeNibbles[idx]} steps left)
                  </div>
                  <div style={{ color: "var(--stage-chalk)", marginTop: "2px" }}>
                    {truncateHex(sigHex, 10, 6)}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { type Address, isAddress } from "viem";
import { useAccount, useChainId, useWriteContract } from "wagmi";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Layers,
} from "lucide-react";
import { QUANTUM_DEX_ROUTER_ABI } from "@/lib/abi";
import {
  CLIENT_TOKEN_MAP,
  CLIENT_TOKEN_PRESETS,
  ELYSIUM_CHAIN_ID,
  explorerAddressUrl,
  explorerTxUrl,
  getPublicContractConfig,
  truncateHex,
} from "@/lib/web3";
import { computePairId } from "@/lib/wots";
import type { HealthResponse, PairsResponse } from "./types";

interface PairBuilderSectionProps {
  health: HealthResponse | null;
  pairsData: PairsResponse | null;
  onPairCreated: () => void;
}

export function PairBuilderSection({
  health,
  pairsData,
  onPairCreated,
}: PairBuilderSectionProps) {
  const { isConnected } = useAccount();
  const walletChainId = useChainId();
  const { writeContractAsync } = useWriteContract();
  const publicConfig = getPublicContractConfig();

  const [baseInput, setBaseInput] = useState<string>(
    CLIENT_TOKEN_PRESETS[3].address // MONTRA default showcase
  );
  const [quoteAddress, setQuoteAddress] = useState<Address>(
    CLIENT_TOKEN_PRESETS[0].address // WHYPE default quote
  );
  const [deploying, setDeploying] = useState(false);
  const [txFeedback, setTxFeedback] = useState<{
    ok: boolean;
    message: string;
    txHash?: string;
  } | null>(null);

  const routerAddress =
    (health?.routerAddress && isAddress(health.routerAddress)
      ? (health.routerAddress as Address)
      : null) ?? publicConfig.routerAddress;

  const trimmedBase = baseInput.trim();
  const baseValid = isAddress(trimmedBase);
  const sameToken =
    baseValid && trimmedBase.toLowerCase() === quoteAddress.toLowerCase();

  const basePreset = baseValid
    ? CLIENT_TOKEN_MAP[trimmedBase.toLowerCase()] ?? null
    : null;
  const quotePreset = CLIENT_TOKEN_MAP[quoteAddress.toLowerCase()] ?? null;

  const baseDisplaySymbol = basePreset
    ? basePreset.symbol
    : baseValid
    ? truncateHex(trimmedBase, 6, 4)
    : "CUSTOM ERC-20";
  const quoteDisplaySymbol = quotePreset?.symbol ?? truncateHex(quoteAddress, 6, 4);

  const computedPairId = useMemo(() => {
    if (!baseValid || sameToken) return null;
    try {
      return computePairId(trimmedBase as Address, quoteAddress);
    } catch {
      return null;
    }
  }, [baseValid, sameToken, trimmedBase, quoteAddress]);

  const alreadyDeployedOnChain = useMemo(() => {
    if (!computedPairId || !pairsData?.pairs) return false;
    return pairsData.pairs.some(
      (p) => p.pairId.toLowerCase() === computedPairId.toLowerCase()
    );
  }, [computedPairId, pairsData]);

  const canDirectDeploy =
    isConnected &&
    walletChainId === ELYSIUM_CHAIN_ID &&
    routerAddress !== null &&
    baseValid &&
    !sameToken &&
    !alreadyDeployedOnChain;

  const prefilledFactoryHref = `/app?tab=pairs&base=${encodeURIComponent(
    trimmedBase
  )}&quote=${encodeURIComponent(quoteAddress)}`;

  async function handleDirectDeploy() {
    if (!routerAddress || !baseValid || sameToken) return;
    setTxFeedback(null);
    setDeploying(true);
    try {
      const hash = await writeContractAsync({
        chainId: ELYSIUM_CHAIN_ID,
        address: routerAddress,
        abi: QUANTUM_DEX_ROUTER_ABI,
        functionName: "createPair",
        args: [trimmedBase as Address, quoteAddress],
      });
      setTxFeedback({
        ok: true,
        message: `Pair ${baseDisplaySymbol} / ${quoteDisplaySymbol} broadcast to Elysium ${ELYSIUM_CHAIN_ID}.`,
        txHash: hash,
      });
      onPairCreated();
    } catch (err) {
      setTxFeedback({
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : "Transaction rejected or failed on Elysium.",
      });
    } finally {
      setDeploying(false);
    }
  }

  return (
    <section
      id="builder"
      className="desk-section builder-anchor"
      aria-label="Deploy a Post-Quantum Pair"
    >
      <div className="desk-section-bar">
        <div className="desk-eyebrow-group">
          <span className="desk-step-badge">05</span>
          <span className="desk-eyebrow-label">
            DEPLOY A POST-QUANTUM PAIR // PERMISSIONLESS FACTORY
          </span>
        </div>
        <span className="desk-section-meta">
          ZERO GATEKEEPERS · ONE TX ON CHAIN {ELYSIUM_CHAIN_ID}
        </span>
      </div>

      <div className="builder-split">
        {/* LEFT COLUMN (LIGHT): TOKEN INPUT + 2x2 QUOTE SELECTOR */}
        <div className="builder-form-pane">
          <div className="builder-field-block">
            <label htmlFor="landing-base-token" className="builder-label">
              <span>1. BASE TOKEN ADDRESS</span>
              <span className="builder-label-hint">
                Any Elysium ERC-20 or preset
              </span>
            </label>

            <div className="builder-chip-row">
              {CLIENT_TOKEN_PRESETS.map((token) => (
                <button
                  key={`builder-base-${token.symbol}`}
                  type="button"
                  className="builder-preset-chip"
                  data-active={
                    trimmedBase.toLowerCase() === token.address.toLowerCase()
                  }
                  onClick={() => {
                    setBaseInput(token.address);
                    setTxFeedback(null);
                  }}
                >
                  {token.symbol}
                </button>
              ))}
            </div>

            <input
              id="landing-base-token"
              type="text"
              className="builder-input"
              value={baseInput}
              onChange={(e) => {
                setBaseInput(e.target.value);
                setTxFeedback(null);
              }}
              placeholder="0x... Paste any Elysium ERC-20 contract address"
              spellCheck={false}
              autoComplete="off"
            />
          </div>

          <div className="builder-field-block" style={{ marginBottom: 0 }}>
            <div className="builder-label">
              <span>2. SELECT QUOTE TOKEN</span>
              <span className="builder-label-hint">
                Verified Elysium settlement assets
              </span>
            </div>

            <div className="builder-quote-grid">
              {CLIENT_TOKEN_PRESETS.map((token) => {
                const selected =
                  quoteAddress.toLowerCase() === token.address.toLowerCase();
                return (
                  <button
                    key={`builder-quote-${token.symbol}`}
                    type="button"
                    className="builder-quote-card"
                    data-active={selected}
                    onClick={() => {
                      setQuoteAddress(token.address);
                      setTxFeedback(null);
                    }}
                  >
                    <div className="builder-quote-top">
                      <span className="builder-quote-sym">{token.symbol}</span>
                      <span className="builder-quote-dec">
                        {token.decimals}d
                      </span>
                    </div>
                    <div className="builder-quote-name">{token.name}</div>
                    <div className="builder-quote-addr">
                      {truncateHex(token.address, 8, 6)}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN (DARK OBSIDIAN PREVIEW STAGE) */}
        <div className="builder-preview-pane">
          <div className="builder-preview-top">
            <span className="builder-preview-eyebrow">
              <Layers size={12} />
              <span>DETERMINISTIC PAIR PREVIEW</span>
            </span>
            <span
              className="builder-status-badge"
              data-state={
                sameToken || !baseValid
                  ? "warn"
                  : alreadyDeployedOnChain
                  ? "live"
                  : "ready"
              }
            >
              {sameToken
                ? "INVALID: BASE == QUOTE"
                : !baseValid
                ? "AWAITING VALID CA"
                : alreadyDeployedOnChain
                ? "ALREADY LIVE ON-CHAIN"
                : "READY TO DEPLOY"}
            </span>
          </div>

          <div className="builder-pair-display">
            <div className="builder-pair-title">
              <span>{baseDisplaySymbol}</span>
              <span className="builder-pair-divider">/</span>
              <span style={{ color: "var(--cyan)" }}>{quoteDisplaySymbol}</span>
            </div>
            <div className="builder-pair-id-line">
              <span style={{ color: "var(--stage-slate)" }}>PAIR ID:</span>{" "}
              <code>
                {computedPairId
                  ? truncateHex(computedPairId, 14, 10)
                  : "Enter two distinct valid EVM addresses"}
              </code>
            </div>
          </div>

          {/* COMPUTED PAIR SPEC TABLE */}
          <div className="builder-spec-table">
            <div className="builder-spec-row">
              <span>Chain</span>
              <strong>Elysium {ELYSIUM_CHAIN_ID}</strong>
            </div>
            <div className="builder-spec-row">
              <span>Auth</span>
              <strong>WOTS+ w=16 (67 chains)</strong>
            </div>
            <div className="builder-spec-row">
              <span>Custody</span>
              <strong>QuantumQuoteVault</strong>
            </div>
            <div className="builder-spec-row">
              <span>Router</span>
              <strong>
                {routerAddress ? (
                  <a
                    href={explorerAddressUrl(routerAddress)}
                    target="_blank"
                    rel="noreferrer"
                    className="builder-spec-link"
                  >
                    <span>{truncateHex(routerAddress, 8, 6)}</span>
                    <ExternalLink size={11} />
                  </a>
                ) : (
                  "Awaiting Broadcast"
                )}
              </strong>
            </div>
          </div>

          {/* VALIDATION WARNINGS */}
          {sameToken && (
            <div className="builder-alert builder-alert--warn">
              <AlertTriangle size={14} />
              <span>
                Base and Quote tokens cannot be identical. Choose a different
                base address or quote card.
              </span>
            </div>
          )}

          {!baseValid && trimmedBase.length > 0 && (
            <div className="builder-alert builder-alert--warn">
              <AlertTriangle size={14} />
              <span>
                Enter a valid 42-character Elysium EVM contract address (0x...).
              </span>
            </div>
          )}

          {alreadyDeployedOnChain && !sameToken && (
            <div className="builder-alert builder-alert--ok">
              <CheckCircle2 size={14} />
              <span>
                This pair is already registered on QuantumDexRouter. Jump
                straight into the RFQ terminal to quote or fill it.
              </span>
            </div>
          )}

          {txFeedback && (
            <div
              className={`builder-alert ${
                txFeedback.ok ? "builder-alert--ok" : "builder-alert--warn"
              }`}
            >
              <div>
                <div>{txFeedback.message}</div>
                {txFeedback.txHash && (
                  <a
                    href={explorerTxUrl(txFeedback.txHash)}
                    target="_blank"
                    rel="noreferrer"
                    style={{
                      textDecoration: "underline",
                      display: "inline-block",
                      marginTop: "4px",
                    }}
                  >
                    View Tx on Blockscout:{" "}
                    {truncateHex(txFeedback.txHash, 10, 8)}
                  </a>
                )}
              </div>
            </div>
          )}

          {/* ACTION ROW */}
          <div className="builder-action-row">
            {canDirectDeploy ? (
              <button
                type="button"
                className="btn-stage-primary"
                onClick={handleDirectDeploy}
                disabled={deploying}
                style={{ flex: 1, justifyContent: "center" }}
              >
                <span>
                  {deploying
                    ? "Broadcasting createPair()..."
                    : `Deploy ${baseDisplaySymbol} / ${quoteDisplaySymbol} On-Chain`}
                </span>
                <ArrowRight size={14} />
              </button>
            ) : alreadyDeployedOnChain ? (
              <Link
                href="/app?tab=trade"
                className="btn-stage-primary"
                style={{ flex: 1, justifyContent: "center" }}
              >
                <span>
                  Trade {baseDisplaySymbol} / {quoteDisplaySymbol} in Terminal
                </span>
                <ArrowRight size={14} />
              </Link>
            ) : (
              <Link
                href={prefilledFactoryHref}
                className="btn-stage-primary"
                style={{
                  flex: 1,
                  justifyContent: "center",
                  pointerEvents: sameToken || !baseValid ? "none" : "auto",
                  opacity: sameToken || !baseValid ? 0.45 : 1,
                }}
              >
                <span>
                  {isConnected && walletChainId !== ELYSIUM_CHAIN_ID
                    ? "Switch to Elysium or Open Pair Factory"
                    : "Open in Pair Factory (Pre-Filled)"}
                </span>
                <ArrowRight size={14} />
              </Link>
            )}

            <Link
              href={prefilledFactoryHref}
              className="btn-stage-secondary"
              style={{ justifyContent: "center" }}
            >
              <span>Factory Tab</span>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

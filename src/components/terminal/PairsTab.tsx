"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { type Address, isAddress } from "viem";
import { useAccount, useWriteContract } from "wagmi";
import { ExternalLink, PlusSquare, RefreshCw } from "lucide-react";
import { QUANTUM_DEX_ROUTER_ABI } from "@/lib/abi";
import {
  CLIENT_TOKEN_PRESETS,
  ELYSIUM_CHAIN_ID,
  explorerAddressUrl,
  explorerTxUrl,
  getPublicContractConfig,
  truncateHex,
} from "@/lib/web3";
import { computePairId } from "@/lib/wots";

interface LivePairItem {
  pairId: string;
  baseToken: string;
  quoteToken: string;
  baseSymbol: string | null;
  quoteSymbol: string | null;
  creator: string;
  createdAt: number;
  totalFills: string;
  cumulativeBaseVolume: string;
  cumulativeQuoteVolume: string;
}

interface AeroRefItem {
  poolAddress: string;
  pair: string;
  whypePerKhype: number;
  khypePerWhype: number;
  tick: number;
  liquidity: string;
}

export function PairsTab() {
  const searchParams = useSearchParams();
  const { isConnected } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const config = getPublicContractConfig();

  const initialBaseParam = searchParams.get("base");
  const initialQuoteParam = searchParams.get("quote");

  const [baseToken, setBaseToken] = useState<string>(
    initialBaseParam && isAddress(initialBaseParam)
      ? initialBaseParam
      : CLIENT_TOKEN_PRESETS[0].address
  );
  const [quoteToken, setQuoteToken] = useState<string>(
    initialQuoteParam && isAddress(initialQuoteParam)
      ? initialQuoteParam
      : CLIENT_TOKEN_PRESETS[1].address
  );
  const [creating, setCreating] = useState(false);
  const [createStatus, setCreateStatus] = useState<{
    ok: boolean;
    msg: string;
    tx?: string;
  } | null>(null);

  const [pairs, setPairs] = useState<LivePairItem[]>([]);
  const [refs, setRefs] = useState<AeroRefItem[]>([]);
  const [loading, setLoading] = useState(false);

  const computedPairId = useMemo(() => {
    if (!isAddress(baseToken) || !isAddress(quoteToken)) return null;
    if (baseToken.toLowerCase() === quoteToken.toLowerCase()) return null;
    return computePairId(baseToken, quoteToken);
  }, [baseToken, quoteToken]);

  const loadPairs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/pairs", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as {
        pairs: LivePairItem[];
        referencePrices: AeroRefItem[];
      };
      setPairs(json.pairs ?? []);
      setRefs(json.referencePrices ?? []);
    } catch {
      // Non-fatal
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPairs();
  }, [loadPairs]);

  async function handleCreatePair(e: React.FormEvent) {
    e.preventDefault();
    setCreateStatus(null);

    if (!config.routerAddress) {
      setCreateStatus({
        ok: false,
        msg: "Awaiting Elysium Broadcast: NEXT_PUBLIC_QUANTUM_ROUTER_ADDRESS is not set yet.",
      });
      return;
    }
    if (!isConnected) {
      setCreateStatus({ ok: false, msg: "Connect your Elysium (99901) wallet first." });
      return;
    }
    if (!isAddress(baseToken) || !isAddress(quoteToken)) {
      setCreateStatus({ ok: false, msg: "Enter valid EVM addresses for both tokens." });
      return;
    }
    if (baseToken.toLowerCase() === quoteToken.toLowerCase()) {
      setCreateStatus({ ok: false, msg: "Base and quote tokens must be distinct." });
      return;
    }

    setCreating(true);
    try {
      const txHash = await writeContractAsync({
        chainId: ELYSIUM_CHAIN_ID,
        address: config.routerAddress,
        abi: QUANTUM_DEX_ROUTER_ABI,
        functionName: "createPair",
        args: [baseToken as Address, quoteToken as Address],
      });
      setCreateStatus({
        ok: true,
        msg: `Permissionless pair creation broadcast for pairId ${truncateHex(
          computedPairId ?? "",
          12,
          8
        )}.`,
        tx: txHash,
      });
      await loadPairs();
    } catch (err) {
      setCreateStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "Failed to create pair",
      });
    } finally {
      setCreating(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <div className="terminal-grid-2">
        {/* CREATE PAIR FORM */}
        <form className="terminal-panel" onSubmit={handleCreatePair}>
          <div className="panel-heading">
            <h2 className="panel-title">Permissionless Create PQ Pair</h2>
            <PlusSquare size={14} />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="factory-base">
              <span>Base Token (Preset or Custom CA)</span>
            </label>
            <div className="preset-row">
              {CLIENT_TOKEN_PRESETS.map((t) => (
                <button
                  key={`base-${t.symbol}`}
                  type="button"
                  className="preset-chip"
                  data-active={baseToken.toLowerCase() === t.address.toLowerCase()}
                  onClick={() => setBaseToken(t.address)}
                >
                  {t.symbol}
                </button>
              ))}
            </div>
            <input
              id="factory-base"
              className="field-input"
              value={baseToken}
              onChange={(e) => setBaseToken(e.target.value)}
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="factory-quote">
              <span>Quote Token (Preset or Custom CA)</span>
            </label>
            <div className="preset-row">
              {CLIENT_TOKEN_PRESETS.map((t) => (
                <button
                  key={`quote-${t.symbol}`}
                  type="button"
                  className="preset-chip"
                  data-active={quoteToken.toLowerCase() === t.address.toLowerCase()}
                  onClick={() => setQuoteToken(t.address)}
                >
                  {t.symbol}
                </button>
              ))}
            </div>
            <input
              id="factory-quote"
              className="field-input"
              value={quoteToken}
              onChange={(e) => setQuoteToken(e.target.value)}
            />
          </div>

          <div className="status-box" style={{ marginBottom: "12px" }}>
            Deterministic Pair ID:{" "}
            {computedPairId ?? "Provide two distinct valid EVM addresses"}
          </div>

          <button
            type="submit"
            className="btn-terminal btn-terminal--emerald"
            disabled={!config.routerAddress || creating}
          >
            <span>
              {!config.routerAddress
                ? "Awaiting Elysium Broadcast"
                : creating
                ? "Creating Pair..."
                : "Create Quote Pair On-Chain"}
            </span>
          </button>

          {createStatus && (
            <div
              className={`status-box ${
                createStatus.ok ? "status-box--ok" : "status-box--err"
              }`}
            >
              <div>{createStatus.msg}</div>
              {createStatus.tx && (
                <a
                  href={explorerTxUrl(createStatus.tx)}
                  target="_blank"
                  rel="noreferrer"
                  style={{ textDecoration: "underline", marginTop: "4px", display: "inline-block" }}
                >
                  Blockscout Tx: {truncateHex(createStatus.tx, 10, 8)}
                </a>
              )}
            </div>
          )}
        </form>

        {/* VERIFIED TOKENS & LIVE SLOT0 REFERENCE */}
        <div className="terminal-panel">
          <div className="panel-heading">
            <h2 className="panel-title">Verified Elysium Tokens &amp; Live Slot0()</h2>
          </div>

          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Decimals</th>
                  <th>Contract Address</th>
                </tr>
              </thead>
              <tbody>
                {CLIENT_TOKEN_PRESETS.map((t) => (
                  <tr key={t.address}>
                    <td style={{ color: "var(--cyan)" }}>{t.symbol}</td>
                    <td>{t.decimals}</td>
                    <td>
                      <a
                        href={explorerAddressUrl(t.address)}
                        target="_blank"
                        rel="noreferrer"
                        style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}
                      >
                        <span>{truncateHex(t.address, 10, 8)}</span>
                        <ExternalLink size={11} />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {refs.length > 0 && (
            <div className="status-box status-box--ok" style={{ marginTop: "14px" }}>
              <div>LIVE AERODROME SLIPSTREAM REFERENCE // {refs[0].pair}</div>
              <div>
                1 kHYPE = {refs[0].whypePerKhype.toFixed(6)} WHYPE (1 WHYPE ={" "}
                {refs[0].khypePerWhype.toFixed(6)} kHYPE)
              </div>
              <div>
                Tick: {refs[0].tick} // Liquidity: {refs[0].liquidity}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* LIVE ON-CHAIN PAIR TABLE */}
      <div className="terminal-panel">
        <div className="panel-heading">
          <h2 className="panel-title">
            Registered On-Chain Pairs ({pairs.length})
          </h2>
          <button
            type="button"
            className="btn-terminal btn-terminal--ghost"
            onClick={loadPairs}
            disabled={loading}
          >
            <RefreshCw size={12} />
            <span>Refresh</span>
          </button>
        </div>

        {pairs.length === 0 ? (
          <div className="status-box">
            {config.routerAddress
              ? "No quote pairs registered yet on this router instance. Use the Pair Factory form above to create the first pair."
              : "Awaiting Elysium Broadcast: once QuantumDexRouter is deployed and configured in NEXT_PUBLIC_QUANTUM_ROUTER_ADDRESS, live on-chain pairs and cumulative fill volumes appear here."}
          </div>
        ) : (
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Pair</th>
                  <th>Pair ID</th>
                  <th>Total Fills</th>
                  <th>Base Volume (Raw)</th>
                  <th>Quote Volume (Raw)</th>
                  <th>Creator</th>
                </tr>
              </thead>
              <tbody>
                {pairs.map((p) => (
                  <tr key={p.pairId}>
                    <td style={{ color: "var(--emerald)" }}>
                      {p.baseSymbol ?? truncateHex(p.baseToken, 6, 4)} /{" "}
                      {p.quoteSymbol ?? truncateHex(p.quoteToken, 6, 4)}
                    </td>
                    <td>{truncateHex(p.pairId, 10, 6)}</td>
                    <td>{p.totalFills}</td>
                    <td>{p.cumulativeBaseVolume}</td>
                    <td>{p.cumulativeQuoteVolume}</td>
                    <td>{truncateHex(p.creator, 6, 4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  type Address,
  type Hex,
  formatUnits,
  isAddress,
  parseUnits,
} from "viem";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import { RefreshCw, Send, ShieldCheck, Zap } from "lucide-react";
import { QUANTUM_DEX_ROUTER_ABI } from "@/lib/abi";
import {
  CLIENT_TOKEN_MAP,
  CLIENT_TOKEN_PRESETS,
  ELYSIUM_CHAIN_ID,
  ERC20_APPROVE_ABI,
  explorerTxUrl,
  getPublicContractConfig,
  truncateHex,
} from "@/lib/web3";
import {
  computePairId,
  computeQuantumQuoteDigest,
  signWotsDigest,
  verifyWotsProof,
} from "@/lib/wots";
import {
  type StoredKeysetRecord,
  getNextUnusedLeaf,
  hydrateKeyset,
  markLeafUsedInRecord,
} from "@/lib/keysetStorage";

interface ApiPair {
  pairId: string;
  baseToken: Address;
  quoteToken: Address;
  baseSymbol: string | null;
  quoteSymbol: string | null;
  totalFills: string;
}

interface ApiQuoteRecord {
  digest: Hex;
  pairId: Hex;
  quote: {
    maker: Address;
    keyEpoch: string;
    baseToken: Address;
    quoteToken: Address;
    makerSellsBase: boolean;
    baseAmount: string;
    quoteAmount: string;
    expiry: string;
    salt: string;
  };
  proof: {
    leafIndex: number;
    signature: Hex[];
    merklePath: Hex[];
  };
  pubSeed: Hex;
  expectedRoot: Hex;
  createdAt: number;
}

interface TradeTabProps {
  keysetRecord: StoredKeysetRecord | null;
  onKeysetUpdated: (next: StoredKeysetRecord) => void;
  onSwitchToVault: () => void;
}

const DEFAULT_PAIR_PRESETS: Array<{ label: string; base: Address; quote: Address }> = [
  {
    label: "WHYPE / USDC",
    base: CLIENT_TOKEN_PRESETS[0].address,
    quote: CLIENT_TOKEN_PRESETS[1].address,
  },
  {
    label: "kHYPE / WHYPE",
    base: CLIENT_TOKEN_PRESETS[2].address,
    quote: CLIENT_TOKEN_PRESETS[0].address,
  },
  {
    label: "kHYPE / USDC",
    base: CLIENT_TOKEN_PRESETS[2].address,
    quote: CLIENT_TOKEN_PRESETS[1].address,
  },
  {
    label: "MONTRA / WHYPE",
    base: CLIENT_TOKEN_PRESETS[3].address,
    quote: CLIENT_TOKEN_PRESETS[0].address,
  },
  {
    label: "MONTRA / USDC",
    base: CLIENT_TOKEN_PRESETS[3].address,
    quote: CLIENT_TOKEN_PRESETS[1].address,
  },
  {
    label: "QNTM / WHYPE",
    base: CLIENT_TOKEN_PRESETS[4].address,
    quote: CLIENT_TOKEN_PRESETS[0].address,
  },
  {
    label: "QNTM / USDC",
    base: CLIENT_TOKEN_PRESETS[4].address,
    quote: CLIENT_TOKEN_PRESETS[1].address,
  },
];

function tokenSymbol(addr: string): string {
  return CLIENT_TOKEN_MAP[addr.toLowerCase()]?.symbol ?? truncateHex(addr, 6, 4);
}

function tokenDecimals(addr: string): number {
  return CLIENT_TOKEN_MAP[addr.toLowerCase()]?.decimals ?? 18;
}

export function TradeTab({
  keysetRecord,
  onKeysetUpdated,
  onSwitchToVault,
}: TradeTabProps) {
  const { address, isConnected } = useAccount();
  const publicClient = usePublicClient({ chainId: ELYSIUM_CHAIN_ID });
  const { writeContractAsync } = useWriteContract();
  const config = getPublicContractConfig();

  const [mode, setMode] = useState<"book" | "post">("book");
  const [baseToken, setBaseToken] = useState<string>(DEFAULT_PAIR_PRESETS[0].base);
  const [quoteToken, setQuoteToken] = useState<string>(DEFAULT_PAIR_PRESETS[0].quote);
  const [onChainPairs, setOnChainPairs] = useState<ApiPair[]>([]);
  const [quotes, setQuotes] = useState<ApiQuoteRecord[]>([]);
  const [storageMode, setStorageMode] = useState<string>("memory");
  const [loadingQuotes, setLoadingQuotes] = useState(false);

  // Fill state
  const [takerIntoVault, setTakerIntoVault] = useState(false);
  const [fillingDigest, setFillingDigest] = useState<string | null>(null);
  const [fillStatus, setFillStatus] = useState<{ ok: boolean; msg: string; tx?: string } | null>(null);

  // Post PQ Quote form state
  const [makerSellsBase, setMakerSellsBase] = useState(true);
  const [baseAmountInput, setBaseAmountInput] = useState("10");
  const [quoteAmountInput, setQuoteAmountInput] = useState("250");
  const [expiryMinutes, setExpiryMinutes] = useState("30");
  const [keyEpochInput, setKeyEpochInput] = useState("1");
  const [previewRouterAddr, setPreviewRouterAddr] = useState<string>(
    config.routerAddress ?? "0x1111111111111111111111111111111111111111"
  );
  const [posting, setPosting] = useState(false);
  const [postStatus, setPostStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  const selectedPairId = useMemo(() => {
    if (!isAddress(baseToken) || !isAddress(quoteToken)) return null;
    if (baseToken.toLowerCase() === quoteToken.toLowerCase()) return null;
    return computePairId(baseToken, quoteToken);
  }, [baseToken, quoteToken]);

  const loadBook = useCallback(async () => {
    setLoadingQuotes(true);
    try {
      const [pRes, qRes] = await Promise.all([
        fetch("/api/pairs", { cache: "no-store" }),
        fetch(
          selectedPairId ? `/api/quotes?pairId=${selectedPairId}` : "/api/quotes",
          { cache: "no-store" }
        ),
      ]);
      if (pRes.ok) {
        const pJson = (await pRes.json()) as { pairs: ApiPair[] };
        setOnChainPairs(pJson.pairs ?? []);
      }
      if (qRes.ok) {
        const qJson = (await qRes.json()) as {
          quotes: ApiQuoteRecord[];
          storage: string;
        };
        setQuotes(qJson.quotes ?? []);
        setStorageMode(qJson.storage ?? "memory");
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingQuotes(false);
    }
  }, [selectedPairId]);

  useEffect(() => {
    loadBook();
  }, [loadBook]);

  async function handleFillQuote(item: ApiQuoteRecord) {
    setFillStatus(null);
    if (!config.routerAddress) {
      setFillStatus({
        ok: false,
        msg: "Awaiting Elysium Broadcast: NEXT_PUBLIC_QUANTUM_ROUTER_ADDRESS is not configured yet.",
      });
      return;
    }
    if (!isConnected || !address) {
      setFillStatus({ ok: false, msg: "Connect an Elysium (99901) wallet first." });
      return;
    }

    setFillingDigest(item.digest);
    try {
      const payToken = item.quote.makerSellsBase
        ? item.quote.quoteToken
        : item.quote.baseToken;
      const payAmount = BigInt(
        item.quote.makerSellsBase ? item.quote.quoteAmount : item.quote.baseAmount
      );

      // Step 1: Approve ERC-20 spending if allowance is insufficient
      if (publicClient) {
        const currentAllowance = await publicClient.readContract({
          address: payToken,
          abi: ERC20_APPROVE_ABI,
          functionName: "allowance",
          args: [address, config.routerAddress],
        });
        if (currentAllowance < payAmount) {
          const approveTx = await writeContractAsync({
            chainId: ELYSIUM_CHAIN_ID,
            address: payToken,
            abi: ERC20_APPROVE_ABI,
            functionName: "approve",
            args: [config.routerAddress, payAmount],
          });
          await publicClient.waitForTransactionReceipt({ hash: approveTx });
        }
      }

      // Step 2: Execute QuantumDexRouter.fillQuantumQuote
      const signatureTuple = item.proof.signature as unknown as readonly [
        Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
        Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
        Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
        Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
        Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
        Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex,
        Hex, Hex, Hex, Hex, Hex, Hex, Hex
      ];

      const txHash = await writeContractAsync({
        chainId: ELYSIUM_CHAIN_ID,
        address: config.routerAddress,
        abi: QUANTUM_DEX_ROUTER_ABI,
        functionName: "fillQuantumQuote",
        args: [
          {
            maker: item.quote.maker,
            keyEpoch: BigInt(item.quote.keyEpoch),
            baseToken: item.quote.baseToken,
            quoteToken: item.quote.quoteToken,
            makerSellsBase: item.quote.makerSellsBase,
            baseAmount: BigInt(item.quote.baseAmount),
            quoteAmount: BigInt(item.quote.quoteAmount),
            expiry: BigInt(item.quote.expiry),
            salt: BigInt(item.quote.salt),
          },
          {
            leafIndex: item.proof.leafIndex,
            signature: signatureTuple,
            merklePath: item.proof.merklePath,
          },
          takerIntoVault,
        ],
      });

      setFillStatus({
        ok: true,
        msg: `Quote settled on Elysium via WOTS+ leaf #${item.proof.leafIndex}.`,
        tx: txHash,
      });
      await loadBook();
    } catch (err) {
      setFillStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "Failed to settle quote",
      });
    } finally {
      setFillingDigest(null);
    }
  }

  async function handlePostQuote(e: React.FormEvent) {
    e.preventDefault();
    setPostStatus(null);

    if (!keysetRecord) {
      setPostStatus({
        ok: false,
        msg: "Generate a browser WOTS+ keyset in the Quantum Vault tab before signing quotes.",
      });
      return;
    }

    const nextLeaf = getNextUnusedLeaf(keysetRecord);
    if (nextLeaf === null) {
      setPostStatus({
        ok: false,
        msg: "All WOTS+ leaves in this keyset have been consumed. Rotate to a fresh keyset in the Vault tab.",
      });
      return;
    }

    if (!isAddress(baseToken) || !isAddress(quoteToken)) {
      setPostStatus({ ok: false, msg: "Enter valid EVM addresses for Base and Quote tokens." });
      return;
    }
    if (baseToken.toLowerCase() === quoteToken.toLowerCase()) {
      setPostStatus({ ok: false, msg: "Base and Quote token addresses must be distinct." });
      return;
    }

    const effectiveRouter = config.routerAddress ?? (isAddress(previewRouterAddr) ? previewRouterAddr : null);
    if (!effectiveRouter) {
      setPostStatus({ ok: false, msg: "Valid router address is required to compute the quote digest." });
      return;
    }

    const makerAddress: Address =
      address ?? "0x00000000000000000000000000000000000a11ce";

    setPosting(true);
    try {
      const baseDec = tokenDecimals(baseToken);
      const quoteDec = tokenDecimals(quoteToken);
      const baseAmount = parseUnits(baseAmountInput.trim() || "0", baseDec);
      const quoteAmount = parseUnits(quoteAmountInput.trim() || "0", quoteDec);
      if (baseAmount <= 0n || quoteAmount <= 0n) {
        throw new Error("Base and quote amounts must be greater than zero.");
      }

      const expMin = Math.max(1, Number(expiryMinutes) || 30);
      const expiry = BigInt(Math.floor(Date.now() / 1000) + expMin * 60);
      const keyEpoch = BigInt(Math.max(1, Number(keyEpochInput) || 1));
      const salt = BigInt(Date.now()) * 1000n + BigInt(nextLeaf);

      const quoteData = {
        maker: makerAddress,
        keyEpoch,
        baseToken: baseToken as Address,
        quoteToken: quoteToken as Address,
        makerSellsBase,
        baseAmount,
        quoteAmount,
        expiry,
        salt,
      };

      const digest = computeQuantumQuoteDigest(
        ELYSIUM_CHAIN_ID,
        effectiveRouter,
        quoteData
      );

      const hydrated = hydrateKeyset(keysetRecord);
      const proof = signWotsDigest(hydrated, nextLeaf, digest);
      const localCheck = verifyWotsProof(
        digest,
        hydrated.pubSeed,
        hydrated.merkleRoot,
        proof
      );
      if (!localCheck.valid) {
        throw new Error("Local WOTS+ proof self-check failed.");
      }

      const res = await fetch("/api/quotes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          routerAddress: config.routerAddress ? undefined : effectiveRouter,
          quote: {
            maker: quoteData.maker,
            keyEpoch: quoteData.keyEpoch.toString(),
            baseToken: quoteData.baseToken,
            quoteToken: quoteData.quoteToken,
            makerSellsBase: quoteData.makerSellsBase,
            baseAmount: quoteData.baseAmount.toString(),
            quoteAmount: quoteData.quoteAmount.toString(),
            expiry: quoteData.expiry.toString(),
            salt: quoteData.salt.toString(),
          },
          proof: {
            leafIndex: proof.leafIndex,
            signature: [...proof.signature],
            merklePath: [...proof.merklePath],
          },
          pubSeed: hydrated.pubSeed,
          expectedRoot: hydrated.merkleRoot,
        }),
      });

      const json = (await res.json()) as { error?: string; ok?: boolean };
      if (!res.ok) {
        throw new Error(json.error || `Server rejected quote (HTTP ${res.status})`);
      }

      const updatedRecord = markLeafUsedInRecord(keysetRecord, nextLeaf);
      onKeysetUpdated(updatedRecord);

      setPostStatus({
        ok: true,
        msg: `Signed & verified WOTS+ quote with leaf #${nextLeaf}. Digest ${truncateHex(digest, 10, 8)} published to /api/quotes.`,
      });
      setMode("book");
      await loadBook();
    } catch (err) {
      setPostStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "Failed to sign and publish quote",
      });
    } finally {
      setPosting(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      {/* PAIR SELECTOR + MODE SWITCH */}
      <div className="terminal-panel">
        <div className="panel-heading">
          <h2 className="panel-title">Quote Pair Selection &amp; RFQ Mode</h2>
          <div style={{ display: "flex", gap: "6px" }}>
            <button
              type="button"
              className="tab-btn"
              data-active={mode === "book"}
              onClick={() => setMode("book")}
            >
              <Zap size={13} />
              <span>Verified Quote Book ({quotes.length})</span>
            </button>
            <button
              type="button"
              className="tab-btn"
              data-active={mode === "post"}
              onClick={() => setMode("post")}
            >
              <Send size={13} />
              <span>Post PQ Quote</span>
            </button>
          </div>
        </div>

        <div className="preset-row">
          {DEFAULT_PAIR_PRESETS.map((preset) => {
            const active =
              baseToken.toLowerCase() === preset.base.toLowerCase() &&
              quoteToken.toLowerCase() === preset.quote.toLowerCase();
            return (
              <button
                key={preset.label}
                type="button"
                className="preset-chip"
                data-active={active}
                onClick={() => {
                  setBaseToken(preset.base);
                  setQuoteToken(preset.quote);
                }}
              >
                {preset.label}
              </button>
            );
          })}
          {onChainPairs.map((pair) => {
            const label = `${pair.baseSymbol ?? truncateHex(pair.baseToken, 6, 4)} / ${
              pair.quoteSymbol ?? truncateHex(pair.quoteToken, 6, 4)
            }`;
            const active =
              baseToken.toLowerCase() === pair.baseToken.toLowerCase() &&
              quoteToken.toLowerCase() === pair.quoteToken.toLowerCase();
            return (
              <button
                key={pair.pairId}
                type="button"
                className="preset-chip"
                data-active={active}
                onClick={() => {
                  setBaseToken(pair.baseToken);
                  setQuoteToken(pair.quoteToken);
                }}
              >
                {label} (On-Chain)
              </button>
            );
          })}
        </div>

        <div className="field-row-2">
          <div className="field-group" style={{ marginBottom: 0 }}>
            <label className="field-label" htmlFor="trade-base-token">
              <span>Base Token Address</span>
              <span className="field-hint">{tokenSymbol(baseToken)}</span>
            </label>
            <input
              id="trade-base-token"
              className="field-input"
              value={baseToken}
              onChange={(e) => setBaseToken(e.target.value)}
            />
          </div>
          <div className="field-group" style={{ marginBottom: 0 }}>
            <label className="field-label" htmlFor="trade-quote-token">
              <span>Quote Token Address</span>
              <span className="field-hint">{tokenSymbol(quoteToken)}</span>
            </label>
            <input
              id="trade-quote-token"
              className="field-input"
              value={quoteToken}
              onChange={(e) => setQuoteToken(e.target.value)}
            />
          </div>
        </div>

        <div
          style={{
            marginTop: "10px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "8px",
            fontFamily: "var(--font-mono), monospace",
            fontSize: "11px",
            color: "var(--stage-slate)",
          }}
        >
          <span>
            Pair ID: {selectedPairId ? truncateHex(selectedPairId, 12, 8) : "Invalid pair"}
          </span>
          <span>Book Storage: {storageMode.toUpperCase()}</span>
        </div>
      </div>

      {/* MODE 1: VERIFIED RFQ QUOTE BOOK */}
      {mode === "book" ? (
        <div className="terminal-panel">
          <div className="panel-heading">
            <h2 className="panel-title">
              Live Hash-Verified RFQ Quotes ({tokenSymbol(baseToken)} / {tokenSymbol(quoteToken)})
            </h2>
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  fontFamily: "var(--font-mono), monospace",
                  fontSize: "11px",
                  color: "#c2c8d0",
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={takerIntoVault}
                  onChange={(e) => setTakerIntoVault(e.target.checked)}
                />
                <span>Receive into PQ Vault</span>
              </label>
              <button
                type="button"
                className="btn-terminal btn-terminal--ghost"
                onClick={loadBook}
                disabled={loadingQuotes}
              >
                <RefreshCw size={12} />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {quotes.length === 0 ? (
            <div className="status-box">
              No active WOTS+-verified quotes for this pair yet. Switch to{" "}
              <strong>Post PQ Quote</strong> to sign and submit a real 67-chain
              hash-authenticated quote.
            </div>
          ) : (
            <div className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Side</th>
                    <th>Base Amount</th>
                    <th>Quote Amount</th>
                    <th>Maker</th>
                    <th>Leaf / Epoch</th>
                    <th>Expires</th>
                    <th>Settlement</th>
                  </tr>
                </thead>
                <tbody>
                  {quotes.map((item) => {
                    const bDec = tokenDecimals(item.quote.baseToken);
                    const qDec = tokenDecimals(item.quote.quoteToken);
                    const bFmt = formatUnits(BigInt(item.quote.baseAmount), bDec);
                    const qFmt = formatUnits(BigInt(item.quote.quoteAmount), qDec);
                    const expDate = new Date(Number(item.quote.expiry) * 1000);
                    return (
                      <tr key={item.digest}>
                        <td
                          style={{
                            color: item.quote.makerSellsBase
                              ? "var(--emerald)"
                              : "var(--cyan)",
                          }}
                        >
                          {item.quote.makerSellsBase ? "MAKER SELLS BASE" : "MAKER BUYS BASE"}
                        </td>
                        <td>
                          {bFmt} {tokenSymbol(item.quote.baseToken)}
                        </td>
                        <td>
                          {qFmt} {tokenSymbol(item.quote.quoteToken)}
                        </td>
                        <td>{truncateHex(item.quote.maker, 6, 4)}</td>
                        <td>
                          Leaf #{item.proof.leafIndex} // Ep {item.quote.keyEpoch}
                        </td>
                        <td>{expDate.toLocaleTimeString()}</td>
                        <td>
                          <button
                            type="button"
                            className="btn-terminal btn-terminal--emerald"
                            disabled={!config.routerAddress || fillingDigest === item.digest}
                            onClick={() => handleFillQuote(item)}
                          >
                            {!config.routerAddress
                              ? "Awaiting Broadcast"
                              : fillingDigest === item.digest
                              ? "Settling..."
                              : "Fill Quote"}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {fillStatus && (
            <div
              className={`status-box ${
                fillStatus.ok ? "status-box--ok" : "status-box--err"
              }`}
            >
              <div>{fillStatus.msg}</div>
              {fillStatus.tx && (
                <a
                  href={explorerTxUrl(fillStatus.tx)}
                  target="_blank"
                  rel="noreferrer"
                  style={{ textDecoration: "underline", marginTop: "4px", display: "inline-block" }}
                >
                  View transaction on Elysium Blockscout: {truncateHex(fillStatus.tx, 10, 8)}
                </a>
              )}
            </div>
          )}
        </div>
      ) : (
        /* MODE 2: POST PQ QUOTE */
        <form className="terminal-panel" onSubmit={handlePostQuote}>
          <div className="panel-heading">
            <h2 className="panel-title">Sign &amp; Publish WOTS+ Maker Quote</h2>
            <span
              style={{
                fontFamily: "var(--font-mono), monospace",
                fontSize: "11px",
                color: keysetRecord ? "var(--emerald)" : "var(--amber)",
              }}
            >
              {keysetRecord
                ? `Next Unused Leaf: #${getNextUnusedLeaf(keysetRecord) ?? "EXHAUSTED"}`
                : "No Browser Keyset Loaded"}
            </span>
          </div>

          {!keysetRecord && (
            <div className="status-box" style={{ marginBottom: "14px" }}>
              Generate a 64-leaf WOTS+ keyset locally in your browser to sign RFQ quotes.{" "}
              <button
                type="button"
                className="btn-terminal btn-terminal--ghost"
                style={{ marginLeft: "8px", padding: "4px 8px" }}
                onClick={onSwitchToVault}
              >
                Open Quantum Vault Tab
              </button>
            </div>
          )}

          <div className="preset-row">
            <button
              type="button"
              className="preset-chip"
              data-active={makerSellsBase}
              onClick={() => setMakerSellsBase(true)}
            >
              Maker Sells {tokenSymbol(baseToken)} for {tokenSymbol(quoteToken)}
            </button>
            <button
              type="button"
              className="preset-chip"
              data-active={!makerSellsBase}
              onClick={() => setMakerSellsBase(false)}
            >
              Maker Sells {tokenSymbol(quoteToken)} for {tokenSymbol(baseToken)}
            </button>
          </div>

          <div className="field-row-2">
            <div className="field-group">
              <label className="field-label" htmlFor="post-base-amt">
                <span>Base Amount ({tokenSymbol(baseToken)})</span>
                <span className="field-hint">{tokenDecimals(baseToken)} dec</span>
              </label>
              <input
                id="post-base-amt"
                className="field-input"
                value={baseAmountInput}
                onChange={(e) => setBaseAmountInput(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="post-quote-amt">
                <span>Quote Amount ({tokenSymbol(quoteToken)})</span>
                <span className="field-hint">{tokenDecimals(quoteToken)} dec</span>
              </label>
              <input
                id="post-quote-amt"
                className="field-input"
                value={quoteAmountInput}
                onChange={(e) => setQuoteAmountInput(e.target.value)}
              />
            </div>
          </div>

          <div className="field-row-2">
            <div className="field-group">
              <label className="field-label" htmlFor="post-expiry-min">
                <span>Expiry Window (Minutes)</span>
              </label>
              <input
                id="post-expiry-min"
                className="field-input"
                value={expiryMinutes}
                onChange={(e) => setExpiryMinutes(e.target.value)}
              />
            </div>
            <div className="field-group">
              <label className="field-label" htmlFor="post-key-epoch">
                <span>Vault Keyset Epoch</span>
              </label>
              <input
                id="post-key-epoch"
                className="field-input"
                value={keyEpochInput}
                onChange={(e) => setKeyEpochInput(e.target.value)}
              />
            </div>
          </div>

          {!config.routerAddress && (
            <div className="field-group">
              <label className="field-label" htmlFor="post-router-addr">
                <span>Domain Router Address (Pre-Deploy Verification)</span>
                <span className="field-hint">Used for domain-separated quoteDigest</span>
              </label>
              <input
                id="post-router-addr"
                className="field-input"
                value={previewRouterAddr}
                onChange={(e) => setPreviewRouterAddr(e.target.value)}
              />
            </div>
          )}

          <button
            type="submit"
            className="btn-terminal"
            disabled={posting || !keysetRecord}
          >
            <ShieldCheck size={14} />
            <span>
              {posting ? "Computing 67-Chain WOTS+ Proof..." : "Sign WOTS+ Quote & Submit"}
            </span>
          </button>

          {postStatus && (
            <div
              className={`status-box ${
                postStatus.ok ? "status-box--ok" : "status-box--err"
              }`}
            >
              {postStatus.msg}
            </div>
          )}
        </form>
      )}
    </div>
  );
}

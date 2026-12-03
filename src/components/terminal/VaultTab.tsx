"use client";

import React, { useEffect, useState } from "react";
import {
  type Address,
  type Hex,
  formatUnits,
  isAddress,
  parseEther,
  parseUnits,
} from "viem";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import {
  Download,
  KeyRound,
  Lock,
  ShieldCheck,
  Upload,
  Wallet,
} from "lucide-react";
import { QUANTUM_QUOTE_VAULT_ABI } from "@/lib/abi";
import {
  CLIENT_TOKEN_PRESETS,
  ELYSIUM_CHAIN_ID,
  ERC20_APPROVE_ABI,
  explorerTxUrl,
  getPublicContractConfig,
  truncateHex,
} from "@/lib/web3";
import {
  type SelectableTreeHeight,
  type WotsProof,
  KEYSET_DEPTH_OPTIONS,
  computeVaultWithdrawDigest,
  generateWotsKeysetAsync,
  signWotsDigest,
  verifyWotsProof,
} from "@/lib/wots";
import {
  type EncryptedKeysetBundle,
  type StoredKeysetRecord,
  createKeysetRecordFromKeyset,
  decryptKeysetBundle,
  exportEncryptedKeysetBundle,
  getNextUnusedLeaf,
  hydrateKeyset,
  markLeafUsedInRecord,
  normalizeImportedKeysetRecord,
  saveStoredKeysetRecord,
} from "@/lib/keysetStorage";

interface VaultTabProps {
  keysetRecord: StoredKeysetRecord | null;
  onKeysetUpdated: (next: StoredKeysetRecord) => void;
}

interface PendingWithdrawProof {
  digest: Hex;
  proof: WotsProof;
  reconstructedRoot: Hex;
  epoch: bigint;
  token: Address;
  amount: bigint;
  recipient: Address;
  deadline: bigint;
  unwrapHype: boolean;
}

export function VaultTab({ keysetRecord, onKeysetUpdated }: VaultTabProps) {
  const { address, isConnected } = useAccount();
  const publicClient = usePublicClient({ chainId: ELYSIUM_CHAIN_ID });
  const { writeContractAsync } = useWriteContract();
  const config = getPublicContractConfig();

  const [treeHeight, setTreeHeight] = useState<SelectableTreeHeight>(6);
  const [generating, setGenerating] = useState(false);
  const [genProgress, setGenProgress] = useState<{ done: number; total: number } | null>(null);
  const [backupPassphrase, setBackupPassphrase] = useState("");
  const [keysetStatus, setKeysetStatus] = useState<{ ok: boolean; msg: string; tx?: string } | null>(null);

  // On-chain vault telemetry when deployed + connected
  const [onChainEpoch, setOnChainEpoch] = useState<bigint>(1n);
  const [onChainRoot, setOnChainRoot] = useState<string | null>(null);
  const [onChainUsedCount, setOnChainUsedCount] = useState<number>(0);
  const [vaultBalances, setVaultBalances] = useState<Record<string, bigint>>({});

  // Deposit state
  const [depositAsset, setDepositAsset] = useState<string>("HYPE");
  const [depositAmount, setDepositAmount] = useState<string>("1");
  const [depositing, setDepositing] = useState(false);
  const [depositStatus, setDepositStatus] = useState<{ ok: boolean; msg: string; tx?: string } | null>(null);

  // PQ Withdraw state
  const [withdrawToken, setWithdrawToken] = useState<Address>(
    CLIENT_TOKEN_PRESETS[0].address
  );
  const [withdrawAmount, setWithdrawAmount] = useState<string>("1");
  const [withdrawRecipient, setWithdrawRecipient] = useState<string>("");
  const [unwrapHype, setUnwrapHype] = useState<boolean>(false);
  const [pendingProof, setPendingProof] = useState<PendingWithdrawProof | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawStatus, setWithdrawStatus] = useState<{ ok: boolean; msg: string; tx?: string } | null>(null);

  useEffect(() => {
    if (address && !withdrawRecipient) {
      setWithdrawRecipient(address);
    }
  }, [address, withdrawRecipient]);

  useEffect(() => {
    let active = true;
    async function loadVaultState() {
      if (!config.vaultAddress || !address || !publicClient) return;
      try {
        const ks = await publicClient.readContract({
          address: config.vaultAddress,
          abi: QUANTUM_QUOTE_VAULT_ABI,
          functionName: "keysets",
          args: [address],
        });
        const bals = await Promise.all(
          CLIENT_TOKEN_PRESETS.map((t) =>
            publicClient.readContract({
              address: config.vaultAddress!,
              abi: QUANTUM_QUOTE_VAULT_ABI,
              functionName: "vaultBalance",
              args: [address, t.address],
            })
          )
        );
        if (!active) return;
        if (ks[5]) {
          setOnChainRoot(ks[0]);
          setOnChainUsedCount(Number(ks[3]));
          setOnChainEpoch(ks[4]);
        }
        const map: Record<string, bigint> = {};
        CLIENT_TOKEN_PRESETS.forEach((t, i) => {
          map[t.symbol] = bals[i];
        });
        setVaultBalances(map);
      } catch {
        // Ignore read error before deploy
      }
    }
    loadVaultState();
    return () => {
      active = false;
    };
  }, [address, config.vaultAddress, publicClient]);

  async function handleGenerateKeyset() {
    const selectedHeight = treeHeight;
    const total = 1 << selectedHeight;
    setGenerating(true);
    setGenProgress({ done: 0, total });
    setKeysetStatus(null);
    try {
      const ks = await generateWotsKeysetAsync(selectedHeight, {
        chunkSize: 4,
        onProgress: (done, count) => setGenProgress({ done, total: count }),
      });
      const rec = createKeysetRecordFromKeyset(
        ks,
        `Elysium PQ Keyset (h=${selectedHeight} · ${total} keys)`
      );
      saveStoredKeysetRecord(rec);
      onKeysetUpdated(rec);
      setKeysetStatus({
        ok: true,
        msg: `Generated ${total}-leaf WOTS+ Merkle keyset (h=${selectedHeight}) locally. Root: ${truncateHex(ks.merkleRoot, 12, 8)}`,
      });
    } catch (err) {
      setKeysetStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "Keyset generation failed",
      });
    } finally {
      setGenerating(false);
      setGenProgress(null);
    }
  }

  async function handleExportBackup() {
    if (!keysetRecord) return;
    try {
      const payload = backupPassphrase.trim()
        ? await exportEncryptedKeysetBundle(keysetRecord, backupPassphrase.trim())
        : keysetRecord;
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = backupPassphrase.trim()
        ? `qntm-wots-keyset-encrypted-${keysetRecord.merkleRoot.slice(2, 10)}.json`
        : `qntm-wots-keyset-${keysetRecord.merkleRoot.slice(2, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setKeysetStatus({
        ok: true,
        msg: backupPassphrase.trim()
          ? "Downloaded AES-256-GCM encrypted keyset backup JSON."
          : "Downloaded keyset backup JSON. Store offline safely.",
      });
    } catch (err) {
      setKeysetStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "Export failed",
      });
    }
  }

  async function handleImportBackup(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setKeysetStatus(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as
        | StoredKeysetRecord
        | EncryptedKeysetBundle;
      let rawRestored: unknown;
      if (
        "format" in parsed &&
        parsed.format === "QUANTUM_DEX_WOTS_KEYSET_ENCRYPTED_V1"
      ) {
        if (!backupPassphrase.trim()) {
          throw new Error("Enter the backup passphrase before importing an encrypted JSON bundle.");
        }
        rawRestored = await decryptKeysetBundle(parsed, backupPassphrase.trim());
      } else {
        rawRestored = parsed;
      }
      const restored = normalizeImportedKeysetRecord(rawRestored);
      saveStoredKeysetRecord(restored);
      onKeysetUpdated(restored);
      setKeysetStatus({
        ok: true,
        msg: `Imported WOTS+ keyset (h=${restored.treeHeight}, ${restored.usedLeaves.length} / ${
          1 << restored.treeHeight
        } leaves used).`,
      });
    } catch (err) {
      setKeysetStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "Failed to import keyset backup",
      });
    } finally {
      e.target.value = "";
    }
  }

  async function handleRegisterOnChain() {
    setKeysetStatus(null);
    if (!keysetRecord) return;
    if (!config.vaultAddress) {
      setKeysetStatus({
        ok: false,
        msg: "Awaiting Elysium Broadcast: vault address not configured yet.",
      });
      return;
    }
    if (!isConnected) {
      setKeysetStatus({ ok: false, msg: "Connect your Elysium wallet first." });
      return;
    }
    try {
      const txHash = await writeContractAsync({
        chainId: ELYSIUM_CHAIN_ID,
        address: config.vaultAddress,
        abi: QUANTUM_QUOTE_VAULT_ABI,
        functionName: "registerKeyset",
        args: [
          keysetRecord.merkleRoot,
          keysetRecord.pubSeed,
          keysetRecord.treeHeight,
        ],
      });
      setKeysetStatus({
        ok: true,
        msg: `Submitted registerKeyset(${truncateHex(keysetRecord.merkleRoot, 8, 6)}) on Elysium.`,
        tx: txHash,
      });
    } catch (err) {
      setKeysetStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "Failed to register Merkle root",
      });
    }
  }

  async function handleDeposit(e: React.FormEvent) {
    e.preventDefault();
    setDepositStatus(null);
    if (!config.vaultAddress) {
      setDepositStatus({
        ok: false,
        msg: "Awaiting Elysium Broadcast: vault address not configured yet.",
      });
      return;
    }
    if (!isConnected || !address) {
      setDepositStatus({ ok: false, msg: "Connect your Elysium wallet first." });
      return;
    }

    setDepositing(true);
    try {
      if (depositAsset === "HYPE") {
        const wei = parseEther(depositAmount.trim() || "0");
        if (wei <= 0n) throw new Error("Amount must be greater than zero.");
        const txHash = await writeContractAsync({
          chainId: ELYSIUM_CHAIN_ID,
          address: config.vaultAddress,
          abi: QUANTUM_QUOTE_VAULT_ABI,
          functionName: "depositHype",
          value: wei,
        });
        setDepositStatus({
          ok: true,
          msg: `Deposited ${depositAmount} native HYPE (wrapped to WHYPE inside QuantumQuoteVault).`,
          tx: txHash,
        });
      } else {
        const preset = CLIENT_TOKEN_PRESETS.find((t) => t.symbol === depositAsset);
        if (!preset) throw new Error("Unsupported token selection.");
        const amt = parseUnits(depositAmount.trim() || "0", preset.decimals);
        if (amt <= 0n) throw new Error("Amount must be greater than zero.");

        if (publicClient) {
          const allowance = await publicClient.readContract({
            address: preset.address,
            abi: ERC20_APPROVE_ABI,
            functionName: "allowance",
            args: [address, config.vaultAddress],
          });
          if (allowance < amt) {
            const approveTx = await writeContractAsync({
              chainId: ELYSIUM_CHAIN_ID,
              address: preset.address,
              abi: ERC20_APPROVE_ABI,
              functionName: "approve",
              args: [config.vaultAddress, amt],
            });
            await publicClient.waitForTransactionReceipt({ hash: approveTx });
          }
        }

        const txHash = await writeContractAsync({
          chainId: ELYSIUM_CHAIN_ID,
          address: config.vaultAddress,
          abi: QUANTUM_QUOTE_VAULT_ABI,
          functionName: "deposit",
          args: [preset.address, amt],
        });
        setDepositStatus({
          ok: true,
          msg: `Deposited ${depositAmount} ${preset.symbol} into QuantumQuoteVault.`,
          tx: txHash,
        });
      }
    } catch (err) {
      setDepositStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "Deposit failed",
      });
    } finally {
      setDepositing(false);
    }
  }

  function handleBuildWithdrawProof() {
    setWithdrawStatus(null);
    if (!keysetRecord) {
      setWithdrawStatus({
        ok: false,
        msg: "Generate or import a browser WOTS+ keyset first.",
      });
      return;
    }
    const nextLeaf = getNextUnusedLeaf(keysetRecord);
    if (nextLeaf === null) {
      setWithdrawStatus({ ok: false, msg: "No unused leaves remaining in this keyset." });
      return;
    }

    const recipient = withdrawRecipient.trim();
    if (!isAddress(recipient)) {
      setWithdrawStatus({ ok: false, msg: "Enter a valid recipient EVM address." });
      return;
    }

    const tokenMeta = CLIENT_TOKEN_PRESETS.find(
      (t) => t.address.toLowerCase() === withdrawToken.toLowerCase()
    );
    const decimals = tokenMeta?.decimals ?? 18;
    const amount = parseUnits(withdrawAmount.trim() || "0", decimals);
    if (amount <= 0n) {
      setWithdrawStatus({ ok: false, msg: "Withdrawal amount must be greater than zero." });
      return;
    }
    if (
      unwrapHype &&
      withdrawToken.toLowerCase() !== CLIENT_TOKEN_PRESETS[0].address.toLowerCase()
    ) {
      setWithdrawStatus({ ok: false, msg: "Unwrap to native HYPE requires WHYPE token." });
      return;
    }

    const effectiveVault: Address =
      config.vaultAddress ?? "0x2222222222222222222222222222222222222222";
    const account: Address =
      address ?? "0x00000000000000000000000000000000000a11ce";
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 1800);

    const digest = computeVaultWithdrawDigest({
      chainId: ELYSIUM_CHAIN_ID,
      vaultAddress: effectiveVault,
      account,
      epoch: onChainEpoch,
      token: withdrawToken,
      amount,
      recipient,
      deadline,
      unwrapHype,
    });

    const hydrated = hydrateKeyset(keysetRecord);
    const proof = signWotsDigest(hydrated, nextLeaf, digest);
    const check = verifyWotsProof(digest, hydrated.pubSeed, hydrated.merkleRoot, proof);
    if (!check.valid) {
      setWithdrawStatus({ ok: false, msg: "Generated proof failed local verification." });
      return;
    }

    setPendingProof({
      digest,
      proof,
      reconstructedRoot: check.reconstructedRoot,
      epoch: onChainEpoch,
      token: withdrawToken,
      amount,
      recipient,
      deadline,
      unwrapHype,
    });
    setWithdrawStatus({
      ok: true,
      msg: `Built & verified WOTS+ withdrawal proof for leaf #${proof.leafIndex}. Review proof hash below before broadcasting.`,
    });
  }

  async function handleExecuteWithdraw() {
    if (!pendingProof || !keysetRecord) return;
    if (!config.vaultAddress) {
      setWithdrawStatus({
        ok: false,
        msg: "Awaiting Elysium Broadcast: vault address not configured yet. Proof verified locally.",
      });
      return;
    }
    if (!isConnected || !address) {
      setWithdrawStatus({ ok: false, msg: "Connect your Elysium wallet to broadcast." });
      return;
    }

    setWithdrawing(true);
    try {
      const sigTuple = pendingProof.proof.signature as unknown as readonly [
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
        address: config.vaultAddress,
        abi: QUANTUM_QUOTE_VAULT_ABI,
        functionName: "withdrawWithPQProof",
        args: [
          address,
          pendingProof.token,
          pendingProof.amount,
          pendingProof.recipient,
          pendingProof.deadline,
          pendingProof.unwrapHype,
          {
            leafIndex: pendingProof.proof.leafIndex,
            signature: sigTuple,
            merklePath: [...pendingProof.proof.merklePath],
          },
        ],
      });

      const updated = markLeafUsedInRecord(
        keysetRecord,
        pendingProof.proof.leafIndex
      );
      onKeysetUpdated(updated);
      setPendingProof(null);
      setWithdrawStatus({
        ok: true,
        msg: `PQ withdrawal submitted via WOTS+ leaf #${pendingProof.proof.leafIndex}.`,
        tx: txHash,
      });
    } catch (err) {
      setWithdrawStatus({
        ok: false,
        msg: err instanceof Error ? err.message : "PQ withdrawal failed",
      });
    } finally {
      setWithdrawing(false);
    }
  }

  const totalLeaves = keysetRecord ? 1 << keysetRecord.treeHeight : 64;
  const usedLeaves = keysetRecord ? keysetRecord.usedLeaves.length : 0;
  const usagePct = Math.min(100, Math.round((usedLeaves / totalLeaves) * 100));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      {/* KEYSET MANAGER */}
      <div className="terminal-panel">
        <div className="panel-heading">
          <h2 className="panel-title">Browser WOTS+ Merkle Keyset Manager</h2>
          <span
            style={{
              fontFamily: "var(--font-mono), monospace",
              fontSize: "11px",
              color: keysetRecord ? "var(--emerald)" : "var(--stage-slate)",
            }}
          >
            {keysetRecord
              ? `${usedLeaves} / ${totalLeaves} LEAVES USED (${usagePct}%)`
              : "NO KEYSET ACTIVE"}
          </span>
        </div>

        <div className="terminal-grid-2">
          <div>
            <div className="field-group">
              <div className="field-label">
                <span>Keyset Depth (uint256 Bitmap Capacity)</span>
                <span className="field-hint">
                  h={treeHeight} ({1 << treeHeight} one-time signatures)
                </span>
              </div>
              <div className="preset-row" style={{ marginBottom: 0 }}>
                {KEYSET_DEPTH_OPTIONS.map((opt) => (
                  <button
                    key={`vault-depth-${opt.treeHeight}`}
                    type="button"
                    className="preset-chip"
                    data-active={treeHeight === opt.treeHeight}
                    disabled={generating}
                    onClick={() => setTreeHeight(opt.treeHeight)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {generating && genProgress && (
              <div className="status-box" style={{ marginTop: 0, marginBottom: "12px" }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    fontSize: "11px",
                    color: "var(--cyan)",
                  }}
                >
                  <span>
                    Deriving {genProgress.total}-leaf WOTS+ Merkle tree (h={treeHeight})...
                  </span>
                  <span>
                    {genProgress.done} / {genProgress.total} (
                    {Math.round((genProgress.done / Math.max(1, genProgress.total)) * 100)}%)
                  </span>
                </div>
                <div className="progress-track" style={{ marginBottom: 0 }}>
                  <div
                    className="progress-fill"
                    style={{
                      width: `${Math.round(
                        (genProgress.done / Math.max(1, genProgress.total)) * 100
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}

            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "12px" }}>
              <button
                type="button"
                className="btn-terminal"
                onClick={() => void handleGenerateKeyset()}
                disabled={generating}
              >
                <KeyRound size={14} />
                <span>
                  {generating && genProgress
                    ? `Deriving ${genProgress.done}/${genProgress.total} Leaves...`
                    : `Generate ${1 << treeHeight}-Key Keyset`}
                </span>
              </button>

              <button
                type="button"
                className="btn-terminal btn-terminal--emerald"
                onClick={handleRegisterOnChain}
                disabled={!keysetRecord || !config.vaultAddress}
              >
                <ShieldCheck size={14} />
                <span>
                  {config.vaultAddress
                    ? "Register Root On-Chain"
                    : "Awaiting Broadcast"}
                </span>
              </button>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="vault-backup-pass">
                <span>Optional Backup Passphrase (AES-256-GCM)</span>
                <span className="field-hint">Leave blank for raw JSON backup</span>
              </label>
              <input
                id="vault-backup-pass"
                type="password"
                className="field-input"
                value={backupPassphrase}
                onChange={(e) => setBackupPassphrase(e.target.value)}
              />
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
              <button
                type="button"
                className="btn-terminal btn-terminal--ghost"
                onClick={handleExportBackup}
                disabled={!keysetRecord}
              >
                <Download size={13} />
                <span>Download Backup JSON</span>
              </button>

              <label
                className="btn-terminal btn-terminal--ghost"
                style={{ cursor: "pointer" }}
              >
                <Upload size={13} />
                <span>Import JSON</span>
                <input
                  type="file"
                  accept="application/json"
                  onChange={handleImportBackup}
                  style={{ display: "none" }}
                />
              </label>
            </div>
          </div>

          <div className="status-box" style={{ marginTop: 0 }}>
            {keysetRecord ? (
              <>
                <div style={{ color: "var(--cyan)", marginBottom: "6px" }}>
                  ACTIVE LOCAL KEYSET // HEIGHT {keysetRecord.treeHeight} ({totalLeaves} LEAVES)
                </div>
                <div>Merkle Root: {keysetRecord.merkleRoot}</div>
                <div style={{ marginTop: "4px" }}>PubSeed: {keysetRecord.pubSeed}</div>
                <div style={{ marginTop: "8px" }}>
                  Leaf Usage: {usedLeaves} / {totalLeaves} leaves burned
                </div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${usagePct}%` }} />
                </div>
                <div style={{ color: "var(--stage-slate)", marginTop: "6px" }}>
                  On-Chain Registered Root:{" "}
                  {onChainRoot
                    ? `${truncateHex(onChainRoot, 10, 8)} (Epoch ${onChainEpoch.toString()}, Used ${onChainUsedCount})`
                    : config.vaultAddress
                    ? "Not registered yet for connected address"
                    : "Awaiting Elysium Broadcast"}
                </div>
              </>
            ) : (
              <div>
                No local WOTS+ keyset stored yet. Select 64, 128, or 256 keys and click{" "}
                <strong>Generate Keyset</strong> to derive a Keccak256 WOTS+ Merkle tree
                locally in your browser (or import an existing 64/128/256-leaf JSON backup).
                Private preimages stay strictly in browser storage and your backup file.
              </div>
            )}
          </div>
        </div>

        {keysetStatus && (
          <div
            className={`status-box ${
              keysetStatus.ok ? "status-box--ok" : "status-box--err"
            }`}
          >
            <div>{keysetStatus.msg}</div>
            {keysetStatus.tx && (
              <a
                href={explorerTxUrl(keysetStatus.tx)}
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: "underline", marginTop: "4px", display: "inline-block" }}
              >
                Blockscout Tx: {truncateHex(keysetStatus.tx, 10, 8)}
              </a>
            )}
          </div>
        )}
      </div>

      {/* DEPOSIT & PQ-LOCKED WITHDRAW */}
      <div className="terminal-grid-2">
        {/* DEPOSIT PANEL */}
        <form className="terminal-panel" onSubmit={handleDeposit}>
          <div className="panel-heading">
            <h2 className="panel-title">Deposit into QuantumQuoteVault</h2>
            <Wallet size={14} />
          </div>

          <div className="preset-row">
            {["HYPE", ...CLIENT_TOKEN_PRESETS.map((t) => t.symbol)].map((sym) => (
              <button
                key={sym}
                type="button"
                className="preset-chip"
                data-active={depositAsset === sym}
                onClick={() => setDepositAsset(sym)}
              >
                {sym}
              </button>
            ))}
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="vault-deposit-amt">
              <span>Deposit Amount ({depositAsset})</span>
              <span className="field-hint">
                {depositAsset === "HYPE" ? "Wraps to WHYPE via depositHype()" : "ERC-20 approve + deposit()"}
              </span>
            </label>
            <input
              id="vault-deposit-amt"
              className="field-input"
              value={depositAmount}
              onChange={(e) => setDepositAmount(e.target.value)}
            />
          </div>

          <button
            type="submit"
            className="btn-terminal btn-terminal--emerald"
            disabled={!config.vaultAddress || depositing}
          >
            <span>
              {!config.vaultAddress
                ? "Awaiting Elysium Broadcast"
                : depositing
                ? "Depositing..."
                : `Deposit ${depositAsset}`}
            </span>
          </button>

          <div className="status-box">
            <div style={{ color: "var(--stage-slate)", marginBottom: "6px" }}>
              ON-CHAIN PQ VAULT BALANCES
            </div>
            {CLIENT_TOKEN_PRESETS.map((t) => (
              <div
                key={t.symbol}
                style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}
              >
                <span>{t.symbol}</span>
                <span>
                  {vaultBalances[t.symbol] !== undefined
                    ? formatUnits(vaultBalances[t.symbol], t.decimals)
                    : "0"}
                </span>
              </div>
            ))}
          </div>

          {depositStatus && (
            <div
              className={`status-box ${
                depositStatus.ok ? "status-box--ok" : "status-box--err"
              }`}
            >
              <div>{depositStatus.msg}</div>
              {depositStatus.tx && (
                <a
                  href={explorerTxUrl(depositStatus.tx)}
                  target="_blank"
                  rel="noreferrer"
                  style={{ textDecoration: "underline", marginTop: "4px", display: "inline-block" }}
                >
                  Blockscout Tx: {truncateHex(depositStatus.tx, 10, 8)}
                </a>
              )}
            </div>
          )}
        </form>

        {/* PQ-LOCKED WITHDRAWAL PANEL */}
        <div className="terminal-panel">
          <div className="panel-heading">
            <h2 className="panel-title">PQ-Locked Withdrawal (WOTS+ Only)</h2>
            <Lock size={14} />
          </div>

          <div className="preset-row">
            {CLIENT_TOKEN_PRESETS.map((t) => (
              <button
                key={t.symbol}
                type="button"
                className="preset-chip"
                data-active={withdrawToken.toLowerCase() === t.address.toLowerCase()}
                onClick={() => {
                  setWithdrawToken(t.address);
                  if (t.symbol !== "WHYPE") setUnwrapHype(false);
                }}
              >
                {t.symbol}
              </button>
            ))}
          </div>

          <div className="field-row-2">
            <div className="field-group">
              <label className="field-label" htmlFor="vault-wd-amt">
                <span>Withdraw Amount</span>
              </label>
              <input
                id="vault-wd-amt"
                className="field-input"
                value={withdrawAmount}
                onChange={(e) => setWithdrawAmount(e.target.value)}
              />
            </div>
            <div className="field-group">
              <label className="field-label" htmlFor="vault-wd-rec">
                <span>Recipient Address (0x...)</span>
              </label>
              <input
                id="vault-wd-rec"
                className="field-input"
                value={withdrawRecipient}
                onChange={(e) => setWithdrawRecipient(e.target.value)}
              />
            </div>
          </div>

          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "8px",
              marginBottom: "12px",
              fontFamily: "var(--font-mono), monospace",
              fontSize: "11.5px",
              color: "#c2c8d0",
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              checked={unwrapHype}
              disabled={
                withdrawToken.toLowerCase() !==
                CLIENT_TOKEN_PRESETS[0].address.toLowerCase()
              }
              onChange={(e) => setUnwrapHype(e.target.checked)}
            />
            <span>Unwrap WHYPE to native HYPE on exit</span>
          </label>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
            <button
              type="button"
              className="btn-terminal"
              onClick={handleBuildWithdrawProof}
              disabled={!keysetRecord}
            >
              <ShieldCheck size={14} />
              <span>1. Generate WOTS+ Proof</span>
            </button>

            <button
              type="button"
              className="btn-terminal btn-terminal--emerald"
              onClick={handleExecuteWithdraw}
              disabled={!pendingProof || !config.vaultAddress || withdrawing}
            >
              <span>
                {!config.vaultAddress
                  ? "Awaiting Broadcast"
                  : withdrawing
                  ? "Broadcasting..."
                  : "2. Call withdrawWithPQProof"}
              </span>
            </button>
          </div>

          {pendingProof && (
            <div className="status-box status-box--ok">
              <div>PROOF READY // LEAF INDEX #{pendingProof.proof.leafIndex}</div>
              <div>Withdraw Digest: {pendingProof.digest}</div>
              <div>Verified Root: {pendingProof.reconstructedRoot}</div>
              <div>
                Chains: {pendingProof.proof.signature.length} // Path Depth:{" "}
                {pendingProof.proof.merklePath.length}
              </div>
            </div>
          )}

          {withdrawStatus && (
            <div
              className={`status-box ${
                withdrawStatus.ok ? "status-box--ok" : "status-box--err"
              }`}
            >
              <div>{withdrawStatus.msg}</div>
              {withdrawStatus.tx && (
                <a
                  href={explorerTxUrl(withdrawStatus.tx)}
                  target="_blank"
                  rel="noreferrer"
                  style={{ textDecoration: "underline", marginTop: "4px", display: "inline-block" }}
                >
                  Blockscout Tx: {truncateHex(withdrawStatus.tx, 10, 8)}
                </a>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

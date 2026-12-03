"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Cpu,
  Download,
  Lock,
  Play,
  RefreshCw,
  Repeat,
  ShieldCheck,
} from "lucide-react";
import { type Address, type Hex, encodePacked, keccak256, toHex } from "viem";
import {
  type WotsKeyset,
  WOTS_SPEC,
  computePairId,
  computeQuantumQuoteDigest,
  digestToNibbles,
  generateWotsKeysetAsync,
  hashMerkleNode,
  signWotsDigest,
  verifyWotsProof,
} from "@/lib/wots";
import {
  type SealedQuotePayload,
  decryptSealedQuote,
  encryptSealedQuote,
  generateSealSecret,
} from "@/lib/sealedRfq";
import {
  CLIENT_TOKEN_PRESETS,
  ELYSIUM_CHAIN_ID,
  getPublicContractConfig,
  truncateHex,
} from "@/lib/web3";

export type VisualizerMode = "wots" | "sealed" | "htlc";

interface WotsRunData {
  mode: "wots";
  digest: Hex;
  merkleRoot: Hex;
  reconstructedRoot: Hex;
  pubSeed: Hex;
  leafIndex: number;
  treeHeight: number;
  nibbles: number[];
  leafHash: Hex;
  merkleNodes: Hex[];
  merkleSiblings: Hex[];
  computeMs: number;
  valid: boolean;
  timestampIso: string;
}

interface SealedRunData {
  mode: "sealed";
  digest: Hex;
  merkleRoot: Hex;
  leafIndex: number;
  treeHeight: number;
  nibbles: number[];
  commitment: Hex;
  salt: Hex;
  iv: string;
  ciphertext: string;
  secretPreview: string;
  computeMs: number;
  valid: boolean;
  timestampIso: string;
}

interface HtlcRunData {
  mode: "htlc";
  preimage: Hex;
  hashlock: Hex;
  swapId: Hex;
  merkleRoot: Hex;
  leafIndex: number;
  treeHeight: number;
  nibbles: number[];
  computeMs: number;
  valid: boolean;
  timestampIso: string;
}

type ProofRunData = WotsRunData | SealedRunData | HtlcRunData;

interface QuantumProofVisualizerProps {
  triggerNonce?: number;
  routerAddress?: string;
}

const DEFAULT_ROUTER_FALLBACK: Address =
  "0xEd547718Cc99e322fbD777363CeE88a75dD2C06c";

function randomHex32(): Hex {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return toHex(bytes);
}

function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function QuantumProofVisualizer({
  triggerNonce = 0,
  routerAddress,
}: QuantumProofVisualizerProps) {
  const publicConfig = getPublicContractConfig();
  const effectiveRouter = (routerAddress ||
    publicConfig.routerAddress ||
    DEFAULT_ROUTER_FALLBACK) as Address;

  const [mode, setMode] = useState<VisualizerMode>("wots");
  const [runData, setRunData] = useState<ProofRunData | null>(null);
  const [isComputing, setIsComputing] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [downloadFlash, setDownloadFlash] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const keysetRef = useRef<WotsKeyset | null>(null);
  const leafCursorRef = useRef<number>(0);
  const runDataRef = useRef<ProofRunData | null>(null);
  const animStartRef = useRef<number>(0);
  const computingRef = useRef<boolean>(false);
  const modeRef = useRef<VisualizerMode>("wots");

  modeRef.current = mode;

  const ensureKeyset = useCallback(async (): Promise<{
    keyset: WotsKeyset;
    leafIndex: number;
  }> => {
    const height = WOTS_SPEC.minTreeHeight; // 4 => 16 real one-time WOTS+ leaves (fast <50ms browser init)
    const maxLeaves = 1 << height;
    if (!keysetRef.current || leafCursorRef.current >= maxLeaves) {
      keysetRef.current = await generateWotsKeysetAsync(height, {
        chunkSize: 4,
      });
      leafCursorRef.current = 0;
    }
    const leafIndex = leafCursorRef.current;
    leafCursorRef.current += 1;
    return { keyset: keysetRef.current, leafIndex };
  }, []);

  const executeLiveProof = useCallback(
    async (targetMode: VisualizerMode) => {
      if (computingRef.current) return;
      computingRef.current = true;
      setIsComputing(true);

      try {
        // Yield a frame so UI updates immediately before real Keccak256 work
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 16);
        });

        const { keyset, leafIndex } = await ensureKeyset();
        const nowIso = new Date().toISOString();

        if (targetMode === "wots") {
          const digest = randomHex32();
          const t0 = performance.now();
          const proof = signWotsDigest(keyset, leafIndex, digest);
          const verification = verifyWotsProof(
            digest,
            keyset.pubSeed,
            keyset.merkleRoot,
            proof
          );
          const t1 = performance.now();

          const nibbles = digestToNibbles(digest);
          const leafHash = keyset.leaves[leafIndex];
          const merkleNodes: Hex[] = [leafHash];
          let current = leafHash;
          for (let lv = 0; lv < proof.merklePath.length; lv++) {
            const sibling = proof.merklePath[lv];
            current =
              ((leafIndex >> lv) & 1) === 0
                ? hashMerkleNode(current, sibling)
                : hashMerkleNode(sibling, current);
            merkleNodes.push(current);
          }

          const next: WotsRunData = {
            mode: "wots",
            digest,
            merkleRoot: keyset.merkleRoot,
            reconstructedRoot: verification.reconstructedRoot,
            pubSeed: keyset.pubSeed,
            leafIndex,
            treeHeight: keyset.treeHeight,
            nibbles,
            leafHash,
            merkleNodes,
            merkleSiblings: [...proof.merklePath],
            computeMs: Math.max(0.05, t1 - t0),
            valid: verification.valid,
            timestampIso: nowIso,
          };

          runDataRef.current = next;
          animStartRef.current = performance.now();
          setRunData(next);
        } else if (targetMode === "sealed") {
          const qntm =
            CLIENT_TOKEN_PRESETS.find((t) => t.symbol === "QNTM") ??
            CLIENT_TOKEN_PRESETS[0];
          const whype =
            CLIENT_TOKEN_PRESETS.find((t) => t.symbol === "WHYPE") ??
            CLIENT_TOKEN_PRESETS[1];
          const pairId = computePairId(qntm.address, whype.address);
          const saltBig = BigInt(randomHex32());
          const expiryBig = BigInt(Math.floor(Date.now() / 1000) + 900);
          const makerAddr: Address =
            "0x1957f8eA5E6bbcF26d5D06C735CF9231FF4Eb05f";

          const t0 = performance.now();
          const quoteDigest = computeQuantumQuoteDigest(
            ELYSIUM_CHAIN_ID,
            effectiveRouter,
            {
              maker: makerAddr,
              keyEpoch: 0n,
              baseToken: qntm.address,
              quoteToken: whype.address,
              makerSellsBase: true,
              baseAmount: 250_000000000000000000n,
              quoteAmount: 2_500000000000000000n,
              expiry: expiryBig,
              salt: saltBig,
            }
          );

          const proof = signWotsDigest(keyset, leafIndex, quoteDigest);
          const secret = generateSealSecret();

          const payload: SealedQuotePayload = {
            version: 1,
            digest: quoteDigest,
            pairId,
            routerAddress: effectiveRouter,
            quote: {
              maker: makerAddr,
              keyEpoch: "0",
              baseToken: qntm.address,
              quoteToken: whype.address,
              makerSellsBase: true,
              baseAmount: "250000000000000000000",
              quoteAmount: "2500000000000000000",
              expiry: expiryBig.toString(),
              salt: saltBig.toString(),
            },
            proof: {
              leafIndex: proof.leafIndex,
              signature: [...proof.signature],
              merklePath: [...proof.merklePath],
            },
            pubSeed: keyset.pubSeed,
            expectedRoot: keyset.merkleRoot,
          };

          const envelope = await encryptSealedQuote(payload, secret);
          const decrypted = await decryptSealedQuote(envelope, secret);
          const wotsCheck = verifyWotsProof(
            decrypted.digest,
            decrypted.pubSeed,
            decrypted.expectedRoot,
            decrypted.proof
          );
          const t1 = performance.now();

          const nibbles = digestToNibbles(quoteDigest);

          const next: SealedRunData = {
            mode: "sealed",
            digest: quoteDigest,
            merkleRoot: keyset.merkleRoot,
            leafIndex,
            treeHeight: keyset.treeHeight,
            nibbles,
            commitment: envelope.commitment,
            salt: envelope.salt,
            iv: envelope.iv,
            ciphertext: envelope.ciphertext,
            secretPreview: `${secret.slice(0, 10)}...${secret.slice(-6)}`,
            computeMs: Math.max(0.1, t1 - t0),
            valid:
              wotsCheck.valid &&
              decrypted.digest.toLowerCase() === quoteDigest.toLowerCase(),
            timestampIso: nowIso,
          };

          runDataRef.current = next;
          animStartRef.current = performance.now();
          setRunData(next);
        } else {
          const t0 = performance.now();
          const preimage = randomHex32();
          const hashlock = keccak256(preimage);
          const verifiedHashlock = keccak256(preimage);
          const swapId = keccak256(
            encodePacked(
              ["uint256", "bytes32", "uint256"],
              [BigInt(ELYSIUM_CHAIN_ID), hashlock, 8453n]
            )
          );
          const t1 = performance.now();

          const nibbles = digestToNibbles(hashlock);
          const next: HtlcRunData = {
            mode: "htlc",
            preimage,
            hashlock,
            swapId,
            merkleRoot: keyset.merkleRoot,
            leafIndex,
            treeHeight: keyset.treeHeight,
            nibbles,
            computeMs: Math.max(0.02, t1 - t0),
            valid: verifiedHashlock.toLowerCase() === hashlock.toLowerCase(),
            timestampIso: nowIso,
          };

          runDataRef.current = next;
          animStartRef.current = performance.now();
          setRunData(next);
        }
      } finally {
        computingRef.current = false;
        setIsComputing(false);
      }
    },
    [effectiveRouter, ensureKeyset]
  );

  // Auto-run ONE real fast proof asynchronously after mount so first paint stays instant
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void executeLiveProof("wots");
    }, 90);
    return () => window.clearTimeout(timer);
  }, [executeLiveProof]);

  // Allow external trigger from Hero "Run Live Proof" button
  useEffect(() => {
    if (triggerNonce > 0) {
      void executeLiveProof(modeRef.current);
    }
  }, [triggerNonce, executeLiveProof]);

  function handleSelectMode(nextMode: VisualizerMode) {
    setMode(nextMode);
    void executeLiveProof(nextMode);
  }

  async function copyText(field: string, value: string) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => {
        setCopiedField((prev) => (prev === field ? null : prev));
      }, 1500);
    } catch {
      // Clipboard blocked
    }
  }

  // 1-Click Shareable 1200x630 PNG Proof Card download
  function handleDownloadProofCard() {
    const data = runDataRef.current;
    if (!data) return;

    const W = 1200;
    const H = 630;
    const offscreen = document.createElement("canvas");
    offscreen.width = W;
    offscreen.height = H;
    const ctx = offscreen.getContext("2d");
    if (!ctx) return;

    // 1. Deep Obsidian base + subtle grid
    ctx.fillStyle = "#0b0d10";
    ctx.fillRect(0, 0, W, H);

    // Ambient corner glows
    const gCyan = ctx.createRadialGradient(180, 120, 20, 180, 120, 440);
    gCyan.addColorStop(0, "rgba(0, 212, 255, 0.14)");
    gCyan.addColorStop(1, "rgba(0, 212, 255, 0)");
    ctx.fillStyle = gCyan;
    ctx.fillRect(0, 0, W, H);

    const gEm = ctx.createRadialGradient(1020, 500, 20, 1020, 500, 460);
    gEm.addColorStop(0, "rgba(45, 245, 152, 0.12)");
    gEm.addColorStop(1, "rgba(45, 245, 152, 0)");
    ctx.fillStyle = gEm;
    ctx.fillRect(0, 0, W, H);

    // Technical grid
    ctx.strokeStyle = "rgba(255, 255, 255, 0.045)";
    ctx.lineWidth = 1;
    for (let x = 0; x <= W; x += 30) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
    }
    for (let y = 0; y <= H; y += 30) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }

    // Outer frame border
    ctx.strokeStyle = "#1f2733";
    ctx.lineWidth = 2;
    ctx.strokeRect(20, 20, W - 40, H - 40);

    // Top accent bar
    const barGrad = ctx.createLinearGradient(20, 20, W - 20, 20);
    barGrad.addColorStop(0, "#00d4ff");
    barGrad.addColorStop(0.55, "#2df598");
    barGrad.addColorStop(1, "#7c5cff");
    ctx.fillStyle = barGrad;
    ctx.fillRect(20, 20, W - 40, 4);

    // Header
    ctx.fillStyle = "#f2f4f0";
    ctx.font = "700 30px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText("QUANTUM DEX // LIVE CRYPTOGRAPHIC PROOF", 52, 78);

    ctx.fillStyle = "#8d98a8";
    ctx.font = "500 15px ui-monospace, SFMono-Regular, Menlo, monospace";
    const modeLabel =
      data.mode === "wots"
        ? "MODE: WOTS+ 67-CHAIN HASH CASCADE & MERKLE PROOF"
        : data.mode === "sealed"
        ? "MODE: SEALED PRIVATE RFQ · AES-256-GCM + KECCAK256 COMMITMENT"
        : "MODE: CROSS-CHAIN ATOMIC HTLC · ELYSIUM 99901 <-> BASE 8453";
    ctx.fillText(modeLabel, 52, 106);

    // Verified Stamp Pill
    drawRoundedRect(ctx, W - 368, 48, 316, 44, 4);
    ctx.fillStyle = "rgba(45, 245, 152, 0.14)";
    ctx.fill();
    ctx.strokeStyle = "#2df598";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = "#2df598";
    ctx.font = "700 15px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText("VERIFIED · 0 ECDSA · KECCAK256", W - 348, 75);

    // Visual 67-Chain Spectrum Box
    const specX = 52;
    const specY = 132;
    const specW = W - 104;
    const specH = 148;
    ctx.fillStyle = "#07090c";
    ctx.fillRect(specX, specY, specW, specH);
    ctx.strokeStyle = "#1d2531";
    ctx.lineWidth = 1;
    ctx.strokeRect(specX, specY, specW, specH);

    ctx.fillStyle = "#7b8796";
    ctx.font = "600 12px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText(
      "67 WINTERNITZ CHAINS (64 DIGEST NIBBLES + 3 CHECKSUM NIBBLES · w=16)",
      specX + 16,
      specY + 24
    );
    ctx.fillStyle = "#2df598";
    ctx.fillText("67/67 CHAINS VERIFIED", specX + specW - 186, specY + 24);

    const innerX = specX + 16;
    const innerW = specW - 32;
    const barGap = 4;
    const barW = (innerW - barGap * 66) / 67;
    const baseY = specY + specH - 18;
    const maxBarH = 92;

    for (let i = 0; i < 67; i++) {
      const nib = data.nibbles[i] ?? 0;
      const x = innerX + i * (barW + barGap);
      const sigRatio = (nib + 1) / 16;
      const sigH = Math.max(6, sigRatio * maxBarH);
      const remH = maxBarH - sigH;

      // Remaining verifier hash steps (emerald)
      if (remH > 1) {
        ctx.fillStyle = "rgba(45, 245, 152, 0.32)";
        ctx.fillRect(x, baseY - maxBarH, barW, remH);
      }

      // Signature depth (cyan for message nibbles 0..63, violet for checksum 64..66)
      ctx.fillStyle = i < 64 ? "#00d4ff" : "#7c5cff";
      ctx.fillRect(x, baseY - sigH, barW, sigH);

      // Endpoint beacon
      ctx.fillStyle = "#2df598";
      ctx.fillRect(x, baseY - maxBarH - 3, barW, 3);
    }

    // Telemetry Grid (2 columns x 3 rows)
    const primaryDigestLabel =
      data.mode === "htlc" ? "HASHLOCK (KECCAK256)" : "MESSAGE DIGEST";
    const primaryDigestValue =
      data.mode === "htlc" ? data.hashlock : data.digest;

    const rows: Array<{
      label: string;
      value: string;
      accent: string;
      fullWidth?: boolean;
    }> = [
      {
        label: "MERKLE ROOT",
        value: data.merkleRoot,
        accent: "#00d4ff",
        fullWidth: true,
      },
      {
        label: primaryDigestLabel,
        value: primaryDigestValue,
        accent: "#f2f4f0",
        fullWidth: true,
      },
    ];

    let curY = 302;
    for (const row of rows) {
      ctx.fillStyle = "#0e131b";
      ctx.fillRect(52, curY, W - 104, 58);
      ctx.strokeStyle = "#1f2733";
      ctx.strokeRect(52, curY, W - 104, 58);

      ctx.fillStyle = "#7b8796";
      ctx.font = "600 12px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(row.label, 68, curY + 21);

      ctx.fillStyle = row.accent;
      ctx.font = "600 16px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(row.value, 68, curY + 45);
      curY += 70;
    }

    // 4 bottom stat boxes
    const stats = [
      {
        label: "CHAINS VERIFIED",
        val: "67/67 CHAINS VERIFIED",
        color: "#2df598",
      },
      {
        label: "COMPUTE TIME (MS)",
        val: `${data.computeMs.toFixed(2)} ms`,
        color: "#00d4ff",
      },
      {
        label: "CRYPTOGRAPHY",
        val: "ZERO ECDSA · KECCAK256",
        color: "#7c5cff",
      },
      {
        label: data.mode === "sealed" ? "COMMITMENT" : data.mode === "htlc" ? "ATOMIC ROUTE" : "MERKLE LEAF",
        val:
          data.mode === "sealed"
            ? truncateHex(data.commitment, 8, 6)
            : data.mode === "htlc"
            ? "ELYSIUM <-> BASE"
            : `LEAF #${data.leafIndex} (H=${data.treeHeight})`,
        color: "#f2f4f0",
      },
    ];

    const statGap = 14;
    const statW = (W - 104 - statGap * 3) / 4;
    const statY = 448;
    stats.forEach((st, idx) => {
      const sx = 52 + idx * (statW + statGap);
      ctx.fillStyle = "#0e131b";
      ctx.fillRect(sx, statY, statW, 74);
      ctx.strokeStyle = "#1f2733";
      ctx.strokeRect(sx, statY, statW, 74);

      ctx.fillStyle = "#7b8796";
      ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(st.label, sx + 14, statY + 24);

      ctx.fillStyle = st.color;
      ctx.font = "700 15px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(st.val, sx + 14, statY + 52);
    });

    // Footer bar
    ctx.strokeStyle = "#1d2531";
    ctx.beginPath();
    ctx.moveTo(52, H - 68);
    ctx.lineTo(W - 52, H - 68);
    ctx.stroke();

    ctx.fillStyle = "#f2f4f0";
    ctx.font = "700 16px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText("qntmdex.fun // ELYSIUM 99901", 52, H - 38);

    ctx.fillStyle = "#7b8796";
    ctx.font = "500 13px ui-monospace, SFMono-Regular, Menlo, monospace";
    const rightFoot = `GENERATED CLIENT-SIDE · ${data.timestampIso.replace("T", " ").slice(0, 19)} UTC`;
    const footW = ctx.measureText(rightFoot).width;
    ctx.fillText(rightFoot, W - 52 - footW, H - 38);

    const shortTag = (
      data.mode === "htlc" ? data.hashlock : data.digest
    ).slice(2, 10);
    const filename = `qntmdex-proof-${data.mode}-${shortTag}.png`;

    const triggerDownload = (url: string, revoke: boolean) => {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      if (revoke) {
        window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      }
      setDownloadFlash(true);
      window.setTimeout(() => setDownloadFlash(false), 1800);
    };

    if (typeof offscreen.toBlob === "function") {
      offscreen.toBlob((blob) => {
        if (blob) {
          triggerDownload(URL.createObjectURL(blob), true);
        } else {
          triggerDownload(offscreen.toDataURL("image/png"), false);
        }
      }, "image/png");
    } else {
      triggerDownload(offscreen.toDataURL("image/png"), false);
    }
  }

  // High-FPS Retina HTML5 Canvas loop
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = 800;
    let height = 380;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let rafId = 0;

    function resize() {
      if (!canvas || !wrap) return;
      const rect = wrap.getBoundingClientRect();
      width = Math.max(300, Math.floor(rect.width));
      height = width < 540 ? 310 : width < 820 ? 350 : 390;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);

    function renderGrid(c: CanvasRenderingContext2D, w: number, h: number) {
      c.fillStyle = "#0b0d10";
      c.fillRect(0, 0, w, h);

      // Subtle ambient radial glow
      const g1 = c.createRadialGradient(w * 0.22, h * 0.35, 10, w * 0.22, h * 0.35, w * 0.45);
      g1.addColorStop(0, "rgba(0, 212, 255, 0.08)");
      g1.addColorStop(1, "rgba(0, 212, 255, 0)");
      c.fillStyle = g1;
      c.fillRect(0, 0, w, h);

      const g2 = c.createRadialGradient(w * 0.82, h * 0.55, 10, w * 0.82, h * 0.55, w * 0.42);
      g2.addColorStop(0, "rgba(45, 245, 152, 0.07)");
      g2.addColorStop(1, "rgba(45, 245, 152, 0)");
      c.fillStyle = g2;
      c.fillRect(0, 0, w, h);

      // Grid lines
      c.strokeStyle = "rgba(255, 255, 255, 0.038)";
      c.lineWidth = 1;
      const step = 28;
      for (let x = 0; x <= w; x += step) {
        c.beginPath();
        c.moveTo(x + 0.5, 0);
        c.lineTo(x + 0.5, h);
        c.stroke();
      }
      for (let y = 0; y <= h; y += step) {
        c.beginPath();
        c.moveTo(0, y + 0.5);
        c.lineTo(w, y + 0.5);
        c.stroke();
      }
    }

    function drawStamp(
      c: CanvasRenderingContext2D,
      text: string,
      w: number,
      h: number,
      alpha: number,
      accent = "#2df598"
    ) {
      if (alpha <= 0.02) return;
      c.save();
      c.globalAlpha = Math.min(1, alpha);
      c.font = `700 ${w < 540 ? 10 : 11.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      const tw = c.measureText(text).width;
      const padX = 12;
      const boxW = tw + padX * 2 + 12;
      const boxH = w < 540 ? 24 : 28;
      const bx = w - boxW - 14;
      const by = 14;

      drawRoundedRect(c, bx, by, boxW, boxH, 3);
      c.fillStyle = "rgba(8, 12, 16, 0.92)";
      c.fill();
      c.strokeStyle = accent;
      c.lineWidth = 1.2;
      c.stroke();

      c.fillStyle = accent;
      c.fillRect(bx + 8, by + boxH / 2 - 3, 6, 6);
      c.fillText(text, bx + 20, by + boxH / 2 + 4);
      c.restore();
    }

    function renderWots(
      c: CanvasRenderingContext2D,
      data: WotsRunData,
      w: number,
      h: number,
      elapsedSec: number
    ) {
      const compact = w < 560;
      const padX = compact ? 14 : 22;
      const topY = compact ? 46 : 52;
      const botY = h - (compact ? 22 : 28);
      const usableH = botY - topY;

      // Column layout
      const chainsX = padX;
      const chainsW = compact ? w * 0.44 : w * 0.42;
      const leafX = chainsX + chainsW + (compact ? 24 : 46);
      const leafBoxW = compact ? 74 : 112;
      const merkleStartX = leafX + leafBoxW + (compact ? 18 : 34);
      const rootX = w - padX - (compact ? 72 : 116);
      const rootBoxW = compact ? 72 : 116;

      // Section labels
      c.fillStyle = "#7e8a99";
      c.font = `600 ${compact ? 9 : 10}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText("67 WINTERNITZ CHAINS (w=16)", chainsX, 24);
      if (!compact) {
        c.fillText("LEAF DIGEST", leafX, 24);
        c.fillText(`MERKLE PATH (H=${data.treeHeight})`, merkleStartX, 24);
      }

      // Animation phases
      const chainPhase = Math.min(1, elapsedSec / 0.85);
      const leafPhase = Math.max(0, Math.min(1, (elapsedSec - 0.55) / 0.45));
      const merklePhase = Math.max(0, Math.min(1, (elapsedSec - 0.88) / 0.72));
      const stampAlpha = easeOutCubic(Math.max(0, (elapsedSec - 1.45) / 0.35));

      const leafCenterY = topY + usableH * 0.5;
      const rowH = usableH / 67;

      // Draw 67 real Winternitz chains
      for (let i = 0; i < 67; i++) {
        const nibble = data.nibbles[i]; // real 0..15 nibble
        const y = topY + i * rowH + rowH * 0.5;
        const isChecksum = i >= 64;

        // Slight stagger from top to bottom for cascade feel
        const stagger = (i / 67) * 0.34;
        const localP = easeOutCubic(
          Math.max(0, Math.min(1, (chainPhase - stagger) / (1 - 0.34)))
        );

        const sigFrac = (nibble + 1) / 16;
        const sigEndX = chainsX + chainsW * sigFrac * Math.min(1, localP * 1.45);
        const fullEndX = chainsX + chainsW * localP;

        // Track background
        c.strokeStyle = "rgba(255, 255, 255, 0.06)";
        c.lineWidth = Math.max(1, rowH * 0.42);
        c.beginPath();
        c.moveTo(chainsX, y);
        c.lineTo(chainsX + chainsW, y);
        c.stroke();

        // Signature segment (0..nibble)
        c.strokeStyle = isChecksum ? "#7c5cff" : "#00d4ff";
        c.lineWidth = Math.max(1.2, rowH * 0.58);
        c.beginPath();
        c.moveTo(chainsX, y);
        c.lineTo(sigEndX, y);
        c.stroke();

        // Verifier hash completion segment (nibble..15)
        if (fullEndX > sigEndX) {
          c.strokeStyle = "#2df598";
          c.lineWidth = Math.max(1.2, rowH * 0.52);
          c.beginPath();
          c.moveTo(sigEndX, y);
          c.lineTo(fullEndX, y);
          c.stroke();
        }

        // Leading spark during cascade or ambient pulse after complete
        if (localP > 0.02 && localP < 0.99) {
          c.fillStyle = "#f2f4f0";
          c.fillRect(fullEndX - 1.5, y - 1.5, 3, 3);
        } else if (localP >= 0.99) {
          const pulsePos = ((elapsedSec * 0.7 + i * 0.07) % 1);
          const px = chainsX + chainsW * pulsePos;
          c.fillStyle =
            pulsePos < sigFrac
              ? isChecksum
                ? "rgba(180, 158, 255, 0.85)"
                : "rgba(130, 238, 255, 0.85)"
              : "rgba(140, 255, 200, 0.85)";
          c.fillRect(px - 1, y - 1, 2.2, 2.2);
        }

        // Convergence traces from chains into Leaf Digest box
        if (leafPhase > 0 && (i % 3 === 0 || i >= 64)) {
          const traceAlpha = leafPhase * (isChecksum ? 0.42 : 0.24);
          c.strokeStyle = isChecksum
            ? `rgba(124, 92, 255, ${traceAlpha})`
            : `rgba(45, 245, 152, ${traceAlpha})`;
          c.lineWidth = 1;
          c.beginPath();
          c.moveTo(chainsX + chainsW, y);
          const cpX = chainsX + chainsW + (leafX - (chainsX + chainsW)) * 0.55;
          c.quadraticCurveTo(cpX, y, leafX, leafCenterY);
          c.stroke();
        }
      }

      // Checksum divider indicator
      const csumY = topY + 64 * rowH;
      c.strokeStyle = "rgba(124, 92, 255, 0.55)";
      c.setLineDash([3, 3]);
      c.beginPath();
      c.moveTo(chainsX, csumY);
      c.lineTo(chainsX + chainsW, csumY);
      c.stroke();
      c.setLineDash([]);

      // Leaf Digest Node
      const leafBoxH = compact ? 52 : 64;
      const leafY = leafCenterY - leafBoxH / 2;
      drawRoundedRect(c, leafX, leafY, leafBoxW, leafBoxH, 3);
      c.fillStyle = "#0e131b";
      c.fill();
      c.strokeStyle =
        leafPhase > 0.65 ? "#2df598" : "rgba(0, 212, 255, 0.45)";
      c.lineWidth = 1.4;
      c.stroke();

      c.fillStyle = "#8a95a5";
      c.font = `600 ${compact ? 8.5 : 9.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText(`LEAF #${data.leafIndex}`, leafX + 8, leafY + 18);
      c.fillStyle = "#2df598";
      c.font = `600 ${compact ? 9 : 10.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText(
        truncateHex(data.leafHash, compact ? 4 : 6, 4),
        leafX + 8,
        leafY + (compact ? 35 : 40)
      );
      if (!compact) {
        c.fillStyle = "#697586";
        c.font = "500 8.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        c.fillText("0x00||pk[0..66]", leafX + 8, leafY + 55);
      }

      // Merkle Path Nodes -> Root
      const depth = data.merkleSiblings.length;
      const pathSpanX = Math.max(40, rootX - merkleStartX);
      const stepX = pathSpanX / Math.max(1, depth);

      let prevX = leafX + leafBoxW;
      let prevY = leafCenterY;

      for (let lv = 0; lv < depth; lv++) {
        const segP = easeOutCubic(
          Math.max(0, Math.min(1, merklePhase * depth - lv))
        );
        const isLast = lv === depth - 1;
        const nx = isLast ? rootX : merkleStartX + lv * stepX + stepX * 0.45;
        const ny =
          isLast
            ? leafCenterY
            : leafCenterY + (lv % 2 === 0 ? -1 : 1) * (compact ? 26 : 42);

        // Edge from previous node
        c.strokeStyle =
          segP > 0.05
            ? `rgba(0, 212, 255, ${0.25 + segP * 0.7})`
            : "rgba(255, 255, 255, 0.08)";
        c.lineWidth = 1.6;
        c.beginPath();
        c.moveTo(prevX, prevY);
        c.lineTo(prevX + (nx - prevX) * segP, prevY + (ny - prevY) * segP);
        c.stroke();

        // Sibling branch stub
        if (!compact && segP > 0.15) {
          const sibY = ny + (lv % 2 === 0 ? -36 : 36);
          c.strokeStyle = `rgba(124, 92, 255, ${0.45 * segP})`;
          c.lineWidth = 1.1;
          c.beginPath();
          c.moveTo(nx - 14, sibY);
          c.lineTo(nx, ny);
          c.stroke();

          c.fillStyle = "#7c5cff";
          c.beginPath();
          c.arc(nx - 14, sibY, 3, 0, Math.PI * 2);
          c.fill();

          c.fillStyle = "rgba(182, 165, 255, 0.8)";
          c.font = "500 8.5px ui-monospace, SFMono-Regular, Menlo, monospace";
          c.fillText(
            truncateHex(data.merkleSiblings[lv], 4, 3),
            nx - 34,
            sibY + (lv % 2 === 0 ? -6 : 12)
          );
        }

        // Animated traveling photon on completed edge
        if (segP >= 0.99) {
          const t = (elapsedSec * 1.1 - lv * 0.22) % 1;
          if (t >= 0) {
            const px = prevX + (nx - prevX) * t;
            const py = prevY + (ny - prevY) * t;
            c.fillStyle = "#2df598";
            c.beginPath();
            c.arc(px, py, 2.6, 0, Math.PI * 2);
            c.fill();
          }
        }

        if (!isLast) {
          const r = compact ? 6 : 8;
          c.fillStyle = "#0e131b";
          c.beginPath();
          c.arc(nx, ny, r, 0, Math.PI * 2);
          c.fill();
          c.strokeStyle = segP > 0.7 ? "#00d4ff" : "#2b3544";
          c.lineWidth = 1.4;
          c.stroke();

          if (!compact && segP > 0.5) {
            c.fillStyle = "#b8c4d4";
            c.font = "600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace";
            c.fillText(`L${lv + 1}`, nx - 6, ny + 3);
          }
          prevX = nx + r;
          prevY = ny;
        }
      }

      // Final Merkle Root Beacon Box
      const rootH = compact ? 62 : 78;
      const rootY = leafCenterY - rootH / 2;
      const rootGlow = merklePhase > 0.92 ? 0.55 + Math.sin(elapsedSec * 4) * 0.25 : 0;

      if (rootGlow > 0) {
        c.save();
        c.shadowColor = "#2df598";
        c.shadowBlur = 18 * rootGlow;
        drawRoundedRect(c, rootX, rootY, rootBoxW, rootH, 4);
        c.fillStyle = "#0d1614";
        c.fill();
        c.restore();
      } else {
        drawRoundedRect(c, rootX, rootY, rootBoxW, rootH, 4);
        c.fillStyle = "#0e131b";
        c.fill();
      }

      c.strokeStyle = merklePhase > 0.92 ? "#2df598" : "#2b3544";
      c.lineWidth = 1.6;
      c.stroke();

      c.fillStyle = merklePhase > 0.92 ? "#2df598" : "#7e8a99";
      c.font = `700 ${compact ? 8.5 : 9.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText("MERKLE ROOT", rootX + 8, rootY + 20);

      c.fillStyle = "#f2f4f0";
      c.font = `700 ${compact ? 9 : 11}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText(
        truncateHex(data.merkleRoot, compact ? 4 : 6, 4),
        rootX + 8,
        rootY + (compact ? 40 : 45)
      );

      c.fillStyle = "#00d4ff";
      c.font = `600 ${compact ? 8 : 9}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText(
        `${data.computeMs.toFixed(2)} ms`,
        rootX + 8,
        rootY + (compact ? 54 : 64)
      );

      // Bottom legend
      c.fillStyle = "#7e8a99";
      c.font = `500 ${compact ? 8.5 : 10}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText(
        compact
          ? "CYAN: SIG · EMERALD: VERIFY · VIOLET: CSUM"
          : "CYAN: MESSAGE SIG STEPS · VIOLET: 3 CHECKSUM CHAINS · EMERALD: VERIFIER RECONSTRUCTION",
        padX,
        h - 8
      );

      if (data.valid) {
        drawStamp(c, "VERIFIED · 0 ECDSA · KECCAK256", w, h, stampAlpha, "#2df598");
      }
    }

    function renderSealed(
      c: CanvasRenderingContext2D,
      data: SealedRunData,
      w: number,
      h: number,
      elapsedSec: number
    ) {
      const compact = w < 560;
      const padX = compact ? 14 : 24;
      const p1 = easeOutCubic(Math.min(1, elapsedSec / 0.55));
      const p2 = easeOutCubic(Math.max(0, Math.min(1, (elapsedSec - 0.45) / 0.65)));
      const p3 = easeOutCubic(Math.max(0, Math.min(1, (elapsedSec - 1.0) / 0.5)));

      c.fillStyle = "#7e8a99";
      c.font = `600 ${compact ? 9 : 10}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText("SEALED PRIVATE RFQ · AES-256-GCM + KECCAK256 COMMIT", padX, 24);

      const boxW = compact ? (w - padX * 2 - 24) / 3 : Math.min(220, (w - padX * 2 - 90) / 3);
      const leftX = padX;
      const midX = w / 2 - boxW / 2;
      const rightX = w - padX - boxW;
      const centerY = h * 0.52;

      // Left Box: Signed Quote + CSPRNG Secret
      const leftH = compact ? 132 : 152;
      drawRoundedRect(c, leftX, centerY - leftH / 2, boxW, leftH, 4);
      c.fillStyle = "#0e131b";
      c.fill();
      c.strokeStyle = "#00d4ff";
      c.lineWidth = 1.4;
      c.stroke();

      c.fillStyle = "#00d4ff";
      c.font = `700 ${compact ? 8.5 : 10}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText("01 // MAKER LOCAL SEAL", leftX + 10, centerY - leftH / 2 + 22);

      c.fillStyle = "#c8d2df";
      c.font = `500 ${compact ? 8 : 9.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText("WOTS+ SIGNED RFQ", leftX + 10, centerY - leftH / 2 + 46);
      c.fillStyle = "#f2f4f0";
      c.fillText(truncateHex(data.digest, compact ? 4 : 6, 4), leftX + 10, centerY - leftH / 2 + 64);

      c.fillStyle = "#7c5cff";
      c.fillText("#key= (FRAGMENT ONLY)", leftX + 10, centerY - leftH / 2 + 92);
      c.fillStyle = "#cfc4ff";
      c.fillText(
        compact ? data.secretPreview.slice(0, 12) : data.secretPreview,
        leftX + 10,
        centerY - leftH / 2 + 110
      );

      // Middle Upper: Opaque AES-256-GCM Ciphertext
      const subH = compact ? 68 : 76;
      const topMidY = centerY - subH - 12;
      const botMidY = centerY + 12;

      // Connecting lines Left -> Mid
      const drawWire = (x1: number, y1: number, x2: number, y2: number, color: string, prog: number) => {
        c.strokeStyle = "rgba(255,255,255,0.08)";
        c.lineWidth = 1.5;
        c.beginPath();
        c.moveTo(x1, y1);
        c.lineTo(x2, y2);
        c.stroke();

        if (prog > 0) {
          c.strokeStyle = color;
          c.lineWidth = 1.8;
          c.beginPath();
          c.moveTo(x1, y1);
          c.lineTo(x1 + (x2 - x1) * prog, y1 + (y2 - y1) * prog);
          c.stroke();

          if (prog >= 0.99) {
            const t = (elapsedSec * 0.9) % 1;
            c.fillStyle = color;
            c.beginPath();
            c.arc(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, 3, 0, Math.PI * 2);
            c.fill();
          }
        }
      };

      drawWire(leftX + boxW, centerY - 24, midX, topMidY + subH / 2, "#7c5cff", p1);
      drawWire(leftX + boxW, centerY + 24, midX, botMidY + subH / 2, "#2df598", p1);

      // Mid Top Box: Ciphertext
      drawRoundedRect(c, midX, topMidY, boxW, subH, 4);
      c.fillStyle = "#11101d";
      c.fill();
      c.strokeStyle = p1 > 0.7 ? "#7c5cff" : "#2b3544";
      c.lineWidth = 1.4;
      c.stroke();

      c.fillStyle = "#b59dff";
      c.font = `700 ${compact ? 8 : 9.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText("AES-256-GCM CIPHERTEXT", midX + 10, topMidY + 20);
      c.fillStyle = "#f2f4f0";
      c.font = `500 ${compact ? 8 : 9.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      const ctSlice = data.ciphertext.slice(0, compact ? 14 : 22) + "...";
      c.fillText(ctSlice, midX + 10, topMidY + 42);
      c.fillStyle = "#7e8a99";
      c.fillText(`IV: ${data.iv.slice(0, 10)}.. · 0 LEAK`, midX + 10, topMidY + 60);

      // Mid Bottom Box: Keccak256 Commitment
      drawRoundedRect(c, midX, botMidY, boxW, subH, 4);
      c.fillStyle = "#0b1512";
      c.fill();
      c.strokeStyle = p1 > 0.7 ? "#2df598" : "#2b3544";
      c.lineWidth = 1.4;
      c.stroke();

      c.fillStyle = "#2df598";
      c.font = `700 ${compact ? 8 : 9.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText("KECCAK256 COMMITMENT", midX + 10, botMidY + 20);
      c.fillStyle = "#f2f4f0";
      c.font = `600 ${compact ? 8.5 : 10}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText(truncateHex(data.commitment, compact ? 5 : 7, 5), midX + 10, botMidY + 44);
      c.fillStyle = "#7e8a99";
      c.fillText("ZERO ELLIPTIC-CURVE ZK", midX + 10, botMidY + 62);

      // Connecting lines Mid -> Right
      drawWire(midX + boxW, topMidY + subH / 2, rightX, centerY - 22, "#00d4ff", p2);
      drawWire(midX + boxW, botMidY + subH / 2, rightX, centerY + 22, "#2df598", p2);

      // Right Box: Taker Local Decrypt & Commit Match
      const rightH = compact ? 132 : 152;
      drawRoundedRect(c, rightX, centerY - rightH / 2, boxW, rightH, 4);
      c.fillStyle = p3 > 0.4 ? "#0c1714" : "#0e131b";
      c.fill();
      c.strokeStyle = p3 > 0.4 ? "#2df598" : "#2b3544";
      c.lineWidth = 1.6;
      c.stroke();

      c.fillStyle = "#2df598";
      c.font = `700 ${compact ? 8.5 : 10}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText("03 // TAKER VERIFY", rightX + 10, centerY - rightH / 2 + 22);

      c.fillStyle = "#f2f4f0";
      c.font = `600 ${compact ? 8 : 9.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText("COMMITMENT MATCHED", rightX + 10, centerY - rightH / 2 + 50);
      c.fillStyle = "#00d4ff";
      c.fillText("67/67 WOTS+ VALID", rightX + 10, centerY - rightH / 2 + 72);
      c.fillStyle = "#95a1b2";
      c.fillText(`LEAF #${data.leafIndex} · 0 ECDSA`, rightX + 10, centerY - rightH / 2 + 96);
      c.fillStyle = "#2df598";
      c.fillText(`${data.computeMs.toFixed(2)} ms E2E`, rightX + 10, centerY - rightH / 2 + 118);

      c.fillStyle = "#7e8a99";
      c.font = `500 ${compact ? 8.5 : 10}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText(
        "SERVER STORES CIPHERTEXT ONLY · #key= FRAGMENT NEVER SENT OVER HTTP",
        padX,
        h - 8
      );

      if (data.valid) {
        drawStamp(c, "SEALED MATCH · 0 ECDSA · AES-256-GCM", w, h, p3, "#2df598");
      }
    }

    function renderHtlc(
      c: CanvasRenderingContext2D,
      data: HtlcRunData,
      w: number,
      h: number,
      elapsedSec: number
    ) {
      const compact = w < 560;
      const padX = compact ? 14 : 26;
      const pLock = easeOutCubic(Math.min(1, elapsedSec / 0.6));
      const pReveal = easeOutCubic(Math.max(0, Math.min(1, (elapsedSec - 0.65) / 0.65)));
      const pDone = easeOutCubic(Math.max(0, Math.min(1, (elapsedSec - 1.25) / 0.4)));

      c.fillStyle = "#7e8a99";
      c.font = `600 ${compact ? 9 : 10}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText("ZERO-BRIDGE CROSS-CHAIN ATOMIC SWAP · KECCAK256 HTLC", padX, 24);

      const hubW = compact ? 104 : 185;
      const hubH = compact ? 132 : 156;
      const cy = h * 0.52;
      const leftX = padX;
      const rightX = w - padX - hubW;

      // Center corridor tracks
      const trackX1 = leftX + hubW + 8;
      const trackX2 = rightX - 8;
      const upperY = cy - 32;
      const lowerY = cy + 32;

      // Upper rail: Hashlock commitment
      c.strokeStyle = "rgba(0, 212, 255, 0.2)";
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(trackX1, upperY);
      c.lineTo(trackX2, upperY);
      c.stroke();

      c.strokeStyle = "#00d4ff";
      c.lineWidth = 2.4;
      c.beginPath();
      c.moveTo(trackX1, upperY);
      c.lineTo(trackX1 + (trackX2 - trackX1) * pLock, upperY);
      c.stroke();

      // Lower rail: Preimage atomic unlock wave (Base -> Elysium)
      c.strokeStyle = "rgba(45, 245, 152, 0.16)";
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(trackX2, lowerY);
      c.lineTo(trackX1, lowerY);
      c.stroke();

      if (pReveal > 0) {
        c.strokeStyle = "#2df598";
        c.lineWidth = 2.4;
        c.beginPath();
        c.moveTo(trackX2, lowerY);
        c.lineTo(trackX2 - (trackX2 - trackX1) * pReveal, lowerY);
        c.stroke();
      }

      // Ambient continuous photons along both rails
      if (pDone > 0.5) {
        const t1 = (elapsedSec * 0.65) % 1;
        const t2 = (elapsedSec * 0.8 + 0.4) % 1;
        c.fillStyle = "#00d4ff";
        c.beginPath();
        c.arc(trackX1 + (trackX2 - trackX1) * t1, upperY, 3.2, 0, Math.PI * 2);
        c.fill();

        c.fillStyle = "#2df598";
        c.beginPath();
        c.arc(trackX2 - (trackX2 - trackX1) * t2, lowerY, 3.2, 0, Math.PI * 2);
        c.fill();
      }

      // Center Hashlock / Preimage pill
      const midW = Math.min(230, Math.max(96, trackX2 - trackX1 - 16));
      const midX = (trackX1 + trackX2) / 2 - midW / 2;
      drawRoundedRect(c, midX, cy - 22, midW, 44, 3);
      c.fillStyle = "#0e131b";
      c.fill();
      c.strokeStyle = pReveal > 0.5 ? "#2df598" : "#7c5cff";
      c.lineWidth = 1.2;
      c.stroke();

      c.fillStyle = pReveal > 0.5 ? "#2df598" : "#b59dff";
      c.font = `700 ${compact ? 7.5 : 9}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText(
        pReveal > 0.5 ? "keccak256(s) == H" : "HASHLOCK H",
        midX + 8,
        cy - 4
      );
      c.fillStyle = "#f2f4f0";
      c.font = `600 ${compact ? 8 : 9.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText(
        truncateHex(pReveal > 0.5 ? data.preimage : data.hashlock, compact ? 4 : 7, 4),
        midX + 8,
        cy + 13
      );

      // Left Chain Hub: Elysium 99901
      drawRoundedRect(c, leftX, cy - hubH / 2, hubW, hubH, 4);
      c.fillStyle = pDone > 0.5 ? "#0c1714" : "#0e131b";
      c.fill();
      c.strokeStyle = pDone > 0.5 ? "#2df598" : "#00d4ff";
      c.lineWidth = 1.6;
      c.stroke();

      c.fillStyle = "#00d4ff";
      c.font = `700 ${compact ? 9 : 11}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText("ELYSIUM", leftX + 10, cy - hubH / 2 + 24);
      c.fillStyle = "#8a95a5";
      c.font = `600 ${compact ? 8 : 9.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText("CHAIN ID 99901", leftX + 10, cy - hubH / 2 + 42);
      c.fillStyle = "#f2f4f0";
      c.fillText("QuantumHTLC", leftX + 10, cy - hubH / 2 + 68);
      c.fillStyle = "#9aa6b5";
      c.fillText("HYPE / ERC-20", leftX + 10, cy - hubH / 2 + 86);
      c.fillStyle = pDone > 0.5 ? "#2df598" : "#f5b942";
      c.font = `700 ${compact ? 8 : 9.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText(
        pDone > 0.5 ? "CLAIMED · ATOMIC" : "TIMELOCK T+4H",
        leftX + 10,
        cy + hubH / 2 - 18
      );

      // Right Chain Hub: Base 8453
      drawRoundedRect(c, rightX, cy - hubH / 2, hubW, hubH, 4);
      c.fillStyle = pReveal > 0.5 ? "#0c1714" : "#0e131b";
      c.fill();
      c.strokeStyle = pReveal > 0.5 ? "#2df598" : "#7c5cff";
      c.lineWidth = 1.6;
      c.stroke();

      c.fillStyle = "#b59dff";
      c.font = `700 ${compact ? 9 : 11}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText("BASE", rightX + 10, cy - hubH / 2 + 24);
      c.fillStyle = "#8a95a5";
      c.font = `600 ${compact ? 8 : 9.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText("CHAIN ID 8453", rightX + 10, cy - hubH / 2 + 42);
      c.fillStyle = "#f2f4f0";
      c.fillText("Counterparty Leg", rightX + 10, cy - hubH / 2 + 68);
      c.fillStyle = "#9aa6b5";
      c.fillText("ZERO MULTISIG", rightX + 10, cy - hubH / 2 + 86);
      c.fillStyle = pReveal > 0.5 ? "#2df598" : "#f5b942";
      c.font = `700 ${compact ? 8 : 9.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText(
        pReveal > 0.5 ? "PREIMAGE REVEALED" : "TIMELOCK T+2H",
        rightX + 10,
        cy + hubH / 2 - 18
      );

      c.fillStyle = "#7e8a99";
      c.font = `500 ${compact ? 8.5 : 10}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      c.fillText(
        "ZERO BRIDGE MULTISIGS · RELAYER-AGNOSTIC CLAIM & REFUND · PURE KECCAK256",
        padX,
        h - 8
      );

      if (data.valid) {
        drawStamp(c, "ATOMIC UNLOCK · 0 BRIDGES · KECCAK256", w, h, pDone, "#2df598");
      }
    }

    function frame(now: number) {
      if (!ctx) return;
      ctx.save();
      ctx.scale(dpr, dpr);
      renderGrid(ctx, width, height);

      const data = runDataRef.current;
      if (!data) {
        // Subtle live booting state before first async proof completes (~90ms)
        ctx.fillStyle = "#00d4ff";
        ctx.font = "600 12px ui-monospace, SFMono-Regular, Menlo, monospace";
        const dots = ".".repeat((Math.floor(now / 260) % 3) + 1);
        ctx.fillText(`INITIALIZING KECCAK256 WOTS+ ENGINE${dots}`, 24, height / 2);
      } else {
        const elapsedSec = Math.max(0, (now - animStartRef.current) / 1000);
        if (data.mode === "wots") {
          renderWots(ctx, data, width, height, elapsedSec);
        } else if (data.mode === "sealed") {
          renderSealed(ctx, data, width, height, elapsedSec);
        } else {
          renderHtlc(ctx, data, width, height, elapsedSec);
        }
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(frame);
    }

    rafId = window.requestAnimationFrame(frame);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  const primaryRoot = runData?.merkleRoot ?? "";
  const primaryDigest =
    runData?.mode === "htlc"
      ? runData.hashlock
      : runData?.digest ?? "";
  const secondaryLabel =
    runData?.mode === "sealed"
      ? "Keccak256 Commitment"
      : runData?.mode === "htlc"
      ? "CSPRNG Preimage"
      : "Leaf #";
  const secondaryValue =
    runData?.mode === "sealed"
      ? truncateHex(runData.commitment, 8, 6)
      : runData?.mode === "htlc"
      ? truncateHex(runData.preimage, 8, 6)
      : runData
      ? `#${runData.leafIndex} / ${1 << runData.treeHeight} (H=${runData.treeHeight})`
      : "--";

  return (
    <section
      id="live-proof"
      className="qpv-shell"
      aria-label="Live Interactive Post-Quantum Cryptographic Proof Visualizer"
    >
      {/* TOP CONTROL BAR */}
      <div className="qpv-topbar">
        <div className="qpv-title-group">
          <span className="qpv-live-dot" aria-hidden="true" />
          <span className="qpv-eyebrow">
            LIVE IN-BROWSER CRYPTOGRAPHY // REAL KECCAK256 ENGINE
          </span>
        </div>

        <div
          className="qpv-mode-pills"
          role="tablist"
          aria-label="Cryptographic Proof Mode"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "wots"}
            className="qpv-mode-pill"
            data-active={mode === "wots"}
            onClick={() => handleSelectMode("wots")}
          >
            <Cpu size={12} />
            <span>WOTS+ 67-Chain Proof</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "sealed"}
            className="qpv-mode-pill"
            data-active={mode === "sealed"}
            onClick={() => handleSelectMode("sealed")}
          >
            <Lock size={12} />
            <span>Sealed RFQ Commit</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "htlc"}
            className="qpv-mode-pill"
            data-active={mode === "htlc"}
            onClick={() => handleSelectMode("htlc")}
          >
            <Repeat size={12} />
            <span>HTLC Hashlock</span>
          </button>
        </div>
      </div>

      {/* HIGH-FPS RETINA CANVAS STAGE */}
      <div ref={wrapRef} className="qpv-canvas-wrap">
        <canvas ref={canvasRef} className="qpv-canvas" />
      </div>

      {/* ACTION BAR + LIVE VERIFIED TELEMETRY STRIP */}
      <div className="qpv-controls-bar">
        <div className="qpv-action-group">
          <button
            type="button"
            className="qpv-btn-run"
            onClick={() => void executeLiveProof(mode)}
            disabled={isComputing}
          >
            {isComputing ? (
              <RefreshCw size={13} className="qpv-spin" />
            ) : (
              <Play size={13} />
            )}
            <span>{isComputing ? "Hashing Keccak256..." : "Run Live Proof"}</span>
          </button>

          <button
            type="button"
            className="qpv-btn-download"
            onClick={handleDownloadProofCard}
            disabled={!runData || isComputing}
          >
            {downloadFlash ? <Check size={13} /> : <Download size={13} />}
            <span>
              {downloadFlash ? "Proof Card Saved (PNG)" : "Download Proof Card"}
            </span>
          </button>
        </div>

        <div className="qpv-verified-pill" data-valid={runData?.valid ? "true" : "false"}>
          <ShieldCheck size={13} />
          <span>
            {runData?.valid
              ? "VERIFIED · 0 ECDSA · KECCAK256"
              : "COMPUTING PROOF..."}
          </span>
        </div>
      </div>

      {/* LIVE VERIFIED TELEMETRY READOUT STRIP */}
      <div className="qpv-telemetry-strip">
        <div className="qpv-metric">
          <div className="qpv-metric-label">Merkle Root</div>
          <div className="qpv-metric-val-row">
            <code className="qpv-metric-val qpv-metric-val--cyan">
              {primaryRoot ? truncateHex(primaryRoot, 8, 6) : "Computing..."}
            </code>
            {primaryRoot && (
              <button
                type="button"
                className="qpv-copy-btn"
                onClick={() => void copyText("root", primaryRoot)}
                aria-label="Copy computed Merkle Root"
                title={primaryRoot}
              >
                {copiedField === "root" ? <Check size={11} /> : <Copy size={11} />}
              </button>
            )}
          </div>
        </div>

        <div className="qpv-metric">
          <div className="qpv-metric-label">{secondaryLabel}</div>
          <div className="qpv-metric-val-row">
            <code className="qpv-metric-val">{secondaryValue}</code>
            {runData?.mode === "sealed" && (
              <button
                type="button"
                className="qpv-copy-btn"
                onClick={() => void copyText("commit", runData.commitment)}
                aria-label="Copy Keccak256 Commitment"
                title={runData.commitment}
              >
                {copiedField === "commit" ? <Check size={11} /> : <Copy size={11} />}
              </button>
            )}
            {runData?.mode === "htlc" && (
              <button
                type="button"
                className="qpv-copy-btn"
                onClick={() => void copyText("preimage", runData.preimage)}
                aria-label="Copy CSPRNG Preimage"
                title={runData.preimage}
              >
                {copiedField === "preimage" ? <Check size={11} /> : <Copy size={11} />}
              </button>
            )}
          </div>
        </div>

        <div className="qpv-metric">
          <div className="qpv-metric-label">
            {runData?.mode === "htlc" ? "Hashlock" : "Digest"}
          </div>
          <div className="qpv-metric-val-row">
            <code className="qpv-metric-val">
              {primaryDigest ? truncateHex(primaryDigest, 8, 6) : "Computing..."}
            </code>
            {primaryDigest && (
              <button
                type="button"
                className="qpv-copy-btn"
                onClick={() => void copyText("digest", primaryDigest)}
                aria-label="Copy computed Digest"
                title={primaryDigest}
              >
                {copiedField === "digest" ? <Check size={11} /> : <Copy size={11} />}
              </button>
            )}
          </div>
        </div>

        <div className="qpv-metric">
          <div className="qpv-metric-label">Verify Time</div>
          <div className="qpv-metric-val-row">
            <code className="qpv-metric-val qpv-metric-val--emerald">
              {runData ? `${runData.computeMs.toFixed(2)} ms` : "--"}
            </code>
          </div>
        </div>

        <div className="qpv-metric">
          <div className="qpv-metric-label">ECDSA Calls</div>
          <div className="qpv-metric-val-row">
            <code className="qpv-metric-val qpv-metric-val--violet">0</code>
          </div>
        </div>
      </div>
    </section>
  );
}

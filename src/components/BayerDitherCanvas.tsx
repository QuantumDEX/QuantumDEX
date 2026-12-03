"use client";

import React, { useEffect, useRef } from "react";

const BAYER_4X4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

const SCENE_LABELS = [
  "BLOCH QUBIT",
  "MERKLE TREE",
  "WOTS+ LOCK",
  "VAULT CUBE",
] as const;

interface BayerDitherCanvasProps {
  scene: number;
  onSelectScene?: (idx: number) => void;
}

export function BayerDitherCanvas({
  scene,
  onSelectScene,
}: BayerDitherCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sceneRef = useRef(scene);
  sceneRef.current = scene;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const W = 128;
    const H = 128;
    canvas.width = W;
    canvas.height = H;

    const imgData = ctx.createImageData(W, H);
    const buf = imgData.data;
    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    let rafId = 0;
    let startTime = performance.now();

    function drawFrame(now: number) {
      if (!ctx) return;
      const t = reducedMotion ? 0.65 : (now - startTime) * 0.001;
      const mode = sceneRef.current % 4;

      const cosY = Math.cos(t * 0.65);
      const sinY = Math.sin(t * 0.65);
      const cosX = Math.cos(t * 0.35 + 0.35);
      const sinX = Math.sin(t * 0.35 + 0.35);

      for (let py = 0; py < H; py++) {
        const ny = (py / H) * 2 - 1;
        for (let px = 0; px < W; px++) {
          const nx = (px / W) * 2 - 1;
          let lum = 0.04;

          if (mode === 0) {
            // 01: Bloch Qubit sphere + orbital ring + state vector
            const r2 = nx * nx + ny * ny;
            const sphereR = 0.58;
            if (r2 < sphereR * sphereR) {
              const nz = Math.sqrt(sphereR * sphereR - r2) / sphereR;
              const sx = nx / sphereR;
              const sy = ny / sphereR;
              // Rotate light direction
              const lx = 0.55 * cosY - 0.5 * sinY;
              const ly = -0.45;
              const lz = 0.55 * sinY + 0.68 * cosY;
              const diff = Math.max(0, sx * lx + sy * ly + nz * lz);
              // Meridian wireframe hint
              const rx = sx * cosY + nz * sinY;
              const meridian = Math.abs(Math.sin(Math.atan2(rx, sy) * 4)) < 0.09 ? 0.16 : 0;
              lum = 0.16 + diff * 0.78 + meridian;
            }
            // Tilted equatorial orbit ring
            const ox = nx * Math.cos(0.32) - ny * Math.sin(0.32);
            const oy = nx * Math.sin(0.32) + ny * Math.cos(0.32);
            const ellipse = Math.abs(Math.sqrt(ox * ox + (oy * 3.1) * (oy * 3.1)) - 0.84);
            if (ellipse < 0.035) {
              lum = Math.max(lum, 0.92);
            }
            // Orbiting qubit dot
            const dotX = Math.cos(t * 1.4) * 0.84;
            const dotY = Math.sin(t * 1.4) * 0.27;
            const rdx = dotX * Math.cos(-0.32) - dotY * Math.sin(-0.32);
            const rdy = dotX * Math.sin(-0.32) + dotY * Math.cos(-0.32);
            if ((nx - rdx) ** 2 + (ny - rdy) ** 2 < 0.008) {
              lum = 1.0;
            }
          } else if (mode === 1) {
            // 02: 64-Leaf Merkle Pyramid Lattice
            const levels = 5;
            for (let lv = 0; lv < levels; lv++) {
              const yPos = -0.72 + lv * 0.36;
              const count = 1 << lv;
              const span = 1.56;
              for (let i = 0; i < count; i++) {
                const xPos = count === 1 ? 0 : -span / 2 + (span * i) / (count - 1);
                const d2 = (nx - xPos) ** 2 + (ny - yPos) ** 2;
                const nodeR = lv === 0 ? 0.085 : 0.042;
                if (d2 < nodeR * nodeR) {
                  const pulse = 0.65 + 0.35 * Math.sin(t * 2.5 - lv * 0.8 + i * 0.4);
                  lum = Math.max(lum, pulse);
                }
                if (lv > 0) {
                  const pCount = 1 << (lv - 1);
                  const pi = i >> 1;
                  const pxParent =
                    pCount === 1 ? 0 : -span / 2 + (span * pi) / (pCount - 1);
                  const pyParent = yPos - 0.36;
                  // Distance from point to segment
                  const vx = xPos - pxParent;
                  const vy = yPos - pyParent;
                  const wx = nx - pxParent;
                  const wy = ny - pyParent;
                  const segLen2 = vx * vx + vy * vy;
                  const proj = Math.max(0, Math.min(1, (wx * vx + wy * vy) / segLen2));
                  const dx = nx - (pxParent + proj * vx);
                  const dy = ny - (pyParent + proj * vy);
                  if (dx * dx + dy * dy < 0.00055) {
                    lum = Math.max(lum, 0.46 + 0.25 * Math.sin(t * 2 - proj * 5));
                  }
                }
              }
            }
          } else if (mode === 2) {
            // 03: Winternitz 67-Chain Torus / Hash Lock
            const R = 0.56;
            const r = 0.23;
            const d = Math.hypot(nx, ny);
            const ringDist = Math.abs(d - R);
            if (ringDist < r) {
              const localZ = Math.sqrt(Math.max(0, r * r - ringDist * ringDist)) / r;
              const ang = Math.atan2(ny, nx) + t * 0.7;
              const chains = Math.sin(ang * 17) * 0.5 + 0.5;
              const shade = 0.28 + localZ * 0.65;
              lum = Math.min(1, shade * (0.62 + 0.48 * chains));
            }
            // Inner lock core
            if (d < 0.2) {
              const core = 0.65 + 0.35 * Math.cos(d * 18 - t * 3);
              lum = Math.max(lum, core * 0.85);
            }
          } else {
            // 04: Nested Quantum Vault Cube (ray-shaded rotated box)
            const x1 = nx * cosY + 0.2 * sinY;
            const y1 = ny * cosX - x1 * sinX * 0.35;
            const outer = Math.max(Math.abs(x1), Math.abs(y1));
            const inner = Math.max(
              Math.abs(nx * cosX - ny * sinX),
              Math.abs(nx * sinX + ny * cosX)
            );
            if (outer < 0.68) {
              const bevel = 1 - Math.abs(outer - 0.56) * 2.1;
              lum = Math.max(0.18, 0.32 + bevel * 0.5 + (nx * 0.25 - ny * 0.25));
            }
            if (Math.abs(outer - 0.68) < 0.03) {
              lum = 0.95;
            }
            if (inner < 0.34) {
              lum = Math.max(lum, 0.25 + (0.34 - inner) * 2.0);
            }
            if (Math.abs(inner - 0.34) < 0.028) {
              lum = 1.0;
            }
          }

          // Subtle scanline frame border
          const threshold = (BAYER_4X4[py & 3][px & 3] + 0.5) / 16;
          const lit = lum > threshold;
          const idx = (py * W + px) * 4;
          if (lit) {
            buf[idx] = 242;
            buf[idx + 1] = 244;
            buf[idx + 2] = 240;
            buf[idx + 3] = 255;
          } else {
            buf[idx] = 11;
            buf[idx + 1] = 13;
            buf[idx + 2] = 16;
            buf[idx + 3] = 255;
          }
        }
      }

      ctx.putImageData(imgData, 0, 0);

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    }

    rafId = window.requestAnimationFrame(drawFrame);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, []);

  const currentIdx = scene % 4;

  return (
    <div className="desk-card desk-card--dither">
      <div className="dither-header">
        <span>1-BIT BAYER // 0{currentIdx + 1}</span>
        <span>{SCENE_LABELS[currentIdx]}</span>
      </div>
      <div className="dither-frame">
        <canvas
          ref={canvasRef}
          className="dither-canvas"
          aria-label={`Bayer-dithered monochrome visualization: ${SCENE_LABELS[currentIdx]}`}
        />
      </div>
      <div className="dither-footer">
        <span
          style={{
            fontFamily: "var(--font-mono), monospace",
            fontSize: "9.5px",
            color: "var(--desk-muted)",
          }}
        >
          WOTS+ // KECCAK256
        </span>
        <div className="dither-pills">
          {[0, 1, 2, 3].map((idx) => (
            <button
              key={idx}
              type="button"
              className="dither-pill"
              data-active={currentIdx === idx}
              onClick={() => onSelectScene?.(idx)}
            >
              0{idx + 1}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

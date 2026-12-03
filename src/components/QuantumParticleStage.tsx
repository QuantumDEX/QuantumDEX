"use client";

import React, { useEffect, useRef } from "react";

const PARTICLE_COUNT = 1600;

interface QuantumParticleStageProps {
  /** Continuous progress in [0, 3] across the 4 forms */
  morphProgress: number;
  activeChapter: number;
}

const FORM_NAMES = [
  "BLOCH SPHERE // ORBITAL RING",
  "64-LEAF MERKLE PYRAMID LATTICE",
  "67-CHAIN WINTERNITZ TORUS",
  "NESTED QUANTUM VAULT HYPERCUBE",
] as const;

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function buildForms(): Float32Array[] {
  const bloch = new Float32Array(PARTICLE_COUNT * 3);
  const merkle = new Float32Array(PARTICLE_COUNT * 3);
  const torus = new Float32Array(PARTICLE_COUNT * 3);
  const hypercube = new Float32Array(PARTICLE_COUNT * 3);

  // -------------------------------------------------------------------------
  // 1. Bloch Sphere + Tilted Orbital Ring + State Vector Axis
  // -------------------------------------------------------------------------
  const sphereCount = 1150;
  const ringCount = 350;
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  for (let i = 0; i < PARTICLE_COUNT; i++) {
    let x = 0;
    let y = 0;
    let z = 0;

    if (i < sphereCount) {
      const yy = 1 - (i / (sphereCount - 1)) * 2;
      const r = Math.sqrt(Math.max(0, 1 - yy * yy));
      const theta = goldenAngle * i;
      const rad = 1.08;
      x = Math.cos(theta) * r * rad;
      y = yy * rad;
      z = Math.sin(theta) * r * rad;
    } else if (i < sphereCount + ringCount) {
      const idx = i - sphereCount;
      const ang = (idx / ringCount) * Math.PI * 2;
      const ringR = 1.62 + (idx % 3) * 0.045;
      const rx = Math.cos(ang) * ringR;
      const rz = Math.sin(ang) * ringR;
      const ry = ((idx % 5) - 2) * 0.015;
      // Tilt 26 degrees
      const tilt = 0.45;
      x = rx;
      y = ry * Math.cos(tilt) - rz * Math.sin(tilt);
      z = ry * Math.sin(tilt) + rz * Math.cos(tilt);
    } else {
      const idx = i - sphereCount - ringCount;
      const axisTotal = PARTICLE_COUNT - sphereCount - ringCount;
      const frac = idx / Math.max(1, axisTotal - 1);
      // State vector + polar needle
      const t = frac * 2.8 - 1.4;
      x = t * 0.28;
      y = t;
      z = t * 0.14;
    }

    bloch[i * 3] = x;
    bloch[i * 3 + 1] = y;
    bloch[i * 3 + 2] = z;
  }

  // -------------------------------------------------------------------------
  // 2. 64-Leaf Merkle Pyramid Lattice (7 levels: 1..64 nodes + edges)
  // -------------------------------------------------------------------------
  const nodes: Array<[number, number, number]> = [];
  const edges: Array<[number, number]> = [];

  for (let lv = 0; lv <= 6; lv++) {
    const count = 1 << lv;
    const yPos = 1.25 - lv * 0.42;
    const radius = lv === 0 ? 0 : 0.22 + lv * 0.23;
    const startIdx = nodes.length;

    for (let k = 0; k < count; k++) {
      const ang = (k / count) * Math.PI * 2 + lv * 0.18;
      const nx = Math.cos(ang) * radius;
      const nz = Math.sin(ang) * radius;
      nodes.push([nx, yPos, nz]);

      if (lv > 0) {
        const parentLevelStart = startIdx - (1 << (lv - 1));
        const parentIdx = parentLevelStart + (k >> 1);
        edges.push([parentIdx, startIdx + k]);
      }
    }
  }

  for (let i = 0; i < PARTICLE_COUNT; i++) {
    if (i < nodes.length * 4) {
      const node = nodes[i % nodes.length];
      const jitter = ((i % 4) - 1.5) * 0.025;
      merkle[i * 3] = node[0] + jitter;
      merkle[i * 3 + 1] = node[1] + ((i % 3) - 1) * 0.02;
      merkle[i * 3 + 2] = node[2] - jitter;
    } else {
      const edgeIdx = (i - nodes.length * 4) % edges.length;
      const stepFrac =
        (Math.floor((i - nodes.length * 4) / edges.length) % 10 + 1) / 11;
      const [a, b] = edges[edgeIdx];
      const na = nodes[a];
      const nb = nodes[b];
      merkle[i * 3] = na[0] + (nb[0] - na[0]) * stepFrac;
      merkle[i * 3 + 1] = na[1] + (nb[1] - na[1]) * stepFrac;
      merkle[i * 3 + 2] = na[2] + (nb[2] - na[2]) * stepFrac;
    }
  }

  // -------------------------------------------------------------------------
  // 3. 67-Chain Winternitz Torus (67 poloidal rings x 16+ steps)
  // -------------------------------------------------------------------------
  const majorR = 1.08;
  const minorR = 0.44;
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    const chain = i % 67;
    const stepOnChain = Math.floor(i / 67);
    const stepsPerChain = Math.ceil(PARTICLE_COUNT / 67);
    const u = (chain / 67) * Math.PI * 2;
    const v = (stepOnChain / stepsPerChain) * Math.PI * 2;

    const r = majorR + minorR * Math.cos(v);
    const tx = r * Math.cos(u);
    const ty = minorR * Math.sin(v) * 1.12;
    const tz = r * Math.sin(u);

    // Slight tilt so the 67 chains read crisply in 3D
    const tilt = 0.42;
    torus[i * 3] = tx;
    torus[i * 3 + 1] = ty * Math.cos(tilt) - tz * Math.sin(tilt);
    torus[i * 3 + 2] = ty * Math.sin(tilt) + tz * Math.cos(tilt);
  }

  // -------------------------------------------------------------------------
  // 4. Nested Quantum Vault Hypercube (Outer cube + Inner cube + 8 4D struts)
  // -------------------------------------------------------------------------
  const cubeVerts = (s: number): Array<[number, number, number]> => [
    [-s, -s, -s],
    [s, -s, -s],
    [s, s, -s],
    [-s, s, -s],
    [-s, -s, s],
    [s, -s, s],
    [s, s, s],
    [-s, s, s],
  ];
  const cubeEdges: Array<[number, number]> = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];

  const outerV = cubeVerts(1.12);
  const innerV = cubeVerts(0.56);
  const allSegs: Array<[[number, number, number], [number, number, number]]> = [];
  for (const [a, b] of cubeEdges) allSegs.push([outerV[a], outerV[b]]);
  for (const [a, b] of cubeEdges) allSegs.push([innerV[a], innerV[b]]);
  for (let v = 0; v < 8; v++) allSegs.push([outerV[v], innerV[v]]);

  // 32 structural edges (~1,120 pts) + 480 interior vault lattice points
  const edgeParticles = 1120;
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    if (i < edgeParticles) {
      const seg = allSegs[i % allSegs.length];
      const frac = Math.floor(i / allSegs.length) / Math.ceil(edgeParticles / allSegs.length);
      hypercube[i * 3] = seg[0][0] + (seg[1][0] - seg[0][0]) * frac;
      hypercube[i * 3 + 1] = seg[0][1] + (seg[1][1] - seg[0][1]) * frac;
      hypercube[i * 3 + 2] = seg[0][2] + (seg[1][2] - seg[0][2]) * frac;
    } else {
      const idx = i - edgeParticles;
      const gx = (idx % 8) / 7 - 0.5;
      const gy = (Math.floor(idx / 8) % 8) / 7 - 0.5;
      const gz = (Math.floor(idx / 64) % 8) / 7 - 0.5;
      hypercube[i * 3] = gx * 0.92;
      hypercube[i * 3 + 1] = gy * 0.92;
      hypercube[i * 3 + 2] = gz * 0.92;
    }
  }

  return [bloch, merkle, torus, hypercube];
}

export function QuantumParticleStage({
  morphProgress,
  activeChapter,
}: QuantumParticleStageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const morphRef = useRef(morphProgress);
  morphRef.current = morphProgress;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const forms = buildForms();
    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    // Assign stable color tiers per particle (cyan / emerald / violet / crisp white core)
    const colorTier = new Uint8Array(PARTICLE_COUNT);
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      if (i % 11 === 0) colorTier[i] = 3; // white core star
      else if (i % 7 === 0) colorTier[i] = 2; // violet accent
      else if (i % 2 === 0) colorTier[i] = 0; // cyan
      else colorTier[i] = 1; // emerald
    }

    let width = 0;
    let height = 0;
    let dpr = 1;

    function resize() {
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    let pointerTargetX = 0;
    let pointerTargetY = 0;
    let pointerX = 0;
    let pointerY = 0;

    function onPointerMove(e: PointerEvent) {
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      pointerTargetX = ((e.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 0.65;
      pointerTargetY = ((e.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 0.65;
    }

    function onPointerLeave() {
      pointerTargetX = 0;
      pointerTargetY = 0;
    }

    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerleave", onPointerLeave);

    let rafId = 0;
    const start = performance.now();

    function render(now: number) {
      if (!ctx) return;
      const elapsed = reducedMotion ? 0.5 : (now - start) * 0.001;

      pointerX += (pointerTargetX - pointerX) * 0.06;
      pointerY += (pointerTargetY - pointerY) * 0.06;

      const clampedMorph = Math.max(0, Math.min(3, morphRef.current));
      const baseIdx = Math.min(2, Math.floor(clampedMorph));
      const nextIdx = baseIdx + 1;
      const localT = easeInOutCubic(clampedMorph - baseIdx);

      const formA = forms[baseIdx];
      const formB = forms[nextIdx];

      const rotY = elapsed * 0.32 + pointerX;
      const rotX = Math.sin(elapsed * 0.22) * 0.24 + pointerY;
      const cosY = Math.cos(rotY);
      const sinY = Math.sin(rotY);
      const cosX = Math.cos(rotX);
      const sinX = Math.sin(rotX);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // Soft radial vignette backdrop glow
      const cx = width * 0.5;
      const cy = height * 0.5;
      const scale = Math.min(width, height) * 0.34;
      const camZ = 4.2;

      const bgGrad = ctx.createRadialGradient(cx, cy, 8, cx, cy, scale * 1.45);
      bgGrad.addColorStop(0, "rgba(0, 212, 255, 0.11)");
      bgGrad.addColorStop(0.55, "rgba(45, 245, 152, 0.04)");
      bgGrad.addColorStop(1, "rgba(5, 6, 8, 0)");
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const i3 = i * 3;
        const x0 = formA[i3] + (formB[i3] - formA[i3]) * localT;
        const y0 = formA[i3 + 1] + (formB[i3 + 1] - formA[i3 + 1]) * localT;
        const z0 = formA[i3 + 2] + (formB[i3 + 2] - formA[i3 + 2]) * localT;

        // Rotate around Y then X
        const x1 = x0 * cosY - z0 * sinY;
        const z1 = x0 * sinY + z0 * cosY;
        const y2 = y0 * cosX - z1 * sinX;
        const z2 = y0 * sinX + z1 * cosX;

        const depth = camZ - z2;
        if (depth <= 0.4) continue;

        const persp = camZ / depth;
        const sx = cx + x1 * scale * persp;
        const sy = cy - y2 * scale * persp;

        if (sx < -20 || sx > width + 20 || sy < -20 || sy > height + 20) continue;

        const normDepth = Math.max(0.18, Math.min(1, (z2 + 1.8) / 3.4));
        const dotR = (0.75 + normDepth * 1.35) * Math.min(1.35, persp);
        const tier = colorTier[i];

        // Depth-scaled glow halo on foreground particles
        if (normDepth > 0.56) {
          const haloR = dotR * 3.1;
          if (tier === 0) {
            ctx.fillStyle = `rgba(0, 212, 255, ${(normDepth * 0.16).toFixed(3)})`;
          } else if (tier === 1) {
            ctx.fillStyle = `rgba(45, 245, 152, ${(normDepth * 0.14).toFixed(3)})`;
          } else if (tier === 2) {
            ctx.fillStyle = `rgba(124, 92, 255, ${(normDepth * 0.16).toFixed(3)})`;
          } else {
            ctx.fillStyle = `rgba(242, 244, 240, ${(normDepth * 0.18).toFixed(3)})`;
          }
          ctx.beginPath();
          ctx.arc(sx, sy, haloR, 0, Math.PI * 2);
          ctx.fill();
        }

        // Crisp core particle dot
        const alpha = (0.28 + normDepth * 0.72).toFixed(3);
        if (tier === 0) {
          ctx.fillStyle = `rgba(0, 212, 255, ${alpha})`;
        } else if (tier === 1) {
          ctx.fillStyle = `rgba(45, 245, 152, ${alpha})`;
        } else if (tier === 2) {
          ctx.fillStyle = `rgba(154, 130, 255, ${alpha})`;
        } else {
          ctx.fillStyle = `rgba(242, 244, 240, ${alpha})`;
        }
        ctx.fillRect(sx - dotR * 0.5, sy - dotR * 0.5, dotR, dotR);
      }

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(render);
      }
    }

    rafId = window.requestAnimationFrame(render);

    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerleave", onPointerLeave);
    };
  }, []);

  const formIdx = Math.max(0, Math.min(3, activeChapter));

  return (
    <div className="theater-canvas-pane">
      <div className="particle-stage-wrap">
        <canvas
          ref={canvasRef}
          className="particle-canvas"
          aria-label={`Interactive 3D particle geometry: ${FORM_NAMES[formIdx]}`}
        />
      </div>

      <div className="canvas-hud-top">
        <span className="hud-badge">
          <span className="hud-dot" />
          <span>{FORM_NAMES[formIdx]}</span>
        </span>
        <span className="hud-badge">
          <span>{PARTICLE_COUNT.toLocaleString()} PTS // 3D</span>
        </span>
      </div>

      <div className="canvas-hud-bottom">
        <span className="hud-badge">
          <span className="hud-dot hud-dot--emerald" />
          <span>MORPH {(morphProgress / 3 * 100).toFixed(0)}%</span>
        </span>
        <span className="hud-badge">
          <span>HOVER TO TILT // SCROLL TO MORPH</span>
        </span>
      </div>
    </div>
  );
}

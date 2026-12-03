import React from "react";

interface BrandMarkProps {
  size?: number;
  showWordmark?: boolean;
}

export function BrandMark({ size = 28, showWordmark = true }: BrandMarkProps) {
  return (
    <span className="brand-lockup">
      <span
        className="brand-badge"
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <svg
          width={size - 4}
          height={size - 4}
          viewBox="0 0 16 16"
          shapeRendering="crispEdges"
          xmlns="http://www.w3.org/2000/svg"
        >
          <rect width="16" height="16" fill="#0b0d10" />
          {/* Outer Quantum Shield */}
          <rect x="4" y="2" width="8" height="1" fill="#00d4ff" />
          <rect x="3" y="3" width="1" height="6" fill="#00d4ff" />
          <rect x="12" y="3" width="1" height="6" fill="#00d4ff" />
          <rect x="4" y="9" width="1" height="2" fill="#2df598" />
          <rect x="11" y="9" width="1" height="2" fill="#2df598" />
          <rect x="5" y="11" width="2" height="1" fill="#2df598" />
          <rect x="9" y="11" width="2" height="1" fill="#2df598" />
          <rect x="7" y="12" width="2" height="2" fill="#2df598" />
          {/* Inner Qubit Lattice */}
          <rect x="6" y="4" width="4" height="1" fill="#f2f4f0" />
          <rect x="5" y="5" width="1" height="3" fill="#f2f4f0" />
          <rect x="10" y="5" width="1" height="3" fill="#f2f4f0" />
          <rect x="6" y="8" width="4" height="1" fill="#f2f4f0" />
          <rect x="7" y="6" width="2" height="1" fill="#7c5cff" />
          <rect x="9" y="7" width="1" height="2" fill="#00d4ff" />
        </svg>
      </span>
      {showWordmark && (
        <span className="brand-wordmark">
          <span className="brand-title">QUANTUM DEX</span>
          <span className="brand-sub">QNTM // 99901</span>
        </span>
      )}
    </span>
  );
}

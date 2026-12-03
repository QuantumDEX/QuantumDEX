"use client";

import React, { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertCircle,
  ArrowLeftRight,
  Layers,
  Lock,
  Shield,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { useStageSync } from "@/components/Providers";
import { TradeTab } from "@/components/terminal/TradeTab";
import { VaultTab } from "@/components/terminal/VaultTab";
import { LockerTab } from "@/components/terminal/LockerTab";
import { HtlcTab } from "@/components/terminal/HtlcTab";
import { PairsTab } from "@/components/terminal/PairsTab";
import { VerifyTab } from "@/components/terminal/VerifyTab";
import { ELYSIUM_CHAIN_ID, getPublicContractConfig } from "@/lib/web3";
import {
  type StoredKeysetRecord,
  loadStoredKeysetRecord,
} from "@/lib/keysetStorage";

type TabId = "trade" | "vault" | "locker" | "htlc" | "pairs" | "verify";

const TAB_CONFIG: Array<{
  id: TabId;
  label: string;
  keycap: string;
  keycapClass: string;
  sceneIdx: number;
}> = [
  { id: "trade", label: "Trade & RFQ Quotes", keycap: "T", keycapClass: "keycap--cyan", sceneIdx: 2 },
  { id: "vault", label: "Quantum Vault & Keyset", keycap: "V", keycapClass: "keycap--violet", sceneIdx: 3 },
  { id: "locker", label: "Montra Locker", keycap: "L", keycapClass: "keycap--amber", sceneIdx: 3 },
  { id: "htlc", label: "Atomic Swaps (HTLC)", keycap: "H", keycapClass: "keycap--emerald", sceneIdx: 2 },
  { id: "pairs", label: "Pair Factory", keycap: "P", keycapClass: "keycap--emerald", sceneIdx: 0 },
  { id: "verify", label: "Live WOTS+ Inspector", keycap: "W", keycapClass: "keycap--cyan", sceneIdx: 1 },
];

function parseTab(raw: string | null): TabId {
  if (
    raw === "vault" ||
    raw === "locker" ||
    raw === "htlc" ||
    raw === "pairs" ||
    raw === "verify" ||
    raw === "trade"
  ) {
    return raw;
  }
  return "trade";
}

function TerminalContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { setActiveScene } = useStageSync();
  const config = getPublicContractConfig();

  const activeTab = parseTab(searchParams.get("tab"));
  const [keysetRecord, setKeysetRecord] = useState<StoredKeysetRecord | null>(null);

  useEffect(() => {
    setKeysetRecord(loadStoredKeysetRecord());
  }, []);

  useEffect(() => {
    const found = TAB_CONFIG.find((t) => t.id === activeTab);
    if (found) setActiveScene(found.sceneIdx);
  }, [activeTab, setActiveScene]);

  function selectTab(next: TabId) {
    router.replace(next === "trade" ? "/app" : `/app?tab=${next}`, {
      scroll: false,
    });
  }

  return (
    <section className="terminal-shell">
      <div className="terminal-header">
        <div>
          <h1 className="terminal-title">Quantum DEX Trading &amp; PQ Custody Terminal</h1>
          <p className="terminal-sub">
            ELYSIUM CHAIN {ELYSIUM_CHAIN_ID} // KECCAK256 WOTS+ (w=16, 67 CHAINS) // ATOMIC RFQ SETTLEMENT
          </p>
        </div>
        <div
          style={{
            fontFamily: "var(--font-mono), monospace",
            fontSize: "11px",
            color: config.deployed ? "var(--emerald)" : "var(--amber)",
            border: "1px solid var(--stage-grid)",
            padding: "6px 10px",
            background: "var(--stage-surface)",
          }}
        >
          {config.deployed
            ? "CONTRACTS LIVE ON ELYSIUM"
            : "CLIENT WOTS+ ENGINE LIVE // PRE-BROADCAST"}
        </div>
      </div>

      {!config.deployed && (
        <div className="banner-broadcast">
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <AlertCircle size={15} />
            <span>
              <strong>Awaiting Elysium Broadcast:</strong> Vault &amp; Router contract
              addresses are not yet configured in environment variables. On-chain write
              buttons are gated, while client-side WOTS+ keygen, quote signing, withdrawal
              proof generation, and <code>POST /api/verify</code> run 100% live.
            </span>
          </div>
        </div>
      )}

      <div className="tab-bar" role="tablist" aria-label="Terminal Sections">
        {TAB_CONFIG.map((tab) => {
          const Icon =
            tab.id === "trade"
              ? Zap
              : tab.id === "vault"
              ? Lock
              : tab.id === "locker"
              ? Shield
              : tab.id === "htlc"
              ? ArrowLeftRight
              : tab.id === "pairs"
              ? Layers
              : ShieldCheck;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className="tab-btn"
              data-active={activeTab === tab.id}
              onClick={() => selectTab(tab.id)}
            >
              <span className={`keycap ${tab.keycapClass}`}>{tab.keycap}</span>
              <Icon size={13} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {activeTab === "trade" && (
        <TradeTab
          keysetRecord={keysetRecord}
          onKeysetUpdated={setKeysetRecord}
          onSwitchToVault={() => selectTab("vault")}
        />
      )}
      {activeTab === "vault" && (
        <VaultTab
          keysetRecord={keysetRecord}
          onKeysetUpdated={setKeysetRecord}
        />
      )}
      {activeTab === "locker" && (
        <LockerTab
          keysetRecord={keysetRecord}
          onKeysetUpdated={setKeysetRecord}
        />
      )}
      {activeTab === "htlc" && <HtlcTab />}
      {activeTab === "pairs" && <PairsTab />}
      {activeTab === "verify" && <VerifyTab />}
    </section>
  );
}

export default function TerminalPage() {
  return (
    <Suspense
      fallback={
        <section className="terminal-shell">
          <div className="status-box">Initializing Quantum DEX Terminal...</div>
        </section>
      }
    >
      <TerminalContent />
    </Suspense>
  );
}

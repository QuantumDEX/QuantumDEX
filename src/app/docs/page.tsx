import React from "react";
import Link from "next/link";
import { ArrowRight, ExternalLink } from "lucide-react";
import {
  AERO_KHYPE_WHYPE_POOL,
  ELYSIUM_CHAIN_ID,
  ELYSIUM_DEFAULT_RPC_URL,
  ELYSIUM_EXPLORER_URL,
  ELYSIUM_TOKENS,
  getContractAddresses,
  getPublicGithubUrl,
} from "@/lib/chain";
import { WOTS_SPEC } from "@/lib/wots";

export const dynamic = "force-dynamic";

export default function DocsPage() {
  const { vaultAddress, routerAddress, lockerAddress, htlcAddress, deployed } =
    getContractAddresses();
  const githubUrl = getPublicGithubUrl();
  const contributingUrl = `${githubUrl}/blob/main/CONTRIBUTING.md`;

  return (
    <article className="docs-shell">
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "12px",
        }}
      >
        <span
          style={{
            fontFamily: "var(--font-mono), monospace",
            fontSize: "11px",
            letterSpacing: "0.1em",
            textTransform: "uppercase",
            color: "var(--desk-muted)",
          }}
        >
          PROTOCOL SPECIFICATION // QUANTUM DEX (QNTM)
        </span>
        <Link
          href="/app?tab=verify"
          className="cta-create"
          style={{ display: "inline-flex" }}
        >
          <span className="keycap keycap--cyan">W</span>
          <span>Open Live WOTS+ Verifier</span>
          <ArrowRight size={13} />
        </Link>
      </div>

      <h1 className="docs-h1">Post-Quantum WOTS+ RFQ Protocol on Elysium</h1>
      <p className="docs-p">
        Quantum DEX replaces elliptic-curve custody and order authorization with
        hash-based Winternitz One-Time Signatures Plus (WOTS+) authenticated inside
        Merkle trees. Security reduces solely to the preimage and second-preimage
        resistance of Keccak256 — a symmetric hash primitive unaffected by
        Shor&apos;s algorithm.
      </p>

      {/* SECTION 1: WOTS+ PARAMETERIZATION */}
      <section className="docs-section">
        <h2 className="docs-h2">1. WOTS+ Cryptographic Parameterization</h2>
        <p className="docs-p">
          Both the Solidity verifier (<code>WOTSPlusVerifier.sol</code>) and the
          TypeScript browser/server engine (<code>src/lib/wots.ts</code>) share
          an exact 1:1 domain-separated Keccak256 layout verified by automated
          cross-language parity vectors.
        </p>

        <table className="docs-table">
          <thead>
            <tr>
              <th>Parameter</th>
              <th>Value</th>
              <th>Purpose</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Hash Primitive</td>
              <td>{WOTS_SPEC.hash}</td>
              <td>EVM-native 256-bit sponge; 128-bit post-quantum security margin under Grover</td>
            </tr>
            <tr>
              <td>Winternitz Base (w)</td>
              <td>{WOTS_SPEC.winternitzW} (MAX_STEP = {WOTS_SPEC.maxStep})</td>
              <td>4-bit nibble encoding balancing signature size vs. EVM gas cost</td>
            </tr>
            <tr>
              <td>Message Chains (LEN1)</td>
              <td>{WOTS_SPEC.len1}</td>
              <td>256-bit digest split into 64 big-endian 4-bit nibbles</td>
            </tr>
            <tr>
              <td>Checksum Chains (LEN2)</td>
              <td>{WOTS_SPEC.len2}</td>
              <td>sum(15 - m_i) in [0..960], encoded as 3 big-endian nibbles to prevent chain-forwarding forgery</td>
            </tr>
            <tr>
              <td>Total Chains</td>
              <td>{WOTS_SPEC.chains}</td>
              <td>Fixed bytes32[67] signature array per proof</td>
            </tr>
            <tr>
              <td>Merkle Tree Height</td>
              <td>4..8 (default {WOTS_SPEC.defaultTreeHeight} = 64 leaves)</td>
              <td>Single-slot uint256 leaf-burn bitmap tracks up to 256 one-time signatures per epoch</td>
            </tr>
          </tbody>
        </table>

        <pre className="docs-code">{`// Exact 71-byte domain-separated chain step (Solidity <-> viem encodePacked 1:1)
chainStep(pubSeed, leafIndex, chainIdx, step, x) =
    keccak256(abi.encodePacked(
        bytes32 pubSeed,     // 32 bytes
        uint32  leafIndex,   //  4 bytes (big-endian)
        uint16  chainIdx,    //  2 bytes (big-endian, 0..66)
        uint8   step,        //  1 byte  (0..14)
        bytes32 x            // 32 bytes
    ))

// Leaf & Merkle interior domain separation
leafHash = keccak256(0x00 || pk[0] || pk[1] || ... || pk[66])   // 2,145 bytes
nodeHash = keccak256(0x01 || left  || right)                    //    65 bytes`}</pre>
      </section>

      {/* SECTION 2: HONEST EVM THREAT MODEL */}
      <section className="docs-section">
        <h2 className="docs-h2">2. Honest EVM Threat Model</h2>
        <p className="docs-p">
          Standard EVM chains still require an outer transaction sender to pay
          execution gas. Quantum DEX separates <strong>gas transport</strong>{" "}
          from <strong>custody and trade authorization</strong> so a compromised
          ECDSA private key cannot steal vaulted assets or forge maker quotes:
        </p>
        <ul style={{ margin: "8px 0 0", paddingLeft: "20px", lineHeight: 1.7, fontSize: "14px" }}>
          <li>
            <strong>Relayer-Agnostic Withdrawals:</strong>{" "}
            <code>QuantumQuoteVault.withdrawWithPQProof</code> accepts proofs
            submitted by any third-party relayer or fresh EOA. Funds release only
            when <code>WOTSPlusVerifier.verify</code> reconstructs the registered
            Merkle root over the domain-separated withdrawal digest and burns an
            unused leaf bit.
          </li>
          <li>
            <strong>Balance-Guarded Keyset Rotation:</strong> Calling{" "}
            <code>registerKeyset</code> with ECDSA alone reverts with{" "}
            <code>RotationRequiresPQProof()</code> whenever{" "}
            <code>nonZeroBalanceCount[account] &gt; 0</code>. Rotating an active
            funded keyset requires a valid WOTS+ proof from the current keyset via{" "}
            <code>rotateKeysetWithPQProof</code>.
          </li>
          <li>
            <strong>Vault-Locked Maker Proceeds:</strong> When a taker settles an
            RFQ order through <code>QuantumDexRouter.fillQuantumQuote</code>, the
            taker&apos;s payment tokens are pulled directly into{" "}
            <code>QuantumQuoteVault</code> and credited to the maker&apos;s
            quantum-locked balance — never sent to an unprotected EOA.
          </li>
          <li>
            <strong>Strict Replay Protection:</strong> Every burned leaf sets its
            bit in <code>usedLeafBitmap[account][epoch]</code> before external
            token transfers (Checks-Effects-Interactions + reentrancy guard), and
            every quote digest is marked in <code>consumedQuotes[digest]</code>.
          </li>
        </ul>
      </section>

      {/* SECTION 3: CONTRACT ARCHITECTURE & GAS BENCHMARKS */}
      <section className="docs-section">
        <h2 className="docs-h2">3. Smart Contract Architecture &amp; Gas Benchmarks</h2>
        <p className="docs-p">
          Compiled with <code>solc 0.8.24</code> (<code>via_ir = true</code>,{" "}
          <code>optimizer_runs = 200</code>) and verified via Foundry gas reports:
        </p>

        <table className="docs-table">
          <thead>
            <tr>
              <th>Contract / Function</th>
              <th>Role</th>
              <th>Median Gas</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>WOTSPlusVerifier.verify</td>
              <td>67-chain Winternitz reconstruction + Merkle path check</td>
              <td>95,254 gas</td>
            </tr>
            <tr>
              <td>QuantumQuoteVault.withdrawWithPQProof</td>
              <td>Verify WOTS+ proof, burn leaf, debit vault, transfer ERC-20 / unwrap HYPE</td>
              <td>173,192 gas</td>
            </tr>
            <tr>
              <td>QuantumQuoteVault.rotateKeysetWithPQProof</td>
              <td>PQ-authenticated epoch bump and Merkle root replacement</td>
              <td>203,052 gas</td>
            </tr>
            <tr>
              <td>QuantumDexRouter.fillQuantumQuote</td>
              <td>Verify maker WOTS+ quote, swap vault/ERC-20 legs atomically, update pair stats</td>
              <td>198,665 gas</td>
            </tr>
            <tr>
              <td>QuantumDexRouter.cancelQuoteWithPQProof</td>
              <td>Verify cancel-domain WOTS+ proof and mark quote digest consumed</td>
              <td>214,325 gas</td>
            </tr>
          </tbody>
        </table>
      </section>

      {/* SECTION 4: ELYSIUM NETWORK & VERIFIED ADDRESSES */}
      <section className="docs-section">
        <h2 className="docs-h2">4. Elysium (Chain ID {ELYSIUM_CHAIN_ID}) Registry</h2>
        <p className="docs-p">
          RPC: <code>{ELYSIUM_DEFAULT_RPC_URL}</code> | Explorer:{" "}
          <a
            href={ELYSIUM_EXPLORER_URL}
            target="_blank"
            rel="noreferrer"
            style={{ textDecoration: "underline" }}
          >
            {ELYSIUM_EXPLORER_URL}
          </a>
        </p>

        <table className="docs-table">
          <thead>
            <tr>
              <th>Asset / Contract</th>
              <th>Decimals / Type</th>
              <th>Elysium Address</th>
            </tr>
          </thead>
          <tbody>
            {Object.values(ELYSIUM_TOKENS).map((token) => (
              <tr key={token.address}>
                <td>{token.symbol} ({token.name})</td>
                <td>{token.decimals} decimals</td>
                <td>
                  <a
                    href={`${ELYSIUM_EXPLORER_URL}/address/${token.address}`}
                    target="_blank"
                    rel="noreferrer"
                    style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}
                  >
                    <span>{token.address}</span>
                    <ExternalLink size={11} />
                  </a>
                </td>
              </tr>
            ))}
            <tr>
              <td>Aerodrome CL kHYPE/WHYPE Pool</td>
              <td>Slipstream 6-word slot0()</td>
              <td>
                <a
                  href={`${ELYSIUM_EXPLORER_URL}/address/${AERO_KHYPE_WHYPE_POOL}`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}
                >
                  <span>{AERO_KHYPE_WHYPE_POOL}</span>
                  <ExternalLink size={11} />
                </a>
              </td>
            </tr>
            <tr>
              <td>QuantumQuoteVault</td>
              <td>PQ Custody Vault</td>
              <td>
                {vaultAddress ? (
                  <a
                    href={`${ELYSIUM_EXPLORER_URL}/address/${vaultAddress}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {vaultAddress}
                  </a>
                ) : (
                  "Awaiting Elysium Broadcast (NEXT_PUBLIC_QUANTUM_VAULT_ADDRESS)"
                )}
              </td>
            </tr>
            <tr>
              <td>QuantumDexRouter</td>
              <td>RFQ Settlement &amp; Pair Factory</td>
              <td>
                {routerAddress ? (
                  <a
                    href={`${ELYSIUM_EXPLORER_URL}/address/${routerAddress}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {routerAddress}
                  </a>
                ) : (
                  `Awaiting Elysium Broadcast (${deployed ? "Deployed" : "NEXT_PUBLIC_QUANTUM_ROUTER_ADDRESS"})`
                )}
              </td>
            </tr>
            <tr>
              <td>QuantumTokenLocker</td>
              <td>PQ WOTS+ ERC-20 Locker &amp; Auto-Pair</td>
              <td>
                <a
                  href={`${ELYSIUM_EXPLORER_URL}/address/${lockerAddress}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}
                >
                  <span>{lockerAddress}</span>
                  <ExternalLink size={11} />
                </a>
              </td>
            </tr>
            <tr>
              <td>QuantumHTLC</td>
              <td>Zero-Bridge Cross-Chain Atomic Swaps (Native HYPE &amp; ERC-20)</td>
              <td>
                <a
                  href={`${ELYSIUM_EXPLORER_URL}/address/${htlcAddress}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}
                >
                  <span>{htlcAddress}</span>
                  <ExternalLink size={11} />
                </a>
              </td>
            </tr>
          </tbody>
        </table>
      </section>

      {/* SECTION 5: LIVE API & VERIFICATION ENDPOINTS */}
      <section className="docs-section">
        <h2 className="docs-h2">5. Live API &amp; Verification Quickstart</h2>
        <p className="docs-p">
          Inspect live Elysium (Chain ID {ELYSIUM_CHAIN_ID}) telemetry, active
          pairs, open WOTS+ RFQ quotes, and server-side proof verification
          directly against <code>https://qntmdex.fun</code>:
        </p>

        <pre className="docs-code">{`# 1. Check live Elysium RPC block height, deployed contracts & WOTS+ spec
curl -s https://qntmdex.fun/api/health | jq .

# 2. List on-chain registered quote pairs and Aerodrome reference pricing
curl -s https://qntmdex.fun/api/pairs | jq .

# 3. Query active WOTS+-signed RFQ quotes (filterable by ?pairId= or ?maker=)
curl -s https://qntmdex.fun/api/quotes | jq .

# 4. Query live on-chain Cross-Chain Atomic Swaps from QuantumHTLC
curl -s https://qntmdex.fun/api/htlc | jq .

# 5. Independently verify a WOTS+ Merkle proof payload against its digest
curl -s -X POST https://qntmdex.fun/api/verify \\
  -H "Content-Type: application/json" \\
  -d '{"digest":"0x...","pubSeed":"0x...","expectedRoot":"0x...","proof":{"leafIndex":0,"signature":["0x..."],"merklePath":["0x..."]}}'`}</pre>
      </section>

      {/* SECTION 5B: CROSS-CHAIN ATOMIC SWAPS (QUANTUM HTLC) */}
      <section className="docs-section">
        <h2 className="docs-h2">5B. Cross-Chain Atomic Swaps (QuantumHTLC)</h2>
        <p className="docs-p">
          <code>QuantumHTLC</code> (<code>{htlcAddress}</code>) enables trustless
          cross-chain atomic swaps between Elysium ({ELYSIUM_CHAIN_ID}) and target
          chains (<code>Base · 8453</code>, <code>Arbitrum · 42161</code>,{" "}
          <code>Ethereum · 1</code>, <code>HyperEVM · 999</code>,{" "}
          <code>Elysium · 99901</code>) with zero bridge multisigs and zero ECDSA
          signature recovery. Open{" "}
          <Link href="/app?tab=htlc" style={{ textDecoration: "underline" }}>
            <code>/app?tab=htlc</code>
          </Link>{" "}
          to lock native <code>HYPE</code> (<code>lockNative</code>) or any ERC-20
          token (<code>lockERC20</code>) under a 256-bit <code>keccak256</code>{" "}
          hashlock:
        </p>
        <ul style={{ margin: "8px 0 0", paddingLeft: "20px", lineHeight: 1.7, fontSize: "14px" }}>
          <li>
            <strong>Initiator / Responder Hashlock Modes:</strong> Initiators
            generate a 32-byte CSPRNG <code>preimage</code> locally in the browser
            (never sent on-chain at lock time) and share only{" "}
            <code>hashlock = keccak256(preimage)</code>. Responders paste the
            counterparty&apos;s <code>hashlock</code> to lock the matching leg with a
            shorter timelock.
          </li>
          <li>
            <strong>Relayer-Agnostic Claim &amp; Refund:</strong> Anyone can relay{" "}
            <code>claim(swapId, preimage)</code> or expired <code>refund(swapId)</code>{" "}
            once <code>block.timestamp &gt;= timelock</code>. Funds transfer strictly
            to immutable <code>recipient</code> on claim (revealing{" "}
            <code>revealedPreimage</code> on-chain so the counterparty can settle
            their remote leg) or return strictly to immutable <code>sender</code> on
            refund.
          </li>
          <li>
            <strong>Live On-Chain API (<code>GET /api/htlc</code>):</strong> Reads{" "}
            <code>swapCount()</code> and <code>getSwaps(0, 100)</code> directly from
            Elysium RPC, resolving native <code>HYPE</code>, curated tokens, and
            arbitrary ERC-20 symbols/decimals dynamically.
          </li>
        </ul>
      </section>

      {/* SECTION 6: OPEN MAKER SDK & 256-KEY DESK GUIDE */}
      <section className="docs-section">
        <h2 className="docs-h2">6. Open Maker SDK &amp; 256-Key Desk Guide</h2>
        <p className="docs-p">
          Both <code>QuantumQuoteVault</code> and <code>QuantumTokenLocker</code>{" "}
          support Merkle tree heights up to <strong>8 (256 one-time WOTS+ keys)</strong>{" "}
          inside a single <code>uint256</code> leaf-burn bitmap. Generate{" "}
          <code>64 Keys · Fast</code> (h=6), <code>128 Keys · Active</code> (h=7), or{" "}
          <code>256 Keys · Desk Max</code> (h=8) keysets in the browser terminal or
          programmatically via <code>sdk/quantumMakerSdk.ts</code> and the headless
          quoting CLI <code>sdk/maker-bot.ts</code>:
        </p>

        <pre className="docs-code">{`# 1. Inspect CLI options
npx tsx sdk/maker-bot.ts --help

# 2. Generate a 256-leaf (h=8, Desk Max) WOTS+ maker keyset JSON
npx tsx sdk/maker-bot.ts --generate-keyset --height 8 --keyset ./maker-keyset.json --maker 0xYourAddress

# 3. Dry-run a Sealed Private RFQ quote (local WOTS+ + AES-256-GCM verification, zero HTTP calls)
npx tsx sdk/maker-bot.ts --dry-run --pair QNTM/WHYPE --side sell --base-amount 100 --price 0.01 --ttl 600 --mode sealed

# 4. Publish a live Public Book quote (reads on-chain usedLeafBitmap / isLeafUsed first)
npx tsx sdk/maker-bot.ts --pair QNTM/WHYPE --side sell --base-amount 500 --price 0.012 \\
  --ttl 600 --mode public --keyset ./maker-keyset.json --api https://qntmdex.fun

# 5. Publish a live Sealed Private RFQ quote and output the private #key= desk URL
npx tsx sdk/maker-bot.ts --pair QNTM/WHYPE --side buy --base-amount 250 --price 0.011 \\
  --ttl 600 --mode sealed --keyset ./maker-keyset.json --api https://qntmdex.fun`}</pre>
      </section>

      {/* SECTION 7: OPEN SOURCE & SECURITY CONTRIBUTIONS */}
      <section className="docs-section">
        <div className="docs-contrib-callout">
          <div className="docs-contrib-eyebrow">
            <span>OPEN SOURCE &amp; SECURITY CONTRIBUTIONS</span>
            <span>PUBLIC REPO // ZERO ECRECOVER AUTH</span>
          </div>
          <h2 className="docs-h2" style={{ marginTop: "8px" }}>
            Open Source &amp; Security Contributions
          </h2>
          <p className="docs-p">
            Every smart contract, Foundry test, and TypeScript WOTS+ parity vector
            in Quantum DEX is open source and independently auditable. We welcome
            gas optimizations on <code>WOTSPlusVerifier.sol</code>, XMSS/SPHINCS+
            prototypes, Foundry fuzzing invariants, and market-maker tooling.
          </p>
          <div className="docs-contrib-actions">
            <a
              href={githubUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-desk-primary"
            >
              <span className="keycap keycap--emerald">G</span>
              <span>View GitHub Repository</span>
              <ExternalLink size={13} />
            </a>
            <a
              href={contributingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-desk-secondary"
            >
              <span className="keycap keycap--cyan">C</span>
              <span>Read CONTRIBUTING.md</span>
              <ArrowRight size={13} />
            </a>
          </div>
        </div>
      </section>
    </article>
  );
}

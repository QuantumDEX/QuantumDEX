# Contributing to Quantum DEX (`QNTM`)

Elliptic-curve (`secp256k1`) signatures have an expiration date. Quantum DEX exists to prove that hash-based post-quantum custody and RFQ trading can run natively and efficiently inside the EVM today — without waiting for L1 protocol forks.

We welcome cryptography researchers, Solidity/Yul engineers, Foundry fuzzing specialists, and TypeScript/infra builders who want to harden on-chain crypto before Q-Day.

---

## Priority Contribution Tracks

1. **Gas Golfing WOTS+** — Optimize `contracts/src/WOTSPlusVerifier.sol` assembly, scratch-space hashing, and calldata packing to push full 67-chain verification below ~83k gas while preserving exact spec compatibility.
2. **Stateful & Stateless Trees** — Prototype variable-height XMSS and stateless SPHINCS+ verifiers for high-frequency makers who need thousands of signatures without frequent epoch rotation.
3. **Fuzzing & Formal Audits** — Expand Foundry fuzz/invariant suites (`contracts/test/`) and cross-language Solidity <-> TypeScript parity test vectors (`scripts/test-wots-parity.ts`) covering edge-case digests, checksum boundaries, bitmap replay, and reentrancy paths.
4. **Relayer & MM Tooling** — Build open-source market-making bots, TypeScript/Rust signing SDKs, gas-relayer daemons, and multi-chain Elysium/EVM adapters.

---

## Local Setup & Reproducible Verification

Prerequisites: Node.js 20+, npm, and [Foundry](https://book.getfoundry.sh/) (`forge`).

```bash
# Install JavaScript/TypeScript dependencies
npm install

# Copy local environment template
cp .env.example .env.local
```

Every pull request must pass all three verification gates cleanly before merge:

```bash
# 1. Run Solidity unit, parity, and replay-protection tests with gas report
cd contracts && forge test --gas-report

# 2. Verify 1:1 Solidity <-> TypeScript WOTS+ cryptographic parity
npx tsx scripts/test-wots-parity.ts

# 3. Verify clean production Next.js + TypeScript build
npm run build
```

---

## Pull Request Checklist

Before opening a PR against `main`, confirm every item below:

- [ ] **Zero `ecrecover` in custody or trade auth** — `QuantumQuoteVault` and `QuantumDexRouter` must authorize withdrawals, keyset rotations, quote fills, and quote cancellations strictly via hash-based post-quantum proofs (never `ecrecover` or ECDSA-only overrides on funded accounts).
- [ ] **100% Solidity <-> TypeScript parity** — Any change touching domain separation, nibble encoding, checksum math, leaf hashing, or Merkle path reconstruction passes `npx tsx scripts/test-wots-parity.ts` with matching hashes across both implementations.
- [ ] **All Foundry tests pass** — `cd contracts && forge test --gas-report` passes with zero failures, and gas deltas are noted in the PR description when touching `contracts/src/`.
- [ ] **Clean frontend/API build** — `npm run build` succeeds with zero TypeScript or bundler errors.
- [ ] **No secrets or real keys committed** — Never commit `.env.local`, deployer private keys, or live database credentials.

---

## Issue & PR Workflow

1. Check [existing issues](https://github.com/QuantumDEX/QuantumDEX/issues) or open a concise issue describing the optimization, cryptographic prototype, invariant test, or tooling you plan to work on.
2. Fork [`QuantumDEX/QuantumDEX`](https://github.com/QuantumDEX/QuantumDEX), create a focused feature branch, and keep commits atomic.
3. Include reproducible test output (and `forge test --gas-report` diffs for contract PRs) in your pull request description.

---

## Security Disclosure

If you discover a vulnerability in `WOTSPlusVerifier.sol`, `QuantumQuoteVault.sol`, `QuantumDexRouter.sol`, or the TypeScript signing/verification engine (`src/lib/wots.ts`), **please do not open a public GitHub issue**.

Instead, report it privately via GitHub Security Advisories (`Security -> Advisories -> Report a vulnerability` on [`QuantumDEX/QuantumDEX`](https://github.com/QuantumDEX/QuantumDEX/security)) or contact the maintainers via [@QntmDex](https://x.com/QntmDex) to coordinate an encrypted disclosure channel. Include a minimal Foundry reproduction or test vector so we can verify and patch rapidly.

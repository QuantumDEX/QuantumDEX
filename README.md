<p align="center">
  <a href="https://qntmdex.fun" target="_blank" rel="noopener noreferrer">
    <img src="assets/banner.svg" alt="Quantum DEX (QNTM) — Post-Quantum WOTS+ RFQ DEX &amp; Vault on Elysium (99901)" width="100%" />
  </a>
</p>

<p align="center">
  <a href="https://qntmdex.fun"><strong>Live App</strong></a> &nbsp;·&nbsp;
  <a href="https://qntmdex.fun/app"><strong>Terminal</strong></a> &nbsp;·&nbsp;
  <a href="https://qntmdex.fun/docs"><strong>Docs</strong></a> &nbsp;·&nbsp;
  <a href="https://x.com/QntmDex"><strong>X (@QntmDex)</strong></a> &nbsp;·&nbsp;
  <a href="https://elysium.kinetiq.xyz"><strong>Explorer (Elysium 99901)</strong></a>
</p>

---

**Quantum DEX (`QNTM`)** is a post-quantum RFQ decentralized exchange and Merkle custody vault deployed on **Elysium (Chain ID `99901`)**. Every maker quote, quote cancellation, keyset rotation, and vault withdrawal is authenticated strictly on-chain by **Keccak256 Winternitz One-Time Signatures Plus (`WOTS+`)** verified against a 64-leaf Merkle root — eliminating elliptic-curve (`secp256k1` ECDSA) custody and order-signing risk while keeping verification native and gas-efficient inside the EVM.

## Architecture

<p align="center">
  <img src="assets/architecture.svg" alt="Quantum DEX Architecture: Browser 64-Leaf WOTS+ Keyset -> Signed RFQ Quote Relayer -> QuantumDexRouter -> QuantumQuoteVault" width="100%" />
</p>

1. **Browser 64 / 128 / 256-Leaf WOTS+ Keysets (`src/lib/wots.ts`)** — Generates a CSPRNG master seed and `pubSeed` client-side with selectable depth (**`64 Keys · Fast`** `h=6`, **`128 Keys · Active`** `h=7`, or **`256 Keys · Desk Max`** `h=8` up to the on-chain `uint256` bitmap ceiling), non-blocking chunked derivation with live progress bar, full backward compatibility for older 64-leaf JSON backups, and on-chain `(merkleRoot, pubSeed, treeHeight)` registration on `QuantumQuoteVault` and `QuantumTokenLocker`.
2. **Signed RFQ Quote Relayer (`src/app/api/quotes/route.ts`, `src/lib/quoteStore.ts`)** — Makers sign domain-separated `quoteDigest` payloads off-chain with an unused leaf. The backend verifies the 67-chain `WOTS+` Merkle proof before indexing quotes in Neon Postgres (`pg`, auto-initializing the `quantum_quotes` table when `DATABASE_URL` is configured, with automatic in-memory fallback when unset).
3. **Atomic Settlement Router (`contracts/src/QuantumDexRouter.sol`)** — Permissionless pair factory (`createPair`) and atomic RFQ settlement (`fillQuantumQuote`). Consumes the quote digest on-chain, pulls taker payment tokens directly into `QuantumQuoteVault`, and credits the maker's quantum-locked vault balance.
4. **Post-Quantum Custody Vault (`contracts/src/QuantumQuoteVault.sol`)** — Tracks single-use leaves via a single-slot `uint256` bitmap (`usedLeafBitmap[account][epoch]`), verifies every proof through `WOTSPlusVerifier.sol`, enforces balance-guarded PQ keyset rotation (`rotateKeysetWithPQProof`), and allows any relayer or fresh EOA to submit `withdrawWithPQProof`.
5. **Montra Token Hardening / WOTS+ Locker (`contracts/src/QuantumTokenLocker.sol`, `/app?tab=locker`, `/api/locks`)** — Permissionlessly locks any existing Montra or Elysium ERC-20 treasury or team allocation under a WOTS+ Merkle root and timelock (`createLock`), optionally auto-registering a `(token, quoteToken)` pair on `QuantumDexRouter` in the same transaction. All post-lock mutations — withdrawals (`withdrawWithWOTS`), timelock extensions (`extendUnlockWithWOTS`), and keyset rotations (`rotateKeysetWithWOTS`) — require a single-use WOTS+ Merkle proof and can be relayed by any wallet with zero ECDSA custody.
6. **Sealed Private RFQ (`src/lib/sealedRfq.ts`, `/api/sealed-quotes`, `/app?tab=trade`)** — Pure post-quantum hash-committed OTC quotes using client-side WebCrypto **AES-256-GCM** (256-bit key derived via `keccak256` of a 32-byte CSPRNG secret) paired with a domain-separated **Keccak256** commitment (`QUANTUM_SEALED_RFQ_V1`) — zero elliptic-curve ZK. Makers seal their signed WOTS+ quote locally, publish only the opaque ciphertext, commitment, `pairId`, and `expiry` to `/api/sealed-quotes`, and share a private `#key=` URL fragment link that never leaves the browser. Takers decrypt locally, verify `COMMITMENT MATCHED (KECCAK256)` + the 67-chain WOTS+ proof, and settle directly on-chain through the existing `QuantumDexRouter.fillQuantumQuote`.
7. **Cross-Chain Atomic Swaps (`contracts/src/QuantumHTLC.sol`, `/app?tab=htlc`, `/api/htlc`)** — Permissionless, zero-bridge Hash-Time-Locked Contracts (HTLC) supporting both native `HYPE` (`lockNative`) and arbitrary/fee-on-transfer ERC-20 tokens (`lockERC20`) under pure 256-bit `keccak256` hashlocks and timestamp timelocks. Zero admin keys, zero upgradeability, zero bridge multisigs, and zero ECDSA signature recovery; both `claim(swapId, preimage)` and expired `refund(swapId)` are relayer-agnostic and route funds strictly to the immutable `recipient` or `sender`.

---

## Live Elysium (Chain ID `99901`) Deployments

- **RPC:** `https://rpc.elysium.kinetiq.xyz`
- **Block Explorer:** [`https://elysium.kinetiq.xyz`](https://elysium.kinetiq.xyz)
- **Repository:** [`https://github.com/QuantumDEX/QuantumDEX`](https://github.com/QuantumDEX/QuantumDEX)

### Core Protocol Contracts

| Contract | Role | Elysium Address (`99901`) |
| --- | --- | --- |
| **`QuantumQuoteVault`** | Post-Quantum Custody Vault & Leaf-Burn Bitmap | [`0x1957f8eA5E6bbcF26d5D06C735CF9231FF4Eb05f`](https://elysium.kinetiq.xyz/address/0x1957f8eA5E6bbcF26d5D06C735CF9231FF4Eb05f) |
| **`QuantumDexRouter`** | Atomic WOTS+ RFQ Settlement & Permissionless Pair Factory | [`0xEd547718Cc99e322fbD777363CeE88a75dD2C06c`](https://elysium.kinetiq.xyz/address/0xEd547718Cc99e322fbD777363CeE88a75dD2C06c) |
| **`QuantumTokenLocker`** | Post-Quantum WOTS+ ERC-20 Locker & 1-Tx Auto-Pair Hardening | [`0x7957B1f782FF19E08dD09463F0e9fD2E7e67d500`](https://elysium.kinetiq.xyz/address/0x7957B1f782FF19E08dD09463F0e9fD2E7e67d500) |
| **`QuantumHTLC`** | Zero-Bridge Cross-Chain Atomic Swaps (Native `HYPE` & ERC-20 Keccak256 HTLC) | [`0xC5517de321E85b4199D30EBA3684c99140C0567c`](https://elysium.kinetiq.xyz/address/0xC5517de321E85b4199D30EBA3684c99140C0567c) |
| **`$QNTM` (`Quantum Dex`)** | Native Protocol ERC-20 Token (`18` Decimals) | [`0x0c2E2b03D94958B5ae7e5aa25e6AfF4DecE9Be54`](https://elysium.kinetiq.xyz/address/0x0c2E2b03D94958B5ae7e5aa25e6AfF4DecE9Be54) |
| **Aerodrome CL `kHYPE/WHYPE`** | Live Slipstream 6-word `slot0()` Reference Pool | [`0x180Aa783D1cFFc984CECb27B710686146A8905Db`](https://elysium.kinetiq.xyz/address/0x180Aa783D1cFFc984CECb27B710686146A8905Db) |

### Verified Seeded Pairs & Token Registry

Seeded permissionlessly on `QuantumDexRouter` (7 live pairs): **`WHYPE/USDC`**, **`kHYPE/WHYPE`**, **`kHYPE/USDC`**, **`MONTRA/WHYPE`**, **`MONTRA/USDC`**, **`QNTM/WHYPE`**, and **`QNTM/USDC`**.

| Token | Name | Decimals | Elysium Address (`99901`) |
| --- | --- | --- | --- |
| **`WHYPE`** | Wrapped HYPE | `18` | [`0xbA876237B0F021A6c6D852d6c26E107997cC5E81`](https://elysium.kinetiq.xyz/address/0xbA876237B0F021A6c6D852d6c26E107997cC5E81) |
| **`USDC`** | USD Coin | `6` | [`0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65`](https://elysium.kinetiq.xyz/address/0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65) |
| **`kHYPE`** | Kinetiq Staked HYPE | `18` | [`0x248888D396A546A69A188f3Deb476964e581E9d0`](https://elysium.kinetiq.xyz/address/0x248888D396A546A69A188f3Deb476964e581E9d0) |
| **`MONTRA`** | Montra | `18` | [`0x063F7Cc5339f92a5FD7BaF3D22233044FdA1F327`](https://elysium.kinetiq.xyz/address/0x063F7Cc5339f92a5FD7BaF3D22233044FdA1F327) |
| **`QNTM`** | Quantum Dex | `18` | [`0x0c2E2b03D94958B5ae7e5aa25e6AfF4DecE9Be54`](https://elysium.kinetiq.xyz/address/0x0c2E2b03D94958B5ae7e5aa25e6AfF4DecE9Be54) |

---

## WOTS+ Cryptographic Spec & Measured Gas

Both `contracts/src/WOTSPlusVerifier.sol` and `src/lib/wots.ts` enforce an exact 1:1 byte-packed Keccak256 domain-separated chain step (`bytes32 pubSeed || uint32 leafIndex || uint16 chainIdx || uint8 step || bytes32 x` = 71 bytes), `0x00 || pk[0..66]` leaf hashing, and `0x01 || left || right` Merkle interior hashing.

| Parameter | Value | Description |
| --- | --- | --- |
| **Hash Primitive** | `keccak256` | EVM-native 256-bit sponge (~128-bit PQ security margin under Grover) |
| **Winternitz Base (`w`)** | `16` (`MAX_STEP = 15`) | 4-bit nibbles balancing signature size and EVM calldata/gas |
| **Message + Checksum Chains** | `64 + 3 = 67` | Fixed `bytes32[67]` proof; 3 big-endian checksum nibbles prevent chain forwarding |
| **Merkle Tree Height** | `4..8` (default `6`) | 64 one-time leaves per epoch tracked in one `uint256` storage bitmap |

### Measured Foundry Gas Report (`solc 0.8.24`, `via_ir = true`, `optimizer_runs = 200`)

| Contract / Function | Role | Avg Gas | Median Gas |
| --- | --- | --- | --- |
| `WOTSPlusVerifier.verify` | 67-chain Winternitz reconstruction + Merkle path verification | **~83,019** | 95,254 |
| `QuantumQuoteVault.withdrawWithPQProof` | Verify WOTS+ proof, burn leaf bit, debit vault, release ERC-20 / HYPE | **~172,654** | 173,192 |
| `QuantumQuoteVault.rotateKeysetWithPQProof` | PQ-authenticated epoch bump and Merkle root replacement | **~203,052** | 203,052 |
| `QuantumDexRouter.fillQuantumQuote` | Verify maker WOTS+ quote, burn leaf, atomic vault/taker settlement | **~222,737** | 198,665 |
| `QuantumDexRouter.cancelQuoteWithPQProof` | Verify cancel-domain WOTS+ proof and mark quote digest consumed | **~214,325** | 214,325 |

---

## Montra Token Hardening & WOTS+ Locker Workflow

Any Montra or Elysium ERC-20 project can harden team, treasury, or liquidity allocations against future ECDSA compromise directly in the terminal at **`/app?tab=locker`**:

1. **Select Token & Auto-Read Metadata** — Paste any Elysium ERC-20 contract address (or pick a preset: `QNTM`, `MONTRA`, `WHYPE`, `USDC`, `kHYPE`). The UI reads live on-chain `symbol()`, `decimals()`, wallet balance, and locker allowance.
2. **Bind WOTS+ Authority & Timelock** — Configure lock amount, label (up to 64 bytes), unlock timelock (`7d`–`365d` or custom UTC timestamp), optional 1-tx quote pair auto-registration (`MONTRA`, `WHYPE`, `USDC`, or skip), and bind your local WOTS+ Merkle root (`Generate & Download WOTS+ Keyset` in 1 click if none is loaded).
3. **Approve & Lock On-Chain** — Approve the ERC-20 token (when allowance is below the lock amount) and broadcast `QuantumTokenLocker.createLock(...)`. Balance-delta accounting safely supports standard and fee-on-transfer ERC-20s without ever minting tokens.
4. **Live Directory & Relayer-Agnostic WOTS+ Actions (`/api/locks`)** — Inspect all live locks, countdowns, remaining balances, Merkle roots, and burned leaf counts. Once unlocked (or anytime for extensions/rotations), sign domain-separated digests (`QUANTUM_LOCKER_UNLOCK_V1`, `QUANTUM_LOCKER_EXTEND_V1`, `QUANTUM_LOCKER_ROTATE_V1`) with an unused WOTS+ leaf to call `withdrawWithWOTS`, `extendUnlockWithWOTS`, or `rotateKeysetWithWOTS` from **any** relayer wallet.

---

## Cross-Chain Atomic Swaps (Zero-Bridge Keccak256 HTLC)

Swap native `HYPE` or any Elysium ERC-20 cross-chain (`Base · 8453`, `Arbitrum · 42161`, `Ethereum · 1`, `HyperEVM · 999`, `Elysium · 99901`) without multisig bridges or ECDSA bridge validators at **`/app?tab=htlc`** (backed by **`QuantumHTLC`** at `0xC5517de321E85b4199D30EBA3684c99140C0567c` and **`GET /api/htlc`**):

1. **Generate Local Preimage or Match Counterparty Hashlock** — Initiators generate a 32-byte CSPRNG `preimage` locally in the browser (never sent on-chain at lock time) and derive `hashlock = keccak256(preimage)`. Responders paste the initiator's 32-byte `hashlock` to lock the matching leg with a shorter timelock.
2. **Lock Native `HYPE` or ERC-20 On-Chain** — Lock native `HYPE` in 1 transaction via `lockNative(...)`, or approve and lock any Elysium ERC-20 (curated presets `QNTM`, `MONTRA`, `WHYPE`, `USDC`, `kHYPE`, or any custom CA with automatic on-chain metadata lookup) via `lockERC20(...)`. Optional counterparty asset addresses are cleanly padded to `bytes32`.
3. **Live On-Chain Swap Directory (`/api/htlc`)** — Inspect all live HTLC swaps with filter by `swapId`, `hashlock`, asset, or state (`All` / `Open` / `Claimed` / `Refunded`), live timelock countdowns, target chain badges, and immutable `sender → recipient` links.
4. **Relayer-Agnostic Claim & Refund** — Anyone can relay `claim(swapId, preimage)` (verified client-side with `keccak256(preimage) === hashlock` before broadcast) or expired `refund(swapId)` once `now >= timelock`. Claimed funds always route to immutable `recipient` and publish `revealedPreimage` on-chain with a 1-click Copy banner so the counterparty can immediately claim their remote-chain leg.

---

## Sealed Private RFQ (Hash-Committed OTC Desk)

Makers who want OTC quote privacy without elliptic-curve ZK circuits can switch the **Post PQ Quote** form in **`/app?tab=trade`** from **Public Book** to **Sealed Private RFQ (Hash-Committed)**:

1. **Client-Side Sealing (`src/lib/sealedRfq.ts`)** — After signing a standard 67-chain WOTS+ quote, the browser generates a 32-byte CSPRNG `secret` (`base64url`), derives a 256-bit AES-GCM key via `keccak256(secret)`, computes the canonical Keccak256 commitment `keccak256("QUANTUM_SEALED_RFQ_V1" || salt || keccak256(canonicalJson))`, and encrypts the full quote + WOTS+ proof with a fresh 12-byte IV.
2. **Zero-Leak Storage (`/api/sealed-quotes` & `/api/sealed-quotes/[id]`)** — The backend (`sealed_quotes` table in Neon Postgres with automatic cold-start bootstrap and in-memory fallback) stores **only** `id`, `pairId`, `baseToken`, `quoteToken`, `commitment`, `salt`, `iv`, `ciphertext`, `expiry`, and `status`. The server explicitly rejects any request containing plaintext amounts, prices, maker addresses, secrets, or WOTS+ signatures.
3. **Private `#key=` Desk Invite Link** — The maker receives a 1-click copyable URL (`https://qntmdex.fun/app?tab=trade&sealed=<id>#key=<secret>`). Per RFC 3986, the `#key=` URL fragment is never transmitted in HTTP requests or server logs.
4. **Local Verification & Atomic On-Chain Settlement** — When the taker opens the link (or selects `[Unlock with Key]` in the **Sealed Commitments** strip), the browser decrypts locally, asserts `computeSealedCommitment(plaintext, salt) === commitment` (**`COMMITMENT MATCHED (KECCAK256)`**), validates the 67-chain WOTS+ proof, and settles directly through the live `QuantumDexRouter` (`0xEd547718Cc99e322fbD777363CeE88a75dD2C06c`), then marks the envelope filled via `PATCH /api/sealed-quotes/[id]` with an on-chain verified `txHash`.

---

## Open Maker SDK & 256-Key Desk Guide (`sdk/`)

Active market makers and OTC desks can run up to **256 one-time WOTS+ signatures per epoch** (tree height `8`, saturating the live `uint256` `usedLeafBitmap` slot on `QuantumQuoteVault` and `QuantumTokenLocker`) either in-browser or headlessly via the zero-mock TypeScript SDK (`sdk/quantumMakerSdk.ts`) and quoting CLI (`sdk/maker-bot.ts`).

### Programmatic SDK Exports (`sdk/quantumMakerSdk.ts`)

- `generateMakerKeyset(treeHeight?: 6 | 7 | 8)` / `loadMakerKeyset(filePath)` / `saveMakerKeyset(filePath, keyset)` — Generate, persist, and reload portable JSON keysets (100% interchangeable with browser Vault/Locker JSON exports, including legacy 64-leaf files).
- `fetchLivePairs(apiBaseUrl)` — Reads live on-chain registered pairs and token metadata from `/api/pairs`.
- `getNextUnusedLeaf(rpcUrl, vaultAddress, makerRoot, totalLeaves)` — Reads on-chain `usedLeafBitmap` & `isLeafUsed` on `QuantumQuoteVault` so automated bots never double-spend a WOTS+ leaf.
- `signAndPublishPublicQuote(...)` — Signs a domain-separated `QuantumDexRouter` WOTS+ quote, verifies locally, and publishes to `/api/quotes`.
- `signAndPublishSealedQuote(...)` — Signs a WOTS+ quote, seals it locally with AES-256-GCM + Keccak256 commitment (`encryptSealedQuote`), publishes the opaque envelope to `/api/sealed-quotes`, and returns the private `#key=` desk URL.

### Headless Quoting Bot CLI (`sdk/maker-bot.ts`)

```bash
# 1. Inspect all CLI flags
npx tsx sdk/maker-bot.ts --help

# 2. Generate a 256-key (h=8 · Desk Max) maker keyset JSON (register its merkleRoot in Vault)
npx tsx sdk/maker-bot.ts --generate-keyset --height 8 --keyset ./maker-keyset.json --maker 0xYourAddress

# 3. Dry-run a Sealed Private RFQ quote (verifies WOTS+ & AES-256-GCM locally, zero HTTP calls)
npx tsx sdk/maker-bot.ts --dry-run --pair QNTM/WHYPE --side sell --base-amount 100 --price 0.01 --ttl 600 --mode sealed

# 4. Publish a live Public Book quote to https://qntmdex.fun/api/quotes
npx tsx sdk/maker-bot.ts --pair QNTM/WHYPE --side sell --base-amount 500 --price 0.012 \
  --ttl 600 --mode public --keyset ./maker-keyset.json --api https://qntmdex.fun

# 5. Publish a live Sealed Private RFQ quote and print the private #key= desk invite URL
npx tsx sdk/maker-bot.ts --pair QNTM/WHYPE --side buy --base-amount 250 --price 0.011 \
  --ttl 600 --mode sealed --keyset ./maker-keyset.json --api https://qntmdex.fun
```

---

## Honest EVM Threat Model

EVM networks still require an outer transaction sender to pay execution gas in native `HYPE`. Quantum DEX strictly separates **gas transport** from **custody and trade authorization** so a compromised ECDSA private key cannot steal vaulted assets or forge quotes:

- **Relayer-Agnostic Withdrawals:** `QuantumQuoteVault.withdrawWithPQProof` validates the registered Merkle root and burns an unused leaf bit regardless of `msg.sender`. Any fresh EOA or third-party relayer can broadcast a withdrawal transaction.
- **Balance-Guarded Keyset Rotation:** Calling `registerKeyset` with an ECDSA wallet reverts with `RotationRequiresPQProof()` whenever `nonZeroBalanceCount[account] > 0`. Rotating an active funded keyset requires a valid WOTS+ proof from the current keyset via `rotateKeysetWithPQProof`.
- **Vault-Locked Maker Proceeds:** When a taker settles an RFQ quote via `QuantumDexRouter.fillQuantumQuote`, payment tokens flow directly into `QuantumQuoteVault` under the maker's quantum-locked balance rather than an unprotected EOA.
- **Strict One-Time Leaf Replay Protection:** Every leaf bit is set in `usedLeafBitmap[account][epoch]` before external token transfers (Checks-Effects-Interactions + reentrancy guard), and every quote digest is permanently marked in `consumedQuotes[digest]`.

---

## Verification Quickstart

```bash
# 1. Install dependencies & configure environment
npm install
cp .env.example .env.local

# 2. Run Solidity test suite (7/7 Foundry tests including cross-language parity & replay guards)
cd contracts && forge test -vv && cd ..

# 3. Verify 1:1 TypeScript <-> Solidity WOTS+ parity, Sealed Private RFQ, Maker SDK, & live HTLC parity
npx tsx scripts/test-wots-parity.ts
npx tsx scripts/test-sealed-rfq.ts
npx tsx scripts/test-maker-sdk.ts
npx tsx scripts/test-htlc-parity.ts

# 4. Run production Next.js build (PostgreSQL schema auto-initializes when DATABASE_URL is set)
npm run build

# 5. Verify live Elysium (99901) telemetry & deployed contracts
curl -s https://qntmdex.fun/api/health
```

### Environment Variables (`.env.example`)

| Variable | Purpose |
| --- | --- |
| `ELYSIUM_RPC_URL` | Elysium Chain `99901` RPC URL (`https://rpc.elysium.kinetiq.xyz`) |
| `NEXT_PUBLIC_QUANTUM_VAULT_ADDRESS` | Deployed `QuantumQuoteVault` address |
| `NEXT_PUBLIC_QUANTUM_ROUTER_ADDRESS` | Deployed `QuantumDexRouter` address |
| `NEXT_PUBLIC_QUANTUM_LOCKER_ADDRESS` | Deployed `QuantumTokenLocker` address (`0x7957B1f782FF19E08dD09463F0e9fD2E7e67d500`) |
| `NEXT_PUBLIC_QUANTUM_HTLC_ADDRESS` | Deployed `QuantumHTLC` address (`0xC5517de321E85b4199D30EBA3684c99140C0567c`) |
| `NEXT_PUBLIC_QNTM_X_URL` | Official X link (`https://x.com/QntmDex`) |
| `NEXT_PUBLIC_QNTM_GITHUB_URL` | Official GitHub repository URL (`https://github.com/QuantumDEX/QuantumDEX`) |
| `NEXT_PUBLIC_QNTM_TOKEN_CA` | Live `$QNTM` token CA (`0x0c2E2b03D94958B5ae7e5aa25e6AfF4DecE9Be54`) |
| `DATABASE_URL` | Optional Neon Postgres connection string for persistent RFQ quote storage |

---

## Contributing

Quantum DEX is 100% open source. If you want to help harden on-chain crypto past Q-Day — from gas-golfing `WOTSPlusVerifier.sol` and prototyping XMSS/SPHINCS+ verifiers to expanding Foundry invariants and building market-making tooling — read [`CONTRIBUTING.md`](CONTRIBUTING.md) and browse [open issues](https://github.com/QuantumDEX/QuantumDEX/issues).

---

<p align="center">
  <img src="assets/dither-divider.svg" alt="Quantum DEX 1-bit pixel dither band" width="100%" />
</p>

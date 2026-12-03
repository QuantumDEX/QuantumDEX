import fs from "node:fs";
import path from "node:path";
import {
  type Address,
  type Hex,
  type PublicClient,
  createPublicClient,
  defineChain,
  getAddress,
  http,
  isAddress,
  isHex,
  parseAbiItem,
} from "viem";
import { QUANTUM_QUOTE_VAULT_ABI } from "../src/lib/abi";
import {
  type QuantumQuoteData,
  type SelectableTreeHeight,
  type SerializedWotsKeyset,
  type WotsKeyset,
  type WotsProgressCallback,
  type WotsProof,
  type WotsVerificationResult,
  WOTS_SPEC,
  computePairId,
  computeQuantumQuoteDigest,
  deserializeWotsKeyset,
  generateWotsKeyset,
  generateWotsKeysetAsync,
  serializeWotsKeyset,
  signWotsDigest,
  verifyWotsProof,
} from "../src/lib/wots";
import {
  type SealedQuoteEnvelope,
  type SealedQuotePayload,
  buildPrivateDeskUrl,
  decryptSealedQuote,
  encryptSealedQuote,
  generateSealSecret,
} from "../src/lib/sealedRfq";

export const ELYSIUM_CHAIN_ID = 99901;
export const DEFAULT_ELYSIUM_RPC_URL = "https://rpc.elysium.kinetiq.xyz";
export const DEFAULT_API_BASE_URL = "https://qntmdex.fun";
export const DEFAULT_VAULT_ADDRESS: Address =
  "0x1957f8eA5E6bbcF26d5D06C735CF9231FF4Eb05f";
export const DEFAULT_ROUTER_ADDRESS: Address =
  "0xEd547718Cc99e322fbD777363CeE88a75dD2C06c";
export const DEFAULT_LOCKER_ADDRESS: Address =
  "0x7957B1f782FF19E08dD09463F0e9fD2E7e67d500";

export interface SdkTokenInfo {
  symbol: string;
  name: string;
  address: Address;
  decimals: number;
}

export const ELYSIUM_SDK_TOKENS: Record<string, SdkTokenInfo> = {
  WHYPE: {
    symbol: "WHYPE",
    name: "Wrapped HYPE",
    address: "0xbA876237B0F021A6c6D852d6c26E107997cC5E81",
    decimals: 18,
  },
  USDC: {
    symbol: "USDC",
    name: "USD Coin",
    address: "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65",
    decimals: 6,
  },
  kHYPE: {
    symbol: "kHYPE",
    name: "Kinetiq Staked HYPE",
    address: "0x248888D396A546A69A188f3Deb476964e581E9d0",
    decimals: 18,
  },
  MONTRA: {
    symbol: "MONTRA",
    name: "Montra",
    address: "0x063F7Cc5339f92a5FD7BaF3D22233044FdA1F327",
    decimals: 18,
  },
  QNTM: {
    symbol: "QNTM",
    name: "Quantum Dex",
    address: "0x0c2E2b03D94958B5ae7e5aa25e6AfF4DecE9Be54",
    decimals: 18,
  },
};

export interface MakerKeyset extends WotsKeyset {
  version: 1;
  label: string;
  createdAt: number;
  usedLeaves: number[];
  makerAddress?: Address;
}

export interface MakerKeysetJson extends SerializedWotsKeyset {
  label?: string;
  createdAt?: number;
  makerAddress?: Address;
}

export interface LivePairEntry {
  pairId: Hex;
  baseToken: Address;
  quoteToken: Address;
  baseSymbol: string | null;
  quoteSymbol: string | null;
  baseDecimals: number | null;
  quoteDecimals: number | null;
  creator: Address;
  createdAt: number;
  totalFills: string;
  cumulativeBaseVolume: string;
  cumulativeQuoteVolume: string;
}

export interface LivePairsResponse {
  chainId: number;
  deployed: boolean;
  routerAddress: string;
  pairCount: number;
  pairs: LivePairEntry[];
  tokens: SdkTokenInfo[];
  referencePrices: unknown[];
  rpcError?: string;
}

export interface SignQuoteInput {
  keyset: WotsKeyset;
  leafIndex: number;
  maker: Address;
  keyEpoch?: bigint | number;
  baseToken: Address;
  quoteToken: Address;
  makerSellsBase: boolean;
  baseAmount: bigint;
  quoteAmount: bigint;
  expiry: bigint | number;
  salt?: bigint;
  routerAddress?: Address;
  chainId?: number;
}

export interface PublicQuoteSubmissionPayload {
  routerAddress?: Address;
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
}

export interface SignedQuoteBundle {
  digest: Hex;
  pairId: Hex;
  routerAddress: Address;
  quoteData: QuantumQuoteData;
  proof: WotsProof;
  payload: PublicQuoteSubmissionPayload;
  verification: WotsVerificationResult;
}

export interface PublishPublicQuoteParams extends SignQuoteInput {
  apiBaseUrl?: string;
  dryRun?: boolean;
}

export interface PublishPublicQuoteResult {
  mode: "public";
  dryRun: boolean;
  endpoint: string;
  digest: Hex;
  pairId: Hex;
  leafIndex: number;
  payload: PublicQuoteSubmissionPayload;
  verification: WotsVerificationResult;
  response?: Record<string, unknown>;
}

export interface SealedQuoteSubmissionPayload {
  pairId: Hex;
  baseToken: Address;
  quoteToken: Address;
  commitment: Hex;
  salt: Hex;
  iv: string;
  ciphertext: string;
  expiry: string;
}

export interface PublishSealedQuoteParams extends SignQuoteInput {
  apiBaseUrl?: string;
  appOrigin?: string;
  secret?: string;
  dryRun?: boolean;
}

export interface PublishSealedQuoteResult {
  mode: "sealed";
  dryRun: boolean;
  endpoint: string;
  digest: Hex;
  pairId: Hex;
  leafIndex: number;
  commitment: Hex;
  secret: string;
  deskUrl: string;
  sealedId?: string;
  envelope: SealedQuoteEnvelope;
  payload: SealedQuoteSubmissionPayload;
  sealedPayload: SealedQuotePayload;
  verification: WotsVerificationResult;
  response?: Record<string, unknown>;
}

export interface NextUnusedLeafOptions {
  makerAddress?: Address;
  keyEpoch?: bigint | number;
  localUsedLeaves?: readonly number[];
  fromBlock?: bigint;
}

export interface OnChainLeafUsageSummary {
  nextLeaf: number | null;
  usedBitmap: bigint;
  usedCount: number;
  epoch: bigint | null;
  makerAddress: Address | null;
  onChainRoot: Hex | null;
  active: boolean;
}

function isBytes32Hex(value: string): value is Hex {
  return isHex(value) && value.length === 66;
}

function assertSelectableTreeHeight(treeHeight: number): asserts treeHeight is SelectableTreeHeight {
  if (treeHeight !== 6 && treeHeight !== 7 && treeHeight !== 8) {
    throw new Error(
      `Maker keyset treeHeight must be 6 (64 leaves), 7 (128 leaves), or 8 (256 leaves); got ${treeHeight}`
    );
  }
}

function createElysiumRpcClient(rpcUrl: string): PublicClient {
  const chain = defineChain({
    id: ELYSIUM_CHAIN_ID,
    name: "Elysium",
    nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  return createPublicClient({
    chain,
    transport: http(rpcUrl, { timeout: 15_000 }),
  });
}

/**
 * Generates a fresh WOTS+ Merkle keyset for headless market making.
 * Supports tree heights 6 (64 leaves), 7 (128 leaves), and 8 (256 leaves — uint256 bitmap ceiling).
 */
export function generateMakerKeyset(
  treeHeight: SelectableTreeHeight = 6,
  options: { seedHex?: Hex; label?: string; makerAddress?: Address } = {}
): MakerKeyset {
  assertSelectableTreeHeight(treeHeight);
  const ks = generateWotsKeyset(treeHeight, options.seedHex);
  return {
    ...ks,
    version: 1,
    label: options.label ?? `Quantum Maker SDK Keyset (h=${treeHeight} · ${1 << treeHeight} keys)`,
    createdAt: Date.now(),
    usedLeaves: [],
    ...(options.makerAddress ? { makerAddress: getAddress(options.makerAddress) } : {}),
  };
}

/**
 * Async variant of `generateMakerKeyset` with optional `(done, total)` progress reporting.
 */
export async function generateMakerKeysetAsync(
  treeHeight: SelectableTreeHeight = 6,
  options: {
    seedHex?: Hex;
    label?: string;
    makerAddress?: Address;
    onProgress?: WotsProgressCallback;
    chunkSize?: number;
  } = {}
): Promise<MakerKeyset> {
  assertSelectableTreeHeight(treeHeight);
  const ks = await generateWotsKeysetAsync(treeHeight, {
    seedHex: options.seedHex,
    onProgress: options.onProgress,
    chunkSize: options.chunkSize,
  });
  return {
    ...ks,
    version: 1,
    label: options.label ?? `Quantum Maker SDK Keyset (h=${treeHeight} · ${1 << treeHeight} keys)`,
    createdAt: Date.now(),
    usedLeaves: [],
    ...(options.makerAddress ? { makerAddress: getAddress(options.makerAddress) } : {}),
  };
}

/**
 * Persists a maker keyset to disk in portable JSON format (100% compatible with browser Vault/Locker imports).
 */
export function saveMakerKeyset(filePath: string, keyset: MakerKeyset): string {
  const resolved = path.resolve(filePath);
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, { recursive: true });

  const serialized = serializeWotsKeyset(keyset, keyset.usedLeaves);
  const payload: MakerKeysetJson = {
    ...serialized,
    label: keyset.label,
    createdAt: keyset.createdAt,
    ...(keyset.makerAddress ? { makerAddress: keyset.makerAddress } : {}),
  };

  fs.writeFileSync(resolved, JSON.stringify(payload, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  return resolved;
}

/**
 * Loads and cryptographically validates a maker keyset JSON file from disk.
 * Backward compatible with older 64-leaf browser exports that omit the cached `leaves` array.
 */
export function loadMakerKeyset(filePath: string): MakerKeyset {
  const resolved = path.resolve(filePath);
  const rawText = fs.readFileSync(resolved, "utf8");
  const parsed = JSON.parse(rawText) as Partial<MakerKeysetJson>;

  if (
    typeof parsed.masterSeed !== "string" ||
    typeof parsed.pubSeed !== "string" ||
    typeof parsed.merkleRoot !== "string"
  ) {
    throw new Error(`Invalid maker keyset JSON at ${resolved}`);
  }

  const treeHeight =
    typeof parsed.treeHeight === "number" && Number.isInteger(parsed.treeHeight)
      ? parsed.treeHeight
      : WOTS_SPEC.defaultTreeHeight;

  const hydrated = deserializeWotsKeyset({
    version: 1,
    masterSeed: parsed.masterSeed as Hex,
    pubSeed: parsed.pubSeed as Hex,
    treeHeight,
    merkleRoot: parsed.merkleRoot as Hex,
    leaves: Array.isArray(parsed.leaves) ? (parsed.leaves as Hex[]) : undefined,
    usedLeaves: Array.isArray(parsed.usedLeaves) ? parsed.usedLeaves : [],
  });

  const maxLeaves = 1 << hydrated.treeHeight;
  const usedLeaves = Array.isArray(parsed.usedLeaves)
    ? Array.from(
        new Set(
          parsed.usedLeaves.filter(
            (n): n is number => Number.isInteger(n) && n >= 0 && n < maxLeaves
          )
        )
      ).sort((a, b) => a - b)
    : [];

  return {
    ...hydrated,
    version: 1,
    label:
      typeof parsed.label === "string" && parsed.label.trim().length > 0
        ? parsed.label.trim()
        : `Quantum Maker Keyset (h=${hydrated.treeHeight})`,
    createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : Date.now(),
    usedLeaves,
    ...(typeof parsed.makerAddress === "string" && isAddress(parsed.makerAddress)
      ? { makerAddress: getAddress(parsed.makerAddress) }
      : {}),
  };
}

/**
 * Fetches live registered pairs and token metadata from Quantum DEX `/api/pairs`.
 */
export async function fetchLivePairs(
  apiBaseUrl: string = DEFAULT_API_BASE_URL
): Promise<LivePairsResponse> {
  const cleanBase = apiBaseUrl.replace(/\/+$/, "");
  const res = await fetch(`${cleanBase}/api/pairs`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `Failed to fetch live pairs from ${cleanBase}/api/pairs (HTTP ${res.status}): ${text}`
    );
  }
  return (await res.json()) as LivePairsResponse;
}

/**
 * Builds, signs, and locally verifies a domain-separated WOTS+ quote matching `QuantumDexRouter`.
 */
export function buildSignedQuote(params: SignQuoteInput): SignedQuoteBundle {
  const chainId = params.chainId ?? ELYSIUM_CHAIN_ID;
  const routerAddress = getAddress(params.routerAddress ?? DEFAULT_ROUTER_ADDRESS);
  const maker = getAddress(params.maker);
  const baseToken = getAddress(params.baseToken);
  const quoteToken = getAddress(params.quoteToken);

  if (baseToken.toLowerCase() === quoteToken.toLowerCase()) {
    throw new Error("baseToken and quoteToken must be distinct addresses");
  }
  if (params.baseAmount <= 0n || params.quoteAmount <= 0n) {
    throw new Error("baseAmount and quoteAmount must be positive");
  }

  const keyEpoch = BigInt(params.keyEpoch ?? 1n);
  const expiry = BigInt(params.expiry);
  const salt =
    params.salt ??
    (BigInt(Date.now()) * 1000n + BigInt(params.leafIndex));

  const quoteData: QuantumQuoteData = {
    maker,
    keyEpoch,
    baseToken,
    quoteToken,
    makerSellsBase: params.makerSellsBase,
    baseAmount: params.baseAmount,
    quoteAmount: params.quoteAmount,
    expiry,
    salt,
  };

  const digest = computeQuantumQuoteDigest(chainId, routerAddress, quoteData);
  const pairId = computePairId(baseToken, quoteToken);
  const proof = signWotsDigest(params.keyset, params.leafIndex, digest);
  const verification = verifyWotsProof(
    digest,
    params.keyset.pubSeed,
    params.keyset.merkleRoot,
    proof
  );

  if (!verification.valid) {
    throw new Error(
      `Local WOTS+ signature verification failed for leaf #${params.leafIndex}`
    );
  }

  const payload: PublicQuoteSubmissionPayload = {
    routerAddress,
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
    pubSeed: params.keyset.pubSeed,
    expectedRoot: params.keyset.merkleRoot,
  };

  return {
    digest,
    pairId,
    routerAddress,
    quoteData,
    proof,
    payload,
    verification,
  };
}

/**
 * Signs a real WOTS+ quote matching `QuantumDexRouter` and posts it to `/api/quotes`
 * (or returns the locally verified payload without network calls when `dryRun: true`).
 */
export async function signAndPublishPublicQuote(
  params: PublishPublicQuoteParams
): Promise<PublishPublicQuoteResult> {
  const apiBase = (params.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(/\/+$/, "");
  const endpoint = `${apiBase}/api/quotes`;
  const signed = buildSignedQuote(params);

  if (params.dryRun) {
    return {
      mode: "public",
      dryRun: true,
      endpoint,
      digest: signed.digest,
      pairId: signed.pairId,
      leafIndex: signed.proof.leafIndex,
      payload: signed.payload,
      verification: signed.verification,
    };
  }

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(signed.payload),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(
      typeof json.error === "string"
        ? `Public quote rejected (${res.status}): ${json.error}`
        : `Public quote rejected with HTTP ${res.status}`
    );
  }

  return {
    mode: "public",
    dryRun: false,
    endpoint,
    digest: signed.digest,
    pairId: signed.pairId,
    leafIndex: signed.proof.leafIndex,
    payload: signed.payload,
    verification: signed.verification,
    response: json,
  };
}

/**
 * Signs a real WOTS+ quote, seals it client-side with `encryptSealedQuote` (AES-256-GCM + Keccak256
 * commitment), verifies round-trip decryption locally, posts the opaque ciphertext to `/api/sealed-quotes`,
 * and returns the private `#key=` desk URL.
 */
export async function signAndPublishSealedQuote(
  params: PublishSealedQuoteParams
): Promise<PublishSealedQuoteResult> {
  const apiBase = (params.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(/\/+$/, "");
  const appOrigin = (params.appOrigin ?? apiBase).replace(/\/+$/, "");
  const endpoint = `${apiBase}/api/sealed-quotes`;

  const signed = buildSignedQuote(params);
  const secret = params.secret ?? generateSealSecret();

  const sealedPayload: SealedQuotePayload = {
    version: 1,
    digest: signed.digest,
    pairId: signed.pairId,
    routerAddress: signed.routerAddress,
    quote: signed.payload.quote,
    proof: signed.payload.proof,
    pubSeed: signed.payload.pubSeed,
    expectedRoot: signed.payload.expectedRoot,
  };

  const envelope = await encryptSealedQuote(sealedPayload, secret);

  // Local round-trip verification before publishing or returning dry-run output
  const decrypted = await decryptSealedQuote(envelope, secret);
  const decryptedWotsCheck = verifyWotsProof(
    decrypted.digest,
    decrypted.pubSeed,
    decrypted.expectedRoot,
    decrypted.proof
  );
  if (!decryptedWotsCheck.valid) {
    throw new Error("Sealed quote local decryption WOTS+ verification failed");
  }

  // Privacy invariant: server receives ONLY opaque ciphertext + commitment + pair metadata
  const payload: SealedQuoteSubmissionPayload = {
    pairId: signed.pairId,
    baseToken: signed.quoteData.baseToken,
    quoteToken: signed.quoteData.quoteToken,
    commitment: envelope.commitment,
    salt: envelope.salt,
    iv: envelope.iv,
    ciphertext: envelope.ciphertext,
    expiry: signed.quoteData.expiry.toString(),
  };

  if (params.dryRun) {
    const previewId = `sq_dryrun_${envelope.commitment.slice(2, 14)}`;
    return {
      mode: "sealed",
      dryRun: true,
      endpoint,
      digest: signed.digest,
      pairId: signed.pairId,
      leafIndex: signed.proof.leafIndex,
      commitment: envelope.commitment,
      secret,
      deskUrl: buildPrivateDeskUrl(previewId, secret, appOrigin),
      sealedId: previewId,
      envelope,
      payload,
      sealedPayload,
      verification: decryptedWotsCheck,
    };
  }

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as {
    error?: string;
    sealedQuote?: { id?: string };
    [key: string]: unknown;
  };
  if (!res.ok || !json.sealedQuote?.id) {
    throw new Error(
      typeof json.error === "string"
        ? `Sealed quote rejected (${res.status}): ${json.error}`
        : `Sealed quote rejected with HTTP ${res.status}`
    );
  }

  const sealedId = json.sealedQuote.id;
  const deskUrl = buildPrivateDeskUrl(sealedId, secret, appOrigin);

  return {
    mode: "sealed",
    dryRun: false,
    endpoint,
    digest: signed.digest,
    pairId: signed.pairId,
    leafIndex: signed.proof.leafIndex,
    commitment: envelope.commitment,
    secret,
    deskUrl,
    sealedId,
    envelope,
    payload,
    sealedPayload,
    verification: decryptedWotsCheck,
    response: json,
  };
}

const KEYSET_REGISTERED_EVENT = parseAbiItem(
  "event KeysetRegistered(address indexed account, uint256 indexed epoch, bytes32 merkleRoot, bytes32 pubSeed, uint8 treeHeight)"
);
const KEYSET_ROTATED_EVENT = parseAbiItem(
  "event KeysetRotated(address indexed account, uint256 indexed newEpoch, bytes32 newMerkleRoot, bytes32 newPubSeed, uint8 newTreeHeight, uint32 consumedLeafIndex)"
);

async function resolveAccountForMerkleRoot(
  client: PublicClient,
  vaultAddress: Address,
  makerRoot: Hex,
  fromBlock?: bigint
): Promise<{ account: Address; epoch: bigint } | null> {
  const latest = await client.getBlockNumber();
  const startBlock = fromBlock ?? (latest > 500_000n ? latest - 500_000n : 0n);

  const [regLogs, rotLogs] = await Promise.all([
    client.getLogs({
      address: vaultAddress,
      event: KEYSET_REGISTERED_EVENT,
      fromBlock: startBlock,
      toBlock: latest,
    }),
    client.getLogs({
      address: vaultAddress,
      event: KEYSET_ROTATED_EVENT,
      fromBlock: startBlock,
      toBlock: latest,
    }),
  ]);

  const target = makerRoot.toLowerCase();
  let match: { account: Address; epoch: bigint; blockNumber: bigint } | null = null;

  for (const log of regLogs) {
    if (log.args.merkleRoot?.toLowerCase() === target && log.args.account && log.args.epoch !== undefined) {
      const bn = log.blockNumber ?? 0n;
      if (!match || bn >= match.blockNumber) {
        match = { account: log.args.account, epoch: log.args.epoch, blockNumber: bn };
      }
    }
  }
  for (const log of rotLogs) {
    if (log.args.newMerkleRoot?.toLowerCase() === target && log.args.account && log.args.newEpoch !== undefined) {
      const bn = log.blockNumber ?? 0n;
      if (!match || bn >= match.blockNumber) {
        match = { account: log.args.account, epoch: log.args.newEpoch, blockNumber: bn };
      }
    }
  }

  return match ? { account: match.account, epoch: match.epoch } : null;
}

/**
 * Reads on-chain `usedLeafBitmap` + `isLeafUsed` from `QuantumQuoteVault` to return full
 * leaf usage telemetry and the next safe unused WOTS+ leaf index.
 */
export async function inspectOnChainLeafUsage(
  rpcUrl: string,
  vaultAddress: Address,
  makerRoot: Hex | Address,
  totalLeaves: number,
  options: NextUnusedLeafOptions = {}
): Promise<OnChainLeafUsageSummary> {
  const maxLeaves = Math.min(256, Math.max(0, Math.floor(totalLeaves)));
  const localUsed = new Set(options.localUsedLeaves ?? []);
  const client = createElysiumRpcClient(rpcUrl);
  const vault = getAddress(vaultAddress);

  let makerAddress: Address | null = options.makerAddress
    ? getAddress(options.makerAddress)
    : isAddress(makerRoot)
    ? getAddress(makerRoot)
    : null;
  let resolvedEpoch: bigint | null =
    options.keyEpoch !== undefined ? BigInt(options.keyEpoch) : null;

  if (!makerAddress && isBytes32Hex(makerRoot)) {
    const discovered = await resolveAccountForMerkleRoot(
      client,
      vault,
      makerRoot,
      options.fromBlock
    );
    if (discovered) {
      makerAddress = discovered.account;
      if (resolvedEpoch === null) {
        resolvedEpoch = discovered.epoch;
      }
    }
  }

  if (!makerAddress) {
    let nextLeaf: number | null = null;
    for (let i = 0; i < maxLeaves; i++) {
      if (!localUsed.has(i)) {
        nextLeaf = i;
        break;
      }
    }
    return {
      nextLeaf,
      usedBitmap: 0n,
      usedCount: 0,
      epoch: resolvedEpoch,
      makerAddress: null,
      onChainRoot: null,
      active: false,
    };
  }

  const keyset = await client.readContract({
    address: vault,
    abi: QUANTUM_QUOTE_VAULT_ABI,
    functionName: "keysets",
    args: [makerAddress],
  });

  const [onChainRoot, , , usedCountRaw, onChainEpoch, active] = keyset;
  const epochToRead = resolvedEpoch ?? onChainEpoch;

  if (
    active &&
    isBytes32Hex(makerRoot) &&
    epochToRead === onChainEpoch &&
    onChainRoot.toLowerCase() !== makerRoot.toLowerCase()
  ) {
    throw new Error(
      `On-chain Merkle root (${onChainRoot}) for ${makerAddress} at epoch ${onChainEpoch} does not match local makerRoot (${makerRoot})`
    );
  }

  const bitmap = await client.readContract({
    address: vault,
    abi: QUANTUM_QUOTE_VAULT_ABI,
    functionName: "usedLeafBitmap",
    args: [makerAddress, epochToRead],
  });

  let nextLeaf: number | null = null;
  for (let i = 0; i < maxLeaves; i++) {
    const bitUsed = (bitmap & (1n << BigInt(i))) !== 0n;
    if (bitUsed || localUsed.has(i)) continue;

    // Cross-check with vault's isLeafUsed() view before returning candidate
    const usedOnChain = await client.readContract({
      address: vault,
      abi: QUANTUM_QUOTE_VAULT_ABI,
      functionName: "isLeafUsed",
      args: [makerAddress, epochToRead, i],
    });
    if (!usedOnChain) {
      nextLeaf = i;
      break;
    }
  }

  return {
    nextLeaf,
    usedBitmap: bitmap,
    usedCount: Number(usedCountRaw),
    epoch: epochToRead,
    makerAddress,
    onChainRoot: active ? onChainRoot : null,
    active,
  };
}

/**
 * Reads on-chain `usedLeafBitmap` & `isLeafUsed` on `QuantumQuoteVault` so a quoting bot
 * never double-spends a WOTS+ leaf. Returns the lowest unused leaf index in `[0, totalLeaves - 1]`
 * or `null` if all leaves in the keyset are exhausted.
 */
export async function getNextUnusedLeaf(
  rpcUrl: string,
  vaultAddress: Address,
  makerRoot: Hex | Address,
  totalLeaves: number,
  options: NextUnusedLeafOptions = {}
): Promise<number | null> {
  const summary = await inspectOnChainLeafUsage(
    rpcUrl,
    vaultAddress,
    makerRoot,
    totalLeaves,
    options
  );
  return summary.nextLeaf;
}

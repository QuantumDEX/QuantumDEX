import {
  type Address,
  type Hex,
  concatHex,
  encodeAbiParameters,
  encodePacked,
  isHex,
  keccak256,
  parseAbiParameters,
  toHex,
} from "viem";

export const WOTS_SPEC = {
  hash: "keccak256",
  winternitzW: 16,
  maxStep: 15,
  len1: 64,
  len2: 3,
  chains: 67,
  defaultTreeHeight: 6,
  minTreeHeight: 4,
  maxTreeHeight: 8,
} as const;

export const ZERO_BYTES32: Hex =
  "0x0000000000000000000000000000000000000000000000000000000000000000";

export const QUANTUM_VAULT_WITHDRAW_DOMAIN = "QUANTUM_VAULT_WITHDRAW_V1";
export const QUANTUM_VAULT_ROTATE_DOMAIN = "QUANTUM_VAULT_ROTATE_V1";
export const QUANTUM_DEX_QUOTE_DOMAIN = "QUANTUM_DEX_QUOTE_V1";
export const QUANTUM_DEX_CANCEL_DOMAIN = "QUANTUM_DEX_CANCEL_V1";
export const QUANTUM_LOCKER_UNLOCK_DOMAIN = "QUANTUM_LOCKER_UNLOCK_V1";
export const QUANTUM_LOCKER_EXTEND_DOMAIN = "QUANTUM_LOCKER_EXTEND_V1";
export const QUANTUM_LOCKER_ROTATE_DOMAIN = "QUANTUM_LOCKER_ROTATE_V1";

export interface WotsProof {
  leafIndex: number;
  signature: readonly Hex[];
  merklePath: readonly Hex[];
}

export interface WotsKeyset {
  masterSeed: Hex;
  pubSeed: Hex;
  treeHeight: number;
  merkleRoot: Hex;
  leaves: readonly Hex[];
  levels: readonly (readonly Hex[])[];
}

export interface WotsVerificationResult {
  valid: boolean;
  reconstructedRoot: Hex;
  chainsChecked: number;
  treeDepth: number;
}

export interface VaultWithdrawDigestParams {
  chainId: bigint | number;
  vaultAddress: Address;
  account: Address;
  epoch: bigint | number;
  token: Address;
  amount: bigint;
  recipient: Address;
  deadline: bigint | number;
  unwrapHype: boolean;
}

export interface VaultRotateDigestParams {
  chainId: bigint | number;
  vaultAddress: Address;
  account: Address;
  epoch: bigint | number;
  newMerkleRoot: Hex;
  newPubSeed: Hex;
  newTreeHeight: number;
  deadline: bigint | number;
}

export interface QuantumQuoteData {
  maker: Address;
  keyEpoch: bigint;
  baseToken: Address;
  quoteToken: Address;
  makerSellsBase: boolean;
  baseAmount: bigint;
  quoteAmount: bigint;
  expiry: bigint;
  salt: bigint;
}

export interface LockerUnlockDigestParams {
  chainId: bigint | number;
  lockerAddress: Address;
  lockId: bigint | number;
  token: Address;
  recipient: Address;
  amount: bigint;
  leafIndex: bigint | number;
}

export interface LockerExtendDigestParams {
  chainId: bigint | number;
  lockerAddress: Address;
  lockId: bigint | number;
  newUnlockTime: bigint | number;
  leafIndex: bigint | number;
}

export interface LockerRotateDigestParams {
  chainId: bigint | number;
  lockerAddress: Address;
  lockId: bigint | number;
  newMerkleRoot: Hex;
  newPubSeed: Hex;
  newTreeHeight: number;
  leafIndex: bigint | number;
}

function assertBytes32(value: string, label: string): asserts value is Hex {
  if (!isHex(value) || value.length !== 66) {
    throw new Error(`${label} must be a 32-byte hex string`);
  }
}

export function derivePubSeed(masterSeed: Hex): Hex {
  assertBytes32(masterSeed, "masterSeed");
  return keccak256(
    encodePacked(["string", "bytes32"], ["QUANTUM_WOTS_PUBSEED_V1", masterSeed])
  );
}

export function deriveSecretChain(
  masterSeed: Hex,
  leafIndex: number,
  chainIdx: number
): Hex {
  return keccak256(
    encodePacked(
      ["string", "bytes32", "uint32", "uint16"],
      ["QUANTUM_WOTS_SK_V1", masterSeed, leafIndex, chainIdx]
    )
  );
}

/**
 * Deterministic domain-separated WOTS+ chain step hash.
 * Exact byte layout: pubSeed(32) || leafIndex(4) || chainIdx(2) || step(1) || x(32) = 71 bytes.
 */
export function chainStep(
  pubSeed: Hex,
  leafIndex: number,
  chainIdx: number,
  step: number,
  x: Hex
): Hex {
  return keccak256(
    encodePacked(
      ["bytes32", "uint32", "uint16", "uint8", "bytes32"],
      [pubSeed, leafIndex, chainIdx, step, x]
    )
  );
}

export function hashLeaf(publicKeyEndpoints: readonly Hex[]): Hex {
  if (publicKeyEndpoints.length !== WOTS_SPEC.chains) {
    throw new Error(`Expected ${WOTS_SPEC.chains} public key endpoints`);
  }
  return keccak256(concatHex(["0x00", ...publicKeyEndpoints]));
}

export function hashMerkleNode(left: Hex, right: Hex): Hex {
  return keccak256(
    encodePacked(["bytes1", "bytes32", "bytes32"], ["0x01", left, right])
  );
}

/**
 * Extracts 64 big-endian message nibbles + 3 big-endian checksum nibbles from a 32-byte digest.
 */
export function digestToNibbles(digest: Hex): number[] {
  assertBytes32(digest, "digest");
  const nibbles: number[] = new Array(WOTS_SPEC.chains);
  let csum = 0;

  for (let i = 0; i < 32; i++) {
    const byteHex = digest.slice(2 + i * 2, 4 + i * 2);
    const b = parseInt(byteHex, 16);
    const hi = (b >> 4) & 0x0f;
    const lo = b & 0x0f;
    nibbles[i * 2] = hi;
    nibbles[i * 2 + 1] = lo;
    csum += WOTS_SPEC.maxStep - hi + (WOTS_SPEC.maxStep - lo);
  }

  nibbles[64] = (csum >> 8) & 0x0f;
  nibbles[65] = (csum >> 4) & 0x0f;
  nibbles[66] = csum & 0x0f;

  return nibbles;
}

function randomBytes32(): Hex {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return toHex(bytes);
}

/**
 * Generates a WOTS+ Merkle keyset of height `treeHeight` (default 6 -> 64 one-time signatures).
 */
export function generateWotsKeyset(
  treeHeight: number = WOTS_SPEC.defaultTreeHeight,
  seedHex?: Hex
): WotsKeyset {
  if (
    !Number.isInteger(treeHeight) ||
    treeHeight < WOTS_SPEC.minTreeHeight ||
    treeHeight > WOTS_SPEC.maxTreeHeight
  ) {
    throw new Error(
      `treeHeight must be an integer between ${WOTS_SPEC.minTreeHeight} and ${WOTS_SPEC.maxTreeHeight}`
    );
  }

  const masterSeed: Hex = seedHex ?? randomBytes32();
  assertBytes32(masterSeed, "seedHex");

  const pubSeed = derivePubSeed(masterSeed);
  const numLeaves = 1 << treeHeight;
  const leaves: Hex[] = new Array(numLeaves);

  for (let leaf = 0; leaf < numLeaves; leaf++) {
    const pk: Hex[] = new Array(WOTS_SPEC.chains);
    for (let c = 0; c < WOTS_SPEC.chains; c++) {
      let h = deriveSecretChain(masterSeed, leaf, c);
      for (let step = 0; step < WOTS_SPEC.maxStep; step++) {
        h = chainStep(pubSeed, leaf, c, step, h);
      }
      pk[c] = h;
    }
    leaves[leaf] = hashLeaf(pk);
  }

  const levels: Hex[][] = [leaves];
  let currentLevel = leaves;
  for (let lv = 0; lv < treeHeight; lv++) {
    const nextLen = currentLevel.length >> 1;
    const nextLevel: Hex[] = new Array(nextLen);
    for (let i = 0; i < nextLen; i++) {
      nextLevel[i] = hashMerkleNode(currentLevel[i * 2], currentLevel[i * 2 + 1]);
    }
    levels.push(nextLevel);
    currentLevel = nextLevel;
  }

  return {
    masterSeed,
    pubSeed,
    treeHeight,
    merkleRoot: currentLevel[0],
    leaves,
    levels,
  };
}

/**
 * Produces a WOTS+ Merkle signature proof for `digest` using one-time leaf `leafIndex`.
 */
export function signWotsDigest(
  keyset: WotsKeyset,
  leafIndex: number,
  digest: Hex
): WotsProof {
  assertBytes32(digest, "digest");
  const maxLeaves = 1 << keyset.treeHeight;
  if (!Number.isInteger(leafIndex) || leafIndex < 0 || leafIndex >= maxLeaves) {
    throw new Error(`leafIndex ${leafIndex} out of range [0, ${maxLeaves - 1}]`);
  }

  const nibbles = digestToNibbles(digest);
  const signature: Hex[] = new Array(WOTS_SPEC.chains);

  for (let c = 0; c < WOTS_SPEC.chains; c++) {
    let h = deriveSecretChain(keyset.masterSeed, leafIndex, c);
    const d = nibbles[c];
    for (let step = 0; step < d; step++) {
      h = chainStep(keyset.pubSeed, leafIndex, c, step, h);
    }
    signature[c] = h;
  }

  const merklePath: Hex[] = new Array(keyset.treeHeight);
  let idx = leafIndex;
  for (let lv = 0; lv < keyset.treeHeight; lv++) {
    const levelNodes = keyset.levels[lv];
    const siblingIdx = (idx & 1) === 0 ? idx + 1 : idx - 1;
    merklePath[lv] = levelNodes[siblingIdx];
    idx >>= 1;
  }

  return {
    leafIndex,
    signature,
    merklePath,
  };
}

/**
 * Reconstructs the Merkle root from a digest, pubSeed, and WOTS+ proof.
 */
export function computeWotsRoot(
  digest: Hex,
  pubSeed: Hex,
  proof: WotsProof
): Hex {
  assertBytes32(digest, "digest");
  assertBytes32(pubSeed, "pubSeed");

  const pathLen = proof.merklePath.length;
  if (
    !Number.isInteger(proof.leafIndex) ||
    proof.leafIndex < 0 ||
    pathLen > 31 ||
    proof.leafIndex >= 1 << pathLen
  ) {
    return ZERO_BYTES32;
  }
  if (proof.signature.length !== WOTS_SPEC.chains) {
    return ZERO_BYTES32;
  }

  const nibbles = digestToNibbles(digest);
  const pk: Hex[] = new Array(WOTS_SPEC.chains);

  for (let c = 0; c < WOTS_SPEC.chains; c++) {
    const sigItem = proof.signature[c];
    if (!isHex(sigItem) || sigItem.length !== 66) {
      return ZERO_BYTES32;
    }
    let h: Hex = sigItem;
    for (let step = nibbles[c]; step < WOTS_SPEC.maxStep; step++) {
      h = chainStep(pubSeed, proof.leafIndex, c, step, h);
    }
    pk[c] = h;
  }

  let node = hashLeaf(pk);
  for (let level = 0; level < pathLen; level++) {
    const sibling = proof.merklePath[level];
    if (!isHex(sibling) || sibling.length !== 66) {
      return ZERO_BYTES32;
    }
    if (((proof.leafIndex >> level) & 1) === 0) {
      node = hashMerkleNode(node, sibling);
    } else {
      node = hashMerkleNode(sibling, node);
    }
  }

  return node;
}

/**
 * Verifies a WOTS+ Merkle signature proof against `expectedRoot`.
 */
export function verifyWotsProof(
  digest: Hex,
  pubSeed: Hex,
  expectedRoot: Hex,
  proof: WotsProof
): WotsVerificationResult {
  const treeDepth = proof.merklePath.length;
  if (
    !isHex(digest) ||
    digest.length !== 66 ||
    !isHex(pubSeed) ||
    pubSeed.length !== 66 ||
    !isHex(expectedRoot) ||
    expectedRoot.length !== 66 ||
    expectedRoot.toLowerCase() === ZERO_BYTES32
  ) {
    return {
      valid: false,
      reconstructedRoot: ZERO_BYTES32,
      chainsChecked: WOTS_SPEC.chains,
      treeDepth,
    };
  }

  const reconstructedRoot = computeWotsRoot(digest, pubSeed, proof);
  const valid =
    reconstructedRoot.toLowerCase() !== ZERO_BYTES32 &&
    reconstructedRoot.toLowerCase() === expectedRoot.toLowerCase();

  return {
    valid,
    reconstructedRoot,
    chainsChecked: WOTS_SPEC.chains,
    treeDepth,
  };
}

export function computePairId(baseToken: Address, quoteToken: Address): Hex {
  return keccak256(
    encodeAbiParameters(parseAbiParameters("address, address"), [
      baseToken,
      quoteToken,
    ])
  );
}

export function computeVaultWithdrawDigest(params: VaultWithdrawDigestParams): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters(
        "uint256, address, string, address, uint256, address, uint256, address, uint256, bool"
      ),
      [
        BigInt(params.chainId),
        params.vaultAddress,
        QUANTUM_VAULT_WITHDRAW_DOMAIN,
        params.account,
        BigInt(params.epoch),
        params.token,
        params.amount,
        params.recipient,
        BigInt(params.deadline),
        params.unwrapHype,
      ]
    )
  );
}

export function computeVaultRotateDigest(params: VaultRotateDigestParams): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters(
        "uint256, address, string, address, uint256, bytes32, bytes32, uint8, uint256"
      ),
      [
        BigInt(params.chainId),
        params.vaultAddress,
        QUANTUM_VAULT_ROTATE_DOMAIN,
        params.account,
        BigInt(params.epoch),
        params.newMerkleRoot,
        params.newPubSeed,
        params.newTreeHeight,
        BigInt(params.deadline),
      ]
    )
  );
}

export function computeQuantumQuoteDigest(
  chainId: bigint | number,
  routerAddress: Address,
  q: QuantumQuoteData
): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters(
        "uint256, address, string, address, uint256, address, address, bool, uint256, uint256, uint256, uint256"
      ),
      [
        BigInt(chainId),
        routerAddress,
        QUANTUM_DEX_QUOTE_DOMAIN,
        q.maker,
        q.keyEpoch,
        q.baseToken,
        q.quoteToken,
        q.makerSellsBase,
        q.baseAmount,
        q.quoteAmount,
        q.expiry,
        q.salt,
      ]
    )
  );
}

export function computeQuantumCancelDigest(
  chainId: bigint | number,
  routerAddress: Address,
  q: QuantumQuoteData
): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters(
        "uint256, address, string, address, uint256, address, address, bool, uint256, uint256, uint256, uint256"
      ),
      [
        BigInt(chainId),
        routerAddress,
        QUANTUM_DEX_CANCEL_DOMAIN,
        q.maker,
        q.keyEpoch,
        q.baseToken,
        q.quoteToken,
        q.makerSellsBase,
        q.baseAmount,
        q.quoteAmount,
        q.expiry,
        q.salt,
      ]
    )
  );
}

/**
 * Computes the domain-separated digest for `QuantumTokenLocker.withdrawWithWOTS`.
 * Exact 1:1 parity with `QuantumTokenLocker.unlockDigest(...)`.
 */
export function computeLockerUnlockDigest(
  params: LockerUnlockDigestParams
): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters(
        "string, uint256, address, uint256, address, address, uint256, uint256"
      ),
      [
        QUANTUM_LOCKER_UNLOCK_DOMAIN,
        BigInt(params.chainId),
        params.lockerAddress,
        BigInt(params.lockId),
        params.token,
        params.recipient,
        params.amount,
        BigInt(params.leafIndex),
      ]
    )
  );
}

/**
 * Computes the domain-separated digest for `QuantumTokenLocker.extendUnlockWithWOTS`.
 * Exact 1:1 parity with `QuantumTokenLocker.extendDigest(...)`.
 */
export function computeLockerExtendDigest(
  params: LockerExtendDigestParams
): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters("string, uint256, address, uint256, uint64, uint256"),
      [
        QUANTUM_LOCKER_EXTEND_DOMAIN,
        BigInt(params.chainId),
        params.lockerAddress,
        BigInt(params.lockId),
        BigInt(params.newUnlockTime),
        BigInt(params.leafIndex),
      ]
    )
  );
}

/**
 * Computes the domain-separated digest for `QuantumTokenLocker.rotateKeysetWithWOTS`.
 * Exact 1:1 parity with `QuantumTokenLocker.rotateDigest(...)`.
 */
export function computeLockerRotateDigest(
  params: LockerRotateDigestParams
): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters(
        "string, uint256, address, uint256, bytes32, bytes32, uint8, uint256"
      ),
      [
        QUANTUM_LOCKER_ROTATE_DOMAIN,
        BigInt(params.chainId),
        params.lockerAddress,
        BigInt(params.lockId),
        params.newMerkleRoot,
        params.newPubSeed,
        params.newTreeHeight,
        BigInt(params.leafIndex),
      ]
    )
  );
}

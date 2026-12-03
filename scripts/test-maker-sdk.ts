import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getAddress, keccak256, toBytes, type Hex } from "viem";
import {
  WOTS_SPEC,
  computeQuantumQuoteDigest,
  deserializeWotsKeyset,
  generateWotsKeyset,
  generateWotsKeysetAsync,
  serializeWotsKeyset,
  signWotsDigest,
  verifyWotsProof,
  type SelectableTreeHeight,
} from "../src/lib/wots";
import {
  decryptSealedQuote,
  parseSealSecretFromHash,
} from "../src/lib/sealedRfq";
import { normalizeImportedKeysetRecord } from "../src/lib/keysetStorage";
import {
  DEFAULT_ROUTER_ADDRESS,
  ELYSIUM_CHAIN_ID,
  ELYSIUM_SDK_TOKENS,
  generateMakerKeyset,
  loadMakerKeyset,
  saveMakerKeyset,
  signAndPublishPublicQuote,
  signAndPublishSealedQuote,
} from "../sdk/quantumMakerSdk";

async function testTreeDepthParity(height: SelectableTreeHeight) {
  const expectedLeaves = 1 << height;
  const seed = keccak256(toBytes(`QUANTUM_DEX_SDK_DEPTH_TEST_H${height}_V1`));

  // 1. Sync generation
  const syncKeyset = generateWotsKeyset(height, seed);
  assert.equal(syncKeyset.treeHeight, height);
  assert.equal(syncKeyset.leaves.length, expectedLeaves);
  assert.equal(syncKeyset.levels.length, height + 1);
  assert.equal(syncKeyset.levels[height].length, 1);
  assert.equal(syncKeyset.levels[height][0], syncKeyset.merkleRoot);

  // 2. Async generation with progress callback must produce byte-for-byte identical root
  const progressEvents: Array<{ done: number; total: number }> = [];
  const asyncKeyset = await generateWotsKeysetAsync(height, {
    seedHex: seed,
    chunkSize: 16,
    onProgress: (done, total) => progressEvents.push({ done, total }),
  });

  assert.equal(asyncKeyset.merkleRoot, syncKeyset.merkleRoot, `h=${height} async/sync root mismatch`);
  assert.equal(asyncKeyset.pubSeed, syncKeyset.pubSeed, `h=${height} async/sync pubSeed mismatch`);
  assert.deepEqual(asyncKeyset.leaves, syncKeyset.leaves, `h=${height} async/sync leaves mismatch`);
  assert.ok(progressEvents.length >= 2, `h=${height} must emit progress updates`);
  assert.equal(progressEvents[0].done, 0);
  assert.equal(progressEvents[progressEvents.length - 1].done, expectedLeaves);
  assert.equal(progressEvents[progressEvents.length - 1].total, expectedLeaves);

  // 3. Serialization & instant deserialization round-trip
  const serialized = serializeWotsKeyset(asyncKeyset, [0, expectedLeaves - 1]);
  const deserialized = deserializeWotsKeyset(serialized);
  assert.equal(deserialized.merkleRoot, syncKeyset.merkleRoot);
  assert.equal(deserialized.leaves.length, expectedLeaves);

  // 4. Sign & verify first, middle, and highest leaf (e.g. leaf 255 for height 8)
  const testLeafIndices = [0, Math.floor(expectedLeaves / 2), expectedLeaves - 1];
  for (const leafIndex of testLeafIndices) {
    const digest = keccak256(toBytes(`DIGEST_H${height}_LEAF_${leafIndex}`));
    const proof = signWotsDigest(deserialized, leafIndex, digest);
    assert.equal(proof.signature.length, WOTS_SPEC.chains);
    assert.equal(proof.merklePath.length, height);

    const check = verifyWotsProof(digest, deserialized.pubSeed, deserialized.merkleRoot, proof);
    assert.equal(check.valid, true, `h=${height} leaf=${leafIndex} proof must verify`);
    assert.equal(check.reconstructedRoot, deserialized.merkleRoot);
    assert.equal(check.treeDepth, height);

    // Negative tamper check
    const badDigest = keccak256(toBytes(`TAMPERED_H${height}_LEAF_${leafIndex}`));
    const badCheck = verifyWotsProof(badDigest, deserialized.pubSeed, deserialized.merkleRoot, proof);
    assert.equal(badCheck.valid, false, `h=${height} leaf=${leafIndex} tampered digest must fail`);
  }

  return syncKeyset;
}

async function main() {
  console.log("Running Quantum DEX Deeper Keysets (64/128/256) & Maker SDK tests...");

  // 1. Test Height 6 (64), Height 7 (128), Height 8 (256 — uint256 bitmap max)
  const ks6 = await testTreeDepthParity(6);
  const ks7 = await testTreeDepthParity(7);
  const ks8 = await testTreeDepthParity(8);

  // 2. Verify legacy 64-leaf JSON import backward compatibility (without `leaves` field)
  const legacy64Json = {
    version: 1,
    label: "Legacy 64-leaf Browser Backup",
    createdAt: 1730000000000,
    masterSeed: ks6.masterSeed,
    pubSeed: ks6.pubSeed,
    treeHeight: 6,
    merkleRoot: ks6.merkleRoot,
    usedLeaves: [0, 1, 2],
  };
  const importedLegacy = normalizeImportedKeysetRecord(legacy64Json);
  assert.equal(importedLegacy.treeHeight, 6);
  assert.equal(importedLegacy.merkleRoot, ks6.merkleRoot);
  assert.equal(importedLegacy.leaves?.length, 64);
  assert.deepEqual(importedLegacy.usedLeaves, [0, 1, 2]);

  // 3. Test SDK generateMakerKeyset / saveMakerKeyset / loadMakerKeyset on a 256-leaf keyset
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qntm-maker-sdk-test-"));
  const keysetFile = path.join(tmpDir, "desk-256-keyset.json");
  const legacyFile = path.join(tmpDir, "legacy-64-keyset.json");
  const makerAddress = getAddress("0x00000000000000000000000000000000000a11ce");

  try {
    const makerKs256 = generateMakerKeyset(8, {
      seedHex: ks8.masterSeed,
      makerAddress,
    });
    assert.equal(makerKs256.merkleRoot, ks8.merkleRoot);
    assert.equal(makerKs256.leaves.length, 256);

    saveMakerKeyset(keysetFile, makerKs256);
    const reloaded256 = loadMakerKeyset(keysetFile);
    assert.equal(reloaded256.merkleRoot, ks8.merkleRoot);
    assert.equal(reloaded256.treeHeight, 8);
    assert.equal(reloaded256.leaves.length, 256);
    assert.equal(reloaded256.makerAddress, makerAddress);

    // Also test loadMakerKeyset with legacy 64-leaf JSON (no `leaves` field)
    fs.writeFileSync(legacyFile, JSON.stringify(legacy64Json), "utf8");
    const reloadedLegacy64 = loadMakerKeyset(legacyFile);
    assert.equal(reloadedLegacy64.merkleRoot, ks6.merkleRoot);
    assert.equal(reloadedLegacy64.treeHeight, 6);
    assert.equal(reloadedLegacy64.leaves.length, 64);

    // 4. Headless SDK dry-run quote generation: PUBLIC mode (leaf #255 of 256-key tree!)
    const expiry = BigInt(Math.floor(Date.now() / 1000) + 600);
    const pubRes = await signAndPublishPublicQuote({
      keyset: reloaded256,
      leafIndex: 255,
      maker: makerAddress,
      keyEpoch: 1n,
      baseToken: ELYSIUM_SDK_TOKENS.QNTM.address,
      quoteToken: ELYSIUM_SDK_TOKENS.WHYPE.address,
      makerSellsBase: true,
      baseAmount: 1_000_000000000000000000n,
      quoteAmount: 10_000000000000000000n,
      expiry,
      routerAddress: DEFAULT_ROUTER_ADDRESS,
      dryRun: true,
    });

    assert.equal(pubRes.mode, "public");
    assert.equal(pubRes.dryRun, true);
    assert.equal(pubRes.leafIndex, 255);
    assert.equal(pubRes.payload.proof.merklePath.length, 8);
    assert.equal(pubRes.payload.proof.signature.length, 67);
    assert.equal(pubRes.verification.valid, true);
    assert.equal(pubRes.verification.reconstructedRoot, ks8.merkleRoot);

    const recomputedDigest = computeQuantumQuoteDigest(
      ELYSIUM_CHAIN_ID,
      DEFAULT_ROUTER_ADDRESS,
      {
        maker: pubRes.payload.quote.maker,
        keyEpoch: BigInt(pubRes.payload.quote.keyEpoch),
        baseToken: pubRes.payload.quote.baseToken,
        quoteToken: pubRes.payload.quote.quoteToken,
        makerSellsBase: pubRes.payload.quote.makerSellsBase,
        baseAmount: BigInt(pubRes.payload.quote.baseAmount),
        quoteAmount: BigInt(pubRes.payload.quote.quoteAmount),
        expiry: BigInt(pubRes.payload.quote.expiry),
        salt: BigInt(pubRes.payload.quote.salt),
      }
    );
    assert.equal(pubRes.digest, recomputedDigest);

    // 5. Headless SDK dry-run quote generation: SEALED mode (leaf #127 of 128-key tree!)
    const sealedRes = await signAndPublishSealedQuote({
      keyset: ks7,
      leafIndex: 127,
      maker: makerAddress,
      keyEpoch: 1n,
      baseToken: ELYSIUM_SDK_TOKENS.QNTM.address,
      quoteToken: ELYSIUM_SDK_TOKENS.WHYPE.address,
      makerSellsBase: false,
      baseAmount: 500_000000000000000000n,
      quoteAmount: 5_000000000000000000n,
      expiry,
      routerAddress: DEFAULT_ROUTER_ADDRESS,
      dryRun: true,
    });

    assert.equal(sealedRes.mode, "sealed");
    assert.equal(sealedRes.dryRun, true);
    assert.equal(sealedRes.leafIndex, 127);
    assert.equal(sealedRes.verification.valid, true);
    assert.equal(sealedRes.verification.treeDepth, 7);
    assert.ok(sealedRes.deskUrl.includes("#key="), "Sealed desk URL must carry #key= fragment");

    // Verify server privacy invariant on sealed submission payload
    const serverPayloadKeys = Object.keys(sealedRes.payload);
    for (const forbidden of ["secret", "quote", "proof", "maker", "baseAmount", "quoteAmount"]) {
      assert.ok(
        !serverPayloadKeys.includes(forbidden),
        `Sealed server payload must never contain "${forbidden}"`
      );
    }

    // Decrypt using the secret parsed out of the #key= fragment and verify WOTS+ proof
    const fragmentKey = parseSealSecretFromHash(
      sealedRes.deskUrl.slice(sealedRes.deskUrl.indexOf("#"))
    );
    assert.equal(fragmentKey, sealedRes.secret);

    const decrypted = await decryptSealedQuote(
      {
        commitment: sealedRes.payload.commitment,
        salt: sealedRes.payload.salt,
        iv: sealedRes.payload.iv,
        ciphertext: sealedRes.payload.ciphertext,
      },
      fragmentKey as string
    );
    const decryptedVerify = verifyWotsProof(
      decrypted.digest,
      decrypted.pubSeed,
      decrypted.expectedRoot,
      decrypted.proof
    );
    assert.equal(decryptedVerify.valid, true);
    assert.equal(decrypted.proof.leafIndex, 127);
    assert.equal(decrypted.proof.merklePath.length, 7);

    console.log("Maker SDK & Deeper Keyset Parity PASS (h=6, h=7, h=8 + public & sealed dry-run)");
    console.log(`  h=6 ( 64 leaves) root : ${ks6.merkleRoot}`);
    console.log(`  h=7 (128 leaves) root : ${ks7.merkleRoot}`);
    console.log(`  h=8 (256 leaves) root : ${ks8.merkleRoot}`);
    console.log(`  public dry-run leaf   : #${pubRes.leafIndex} (digest ${pubRes.digest.slice(0, 14)}...)`);
    console.log(`  sealed dry-run leaf   : #${sealedRes.leafIndex} (commitment ${sealedRes.commitment.slice(0, 14)}...)`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Maker SDK test FAILED:", err);
  process.exit(1);
});

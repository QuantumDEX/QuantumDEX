import assert from "node:assert/strict";
import { getAddress, keccak256, toBytes, type Hex } from "viem";
import {
  computePairId,
  computeQuantumQuoteDigest,
  generateWotsKeyset,
  signWotsDigest,
  verifyWotsProof,
} from "../src/lib/wots";
import {
  type SealedQuotePayload,
  base64ToBytes,
  buildPrivateDeskUrl,
  bytesToBase64,
  canonicalizeSealedJson,
  computeSealedCommitment,
  decryptSealedQuote,
  encryptSealedQuote,
  generateSealSecret,
  parseSealSecretFromHash,
} from "../src/lib/sealedRfq";

async function main() {
  // 1. Verify 256-bit base64url secret generation
  const secretA = generateSealSecret();
  const secretB = generateSealSecret();
  assert.notEqual(secretA, secretB, "Consecutive 256-bit secrets must differ");
  assert.ok(
    /^[A-Za-z0-9_-]{43}$/.test(secretA),
    `Expected 43-char unpadded base64url 32-byte secret, got "${secretA}"`
  );

  // 2. Construct and sign a real WOTS+ RFQ quote for the live QuantumDexRouter
  const masterSeed = keccak256(toBytes("QUANTUM_SEALED_RFQ_TEST_SEED_V1"));
  const keyset = generateWotsKeyset(4, masterSeed);
  const routerAddress = getAddress("0xEd547718Cc99e322fbD777363CeE88a75dD2C06c");
  const maker = getAddress("0x00000000000000000000000000000000000a11ce");
  const baseToken = getAddress("0xbA876237B0F021A6c6D852d6c26E107997cC5E81"); // WHYPE
  const quoteToken = getAddress("0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65"); // USDC

  const quoteData = {
    maker,
    keyEpoch: 1n,
    baseToken,
    quoteToken,
    makerSellsBase: true,
    baseAmount: 250_000000000000000000n,
    quoteAmount: 6_250_000000n,
    expiry: BigInt(Math.floor(Date.now() / 1000) + 1800),
    salt: 999012026n,
  };

  const digest = computeQuantumQuoteDigest(99901, routerAddress, quoteData);
  const pairId = computePairId(baseToken, quoteToken);
  const proof = signWotsDigest(keyset, 2, digest);

  const payload: SealedQuotePayload = {
    version: 1,
    digest,
    pairId,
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
    pubSeed: keyset.pubSeed,
    expectedRoot: keyset.merkleRoot,
  };

  // 3. Encrypt sealed quote locally with AES-256-GCM + Keccak256 commitment
  const envelope = await encryptSealedQuote(payload, secretA);
  assert.equal(envelope.commitment.length, 66, "commitment must be bytes32 hex");
  assert.equal(envelope.salt.length, 66, "salt must be bytes32 hex");
  assert.equal(base64ToBytes(envelope.iv).byteLength, 12, "IV must be 12 bytes");

  // Privacy check: plaintext amounts/maker/signature must not appear in ciphertext
  assert.ok(
    !envelope.ciphertext.includes(quoteData.baseAmount.toString()),
    "Ciphertext must not leak baseAmount"
  );
  assert.ok(
    !envelope.ciphertext.toLowerCase().includes(maker.toLowerCase().slice(2)),
    "Ciphertext must not leak maker address"
  );

  // 4. Independent commitment verification
  const canonicalJson = canonicalizeSealedJson(payload);
  const expectedCommitment = computeSealedCommitment(canonicalJson, envelope.salt);
  assert.equal(
    envelope.commitment,
    expectedCommitment,
    "computeSealedCommitment must match envelope.commitment"
  );

  // 5. Decrypt round-trip & WOTS+ proof verification
  const decrypted = await decryptSealedQuote(envelope, secretA);
  assert.deepEqual(decrypted, payload, "Decrypted payload must match original 1:1");

  const wotsVerification = verifyWotsProof(
    decrypted.digest,
    decrypted.pubSeed,
    decrypted.expectedRoot,
    decrypted.proof
  );
  assert.equal(
    wotsVerification.valid,
    true,
    "Decrypted WOTS+ proof must verify cleanly"
  );

  // 6. Wrong-key rejection
  await assert.rejects(
    () => decryptSealedQuote(envelope, secretB),
    /Decryption failed|wrong secret key/i,
    "Wrong secret key must be rejected"
  );

  // 7. Ciphertext-tamper rejection (flip single bit in ciphertext)
  const ctBytes = base64ToBytes(envelope.ciphertext);
  ctBytes[0] ^= 0x01;
  const tamperedCiphertextEnv = {
    ...envelope,
    ciphertext: bytesToBase64(ctBytes),
  };
  await assert.rejects(
    () => decryptSealedQuote(tamperedCiphertextEnv, secretA),
    /Decryption failed|tampered/i,
    "Tampered ciphertext must be rejected"
  );

  // 8. IV-tamper rejection (flip single bit in IV)
  const ivBytes = base64ToBytes(envelope.iv);
  ivBytes[0] ^= 0x80;
  const tamperedIvEnv = {
    ...envelope,
    iv: bytesToBase64(ivBytes),
  };
  await assert.rejects(
    () => decryptSealedQuote(tamperedIvEnv, secretA),
    /Decryption failed|tampered/i,
    "Tampered IV must be rejected"
  );

  // 9. Commitment-tamper rejection
  const tamperedCommitment = keccak256(toBytes("FORGED_COMMITMENT")) as Hex;
  await assert.rejects(
    () =>
      decryptSealedQuote(
        { ...envelope, commitment: tamperedCommitment },
        secretA
      ),
    /commitment mismatch/i,
    "Tampered commitment must be rejected"
  );

  // 10. Salt-tamper rejection
  const tamperedSalt = keccak256(toBytes("FORGED_SALT")) as Hex;
  await assert.rejects(
    () => decryptSealedQuote({ ...envelope, salt: tamperedSalt }, secretA),
    /commitment mismatch/i,
    "Tampered salt must be rejected"
  );

  // 11. Private desk URL fragment round-trip
  const deskUrl = buildPrivateDeskUrl("sq_test123456", secretA);
  assert.equal(
    deskUrl,
    `https://qntmdex.fun/app?tab=trade&sealed=sq_test123456#key=${secretA}`
  );
  const parsedSecret = parseSealSecretFromHash(deskUrl.slice(deskUrl.indexOf("#")));
  assert.equal(parsedSecret, secretA, "Fragment #key= must round-trip cleanly");

  console.log("Sealed Private RFQ Parity & Tamper-Rejection PASS");
  console.log(`  commitment : ${envelope.commitment}`);
  console.log(`  salt       : ${envelope.salt}`);
  console.log(`  ivBytes    : ${base64ToBytes(envelope.iv).byteLength}`);
  console.log(`  ctBytes    : ${base64ToBytes(envelope.ciphertext).byteLength}`);
  console.log(`  wotsValid  : ${wotsVerification.valid} (leaf #${decrypted.proof.leafIndex})`);
}

main().catch((err) => {
  console.error("Sealed Private RFQ test FAILED:", err);
  process.exit(1);
});

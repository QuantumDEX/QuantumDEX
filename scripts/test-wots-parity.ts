import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  concatHex,
  encodeAbiParameters,
  getAddress,
  keccak256,
  parseAbiParameters,
  toBytes,
  type Hex,
} from "viem";
import {
  WOTS_SPEC,
  computeLockerExtendDigest,
  computeLockerRotateDigest,
  computeLockerUnlockDigest,
  computeQuantumQuoteDigest,
  computeVaultWithdrawDigest,
  generateWotsKeyset,
  signWotsDigest,
  verifyWotsProof,
} from "../src/lib/wots";

const EXPECTED_VECTOR = {
  masterSeed:
    "0x86dbf3faab8137fae5e7280c42e87e0256c60ae43ba1b489cbb42e7bfc8372b2" as Hex,
  pubSeed:
    "0xf5f01af0d155aae0e736957aac414412ecb4eda43799196e32f204e5a5643a2b" as Hex,
  merkleRoot:
    "0x5d67f9b664c3933f371997bf5197dcc671ea2a48ee9d8c724c8375e1ef60ddcf" as Hex,
  quoteDigest:
    "0xcb0ca9d3196b2369ac7a849b8118d7707a96213bfbd70a94e63fd87c6dcae7cd" as Hex,
  withdrawDigest:
    "0xc0e968c3f7be9ade4a1039db4264d8887a6cac78ee25bc0e1b5a4ec636ea72d7" as Hex,
  signatureHash:
    "0xd55e5e261091ba85afa65e0e0f8846655b61ea0b86f6da2ff6669edf96ec10d8" as Hex,
  // Verified 1:1 against deployed QuantumTokenLocker (0x7957B1f782FF19E08dD09463F0e9fD2E7e67d500) on Elysium 99901
  lockerUnlockDigest:
    "0x64bd0676b0b32ec1545621c56c5c6815be3a33080f4d94d76cf7899ce5d74966" as Hex,
  lockerExtendDigest:
    "0x417e8c66086af5f90688a27e0deda88d5bbf8a4f63fa8371d1bc7d817666f3d1" as Hex,
  lockerRotateDigest:
    "0x0d5dc6338056cd15e991229e9c89c119f46b5b3b0f41c9d21b078405ed700336" as Hex,
  leafIndex: 5,
  merklePath: [
    "0xfc5cb820579b0c0f2f117e92c7a2b60f75b1c1a15b7d0beb2f134a3f85feee2d",
    "0xbdae197bb98cc7de078d80cdbb9e67e9f7ef5fb5188b2b485c14c9a8720ef3d5",
    "0x2c1bb9021d6e062b5356d14bbb45971d005230169b7109c3e400446fe13aafad",
    "0x042d8f88ad6717e660bbf0892602baf18411a6ad3cf17b56917510f6e352df24",
  ] as readonly Hex[],
};

function main() {
  const masterSeed = keccak256(toBytes("QUANTUM_DEX_PARITY_VECTOR_V1"));
  assert.equal(masterSeed, EXPECTED_VECTOR.masterSeed, "masterSeed mismatch");

  const keyset = generateWotsKeyset(4, masterSeed);
  assert.equal(keyset.pubSeed, EXPECTED_VECTOR.pubSeed, "pubSeed mismatch");
  assert.equal(keyset.merkleRoot, EXPECTED_VECTOR.merkleRoot, "merkleRoot mismatch");

  const routerAddr = getAddress("0x1111111111111111111111111111111111111111");
  const vaultAddr = getAddress("0x2222222222222222222222222222222222222222");
  const makerAddr = getAddress("0x00000000000000000000000000000000000a11ce");
  const recipientAddr = getAddress("0x000000000000000000000000000000000000d00d");

  const quoteDigest = computeQuantumQuoteDigest(99901, routerAddr, {
    maker: makerAddr,
    keyEpoch: 1n,
    baseToken: "0xbA876237B0F021A6c6D852d6c26E107997cC5E81",
    quoteToken: "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65",
    makerSellsBase: true,
    baseAmount: 20_000000000000000000n,
    quoteAmount: 500_000000n,
    expiry: 1_800_000_000n,
    salt: 777n,
  });
  assert.equal(quoteDigest, EXPECTED_VECTOR.quoteDigest, "quoteDigest mismatch");

  const withdrawDigest = computeVaultWithdrawDigest({
    chainId: 99901,
    vaultAddress: vaultAddr,
    account: makerAddr,
    epoch: 1n,
    token: "0xbA876237B0F021A6c6D852d6c26E107997cC5E81",
    amount: 5_000000000000000000n,
    recipient: recipientAddr,
    deadline: 1_800_000_000n,
    unwrapHype: true,
  });
  assert.equal(withdrawDigest, EXPECTED_VECTOR.withdrawDigest, "withdrawDigest mismatch");

  // QuantumTokenLocker digest parity checks (1:1 with Solidity keccak256(abi.encode(...)))
  const lockerAddr = getAddress("0x7957B1f782FF19E08dD09463F0e9fD2E7e67d500");
  const montraAddr = getAddress("0x063F7Cc5339f92a5FD7BaF3D22233044FdA1F327");

  const lockerUnlockDigest = computeLockerUnlockDigest({
    chainId: 99901,
    lockerAddress: lockerAddr,
    lockId: 0n,
    token: montraAddr,
    recipient: recipientAddr,
    amount: 250_000_000000000000000000n,
    leafIndex: 3n,
  });
  const expectedSolUnlock = keccak256(
    encodeAbiParameters(
      parseAbiParameters(
        "string, uint256, address, uint256, address, address, uint256, uint256"
      ),
      [
        "QUANTUM_LOCKER_UNLOCK_V1",
        99901n,
        lockerAddr,
        0n,
        montraAddr,
        recipientAddr,
        250_000_000000000000000000n,
        3n,
      ]
    )
  );
  assert.equal(lockerUnlockDigest, expectedSolUnlock, "lockerUnlockDigest abi.encode mismatch");
  assert.equal(
    lockerUnlockDigest,
    EXPECTED_VECTOR.lockerUnlockDigest,
    "lockerUnlockDigest deployed-contract parity mismatch"
  );

  const lockerExtendDigest = computeLockerExtendDigest({
    chainId: 99901,
    lockerAddress: lockerAddr,
    lockId: 0n,
    newUnlockTime: 1_800_000_000n,
    leafIndex: 4n,
  });
  const expectedSolExtend = keccak256(
    encodeAbiParameters(
      parseAbiParameters("string, uint256, address, uint256, uint64, uint256"),
      ["QUANTUM_LOCKER_EXTEND_V1", 99901n, lockerAddr, 0n, 1_800_000_000n, 4n]
    )
  );
  assert.equal(lockerExtendDigest, expectedSolExtend, "lockerExtendDigest abi.encode mismatch");
  assert.equal(
    lockerExtendDigest,
    EXPECTED_VECTOR.lockerExtendDigest,
    "lockerExtendDigest deployed-contract parity mismatch"
  );

  const lockerRotateDigest = computeLockerRotateDigest({
    chainId: 99901,
    lockerAddress: lockerAddr,
    lockId: 0n,
    newMerkleRoot: keyset.merkleRoot,
    newPubSeed: keyset.pubSeed,
    newTreeHeight: 6,
    leafIndex: 5n,
  });
  const expectedSolRotate = keccak256(
    encodeAbiParameters(
      parseAbiParameters(
        "string, uint256, address, uint256, bytes32, bytes32, uint8, uint256"
      ),
      [
        "QUANTUM_LOCKER_ROTATE_V1",
        99901n,
        lockerAddr,
        0n,
        keyset.merkleRoot,
        keyset.pubSeed,
        6,
        5n,
      ]
    )
  );
  assert.equal(lockerRotateDigest, expectedSolRotate, "lockerRotateDigest abi.encode mismatch");
  assert.equal(
    lockerRotateDigest,
    EXPECTED_VECTOR.lockerRotateDigest,
    "lockerRotateDigest deployed-contract parity mismatch"
  );

  // Sign and verify a QuantumTokenLocker unlock digest with WOTS+
  const lockerProof = signWotsDigest(keyset, 3, lockerUnlockDigest);
  const lockerVerify = verifyWotsProof(
    lockerUnlockDigest,
    keyset.pubSeed,
    keyset.merkleRoot,
    lockerProof
  );
  assert.equal(lockerVerify.valid, true, "locker unlock WOTS+ proof must verify");

  const proof = signWotsDigest(keyset, EXPECTED_VECTOR.leafIndex, quoteDigest);
  assert.equal(proof.signature.length, WOTS_SPEC.chains, "signature chain length mismatch");
  assert.deepEqual(proof.merklePath, EXPECTED_VECTOR.merklePath, "merklePath mismatch");

  const signatureHash = keccak256(concatHex([...proof.signature]));
  assert.equal(signatureHash, EXPECTED_VECTOR.signatureHash, "signatureHash mismatch");

  // Positive verification
  const validRes = verifyWotsProof(quoteDigest, keyset.pubSeed, keyset.merkleRoot, proof);
  assert.equal(validRes.valid, true, "valid proof must verify");
  assert.equal(validRes.reconstructedRoot, keyset.merkleRoot);
  assert.equal(validRes.chainsChecked, 67);
  assert.equal(validRes.treeDepth, 4);

  // Negative tamper checks
  const tamperedDigest = keccak256(toBytes("TAMPERED"));
  assert.equal(
    verifyWotsProof(tamperedDigest, keyset.pubSeed, keyset.merkleRoot, proof).valid,
    false,
    "tampered digest must fail"
  );

  const tamperedSig = [...proof.signature];
  tamperedSig[10] = keccak256(tamperedSig[10]);
  assert.equal(
    verifyWotsProof(quoteDigest, keyset.pubSeed, keyset.merkleRoot, {
      ...proof,
      signature: tamperedSig,
    }).valid,
    false,
    "tampered signature chain must fail"
  );

  const tamperedPath = [...proof.merklePath];
  tamperedPath[1] = keccak256(tamperedPath[1]);
  assert.equal(
    verifyWotsProof(quoteDigest, keyset.pubSeed, keyset.merkleRoot, {
      ...proof,
      merklePath: tamperedPath,
    }).valid,
    false,
    "tampered merklePath must fail"
  );

  assert.equal(
    verifyWotsProof(quoteDigest, keyset.pubSeed, keyset.merkleRoot, {
      ...proof,
      leafIndex: 16,
    }).valid,
    false,
    "out-of-range leafIndex must fail"
  );

  // Verify the Solidity test suite embeds the exact same canonical hex vector
  const solTestPath = path.resolve(process.cwd(), "contracts/test/QuantumDex.t.sol");
  const solTestSource = fs.readFileSync(solTestPath, "utf8");
  for (const [label, hexVal] of [
    ["masterSeed", EXPECTED_VECTOR.masterSeed],
    ["pubSeed", EXPECTED_VECTOR.pubSeed],
    ["merkleRoot", EXPECTED_VECTOR.merkleRoot],
    ["quoteDigest", EXPECTED_VECTOR.quoteDigest],
    ["withdrawDigest", EXPECTED_VECTOR.withdrawDigest],
    ["signatureHash", EXPECTED_VECTOR.signatureHash],
    ...EXPECTED_VECTOR.merklePath.map((h, i) => [`merklePath[${i}]`, h] as const),
  ]) {
    assert.ok(
      solTestSource.includes(hexVal),
      `Solidity test vector in contracts/test/QuantumDex.t.sol is missing ${label} (${hexVal})`
    );
  }

  console.log("WOTS+ Cross-Language Parity PASS (100% Solidity <-> TypeScript match)");
  console.log(`  pubSeed           : ${keyset.pubSeed}`);
  console.log(`  merkleRoot        : ${keyset.merkleRoot}`);
  console.log(`  quoteDigest       : ${quoteDigest}`);
  console.log(`  withdrawDigest    : ${withdrawDigest}`);
  console.log(`  lockerUnlockDigest: ${lockerUnlockDigest}`);
  console.log(`  lockerExtendDigest: ${lockerExtendDigest}`);
  console.log(`  lockerRotateDigest: ${lockerRotateDigest}`);
  console.log(`  signatureHash     : ${signatureHash}`);
  console.log(`  chainsChecked     : ${validRes.chainsChecked} | treeDepth: ${validRes.treeDepth}`);
}

main();

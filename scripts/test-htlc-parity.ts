import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { bytesToHex, createPublicClient, http, keccak256, toBytes, type Hex } from "viem";
import {
  DEFAULT_QUANTUM_HTLC_ADDRESS,
  ELYSIUM_CHAIN_ID,
  ELYSIUM_DEFAULT_RPC_URL,
  elysiumChain,
} from "../src/lib/chain";
import { QUANTUM_HTLC_ABI } from "../src/lib/abi";

async function main() {
  const rpcUrl = process.env.ELYSIUM_RPC_URL || ELYSIUM_DEFAULT_RPC_URL;
  const htlcAddress =
    (process.env.NEXT_PUBLIC_QUANTUM_HTLC_ADDRESS as `0x${string}` | undefined) ||
    DEFAULT_QUANTUM_HTLC_ADDRESS;

  const client = createPublicClient({
    chain: elysiumChain,
    transport: http(rpcUrl, { timeout: 15_000 }),
  });

  // 1. Verify live contract constants & state are reachable on Elysium 99901
  const [chainId, domain, minBuffer, swapCount] = await Promise.all([
    client.getChainId(),
    client.readContract({
      address: htlcAddress,
      abi: QUANTUM_HTLC_ABI,
      functionName: "HTLC_DOMAIN",
    }),
    client.readContract({
      address: htlcAddress,
      abi: QUANTUM_HTLC_ABI,
      functionName: "MIN_TIMELOCK_BUFFER",
    }),
    client.readContract({
      address: htlcAddress,
      abi: QUANTUM_HTLC_ABI,
      functionName: "swapCount",
    }),
  ]);

  assert.equal(chainId, ELYSIUM_CHAIN_ID, "Unexpected RPC chainId");
  assert.equal(domain, "QUANTUM_HTLC_V1", "HTLC_DOMAIN mismatch");
  assert.equal(minBuffer, 60n, "MIN_TIMELOCK_BUFFER mismatch");
  assert.ok(swapCount >= 0n, "swapCount must be non-negative");

  // 2. Verify client-side keccak256(preimage) === on-chain computeHashlock(preimage)
  const testVectors: Array<{ label: string; preimage: Hex }> = [
    {
      label: "deterministic-vector-1",
      preimage: keccak256(toBytes("QUANTUM_HTLC_PARITY_VECTOR_1")),
    },
    {
      label: "deterministic-vector-2",
      preimage: keccak256(toBytes("QUANTUM_HTLC_CROSS_CHAIN_BASE_ELYSIUM")),
    },
    {
      label: "edge-0x01",
      preimage:
        "0x0000000000000000000000000000000000000000000000000000000000000001",
    },
    {
      label: "edge-0xff",
      preimage:
        "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    },
    {
      label: "csprng-32-bytes",
      preimage: bytesToHex(randomBytes(32)),
    },
  ];

  const onChainHashlocks = await Promise.all(
    testVectors.map((vec) =>
      client.readContract({
        address: htlcAddress,
        abi: QUANTUM_HTLC_ABI,
        functionName: "computeHashlock",
        args: [vec.preimage],
      })
    )
  );

  for (let i = 0; i < testVectors.length; i++) {
    const vec = testVectors[i];
    const clientHashlock = keccak256(vec.preimage);
    const onChainHashlock = onChainHashlocks[i];

    assert.equal(
      clientHashlock.toLowerCase(),
      onChainHashlock.toLowerCase(),
      `Hashlock parity mismatch for ${vec.label}: client=${clientHashlock} vs onChain=${onChainHashlock}`
    );
  }

  // 3. Negative tamper check: mutating 1 byte of preimage must diverge from on-chain hashlock
  const mutatedPreimage = keccak256(testVectors[0].preimage);
  assert.notEqual(
    keccak256(mutatedPreimage).toLowerCase(),
    onChainHashlocks[0].toLowerCase(),
    "Mutated preimage must not match original hashlock"
  );

  console.log(
    `QuantumHTLC Live On-Chain Parity PASS (${testVectors.length}/${testVectors.length} vectors matched Elysium ${ELYSIUM_CHAIN_ID})`
  );
  console.log(`  htlcAddress       : ${htlcAddress}`);
  console.log(`  HTLC_DOMAIN       : ${domain}`);
  console.log(`  MIN_TIMELOCK_BUF  : ${minBuffer.toString()}s`);
  console.log(`  live swapCount    : ${swapCount.toString()}`);
  console.log(`  sample preimage   : ${testVectors[4].preimage}`);
  console.log(`  sample hashlock   : ${onChainHashlocks[4]}`);
}

main().catch((err) => {
  console.error("QuantumHTLC parity test FAILED:", err);
  process.exit(1);
});

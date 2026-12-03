// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title WOTSPlusVerifier
/// @notice Post-quantum Winternitz One-Time Signature Plus (WOTS+) with Merkle tree authentication.
/// @dev Parameterization: w = 16 (4-bit nibbles, MAX_STEP = 15), LEN1 = 64, LEN2 = 3, TOTAL_CHAINS = 67.
///      Hash primitive: keccak256 with domain separation matching TypeScript encodePacked + keccak256 1:1.
library WOTSPlusVerifier {
    uint8 internal constant WINTERNITZ_W = 16;
    uint8 internal constant MAX_STEP = 15;
    uint16 internal constant LEN1 = 64;
    uint16 internal constant LEN2 = 3;
    uint16 internal constant TOTAL_CHAINS = 67;

    struct WotsProof {
        uint32 leafIndex;
        bytes32[67] signature;
        bytes32[] merklePath;
    }

    /// @notice Deterministic domain-separated WOTS+ chain step hash.
    /// @dev Exact layout: pubSeed (32) || leafIndex (4) || chainIdx (2) || step (1) || x (32) = 71 bytes.
    function chainStep(
        bytes32 pubSeed,
        uint32 leafIndex,
        uint16 chainIdx,
        uint8 step,
        bytes32 x
    ) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(pubSeed, leafIndex, chainIdx, step, x));
    }

    /// @notice Reconstructs the Merkle root from a digest, public seed, and WOTS+ proof.
    function computeRoot(
        bytes32 digest,
        bytes32 pubSeed,
        WotsProof calldata proof
    ) internal pure returns (bytes32 root) {
        uint256 pathLen = proof.merklePath.length;
        if (pathLen > 31 || uint256(proof.leafIndex) >= (uint256(1) << pathLen)) {
            return bytes32(0);
        }

        // Extract 64 message nibbles + 3 checksum nibbles in big-endian order
        uint8[67] memory nibbles;
        uint16 csum = 0;

        unchecked {
            for (uint256 i = 0; i < 32; ++i) {
                uint8 b = uint8(digest[i]);
                uint8 hi = b >> 4;
                uint8 lo = b & 0x0f;
                nibbles[i * 2] = hi;
                nibbles[i * 2 + 1] = lo;
                csum += uint16(MAX_STEP - hi) + uint16(MAX_STEP - lo);
            }
            nibbles[64] = uint8((csum >> 8) & 0x0f);
            nibbles[65] = uint8((csum >> 4) & 0x0f);
            nibbles[66] = uint8(csum & 0x0f);
        }

        uint32 leafIndex = proof.leafIndex;
        bytes32[67] calldata sig = proof.signature;

        // Allocate a single contiguous buffer in free memory for:
        //   [0..70]     : chainStep input (71 bytes): pubSeed(32) || leafIndex(4) || chainIdx(2) || step(1) || h(32)
        //   [96..2240]  : leaf hash input (2145 bytes): 0x00(1) || pk[0..66](2144)
        bytes32 node;
        assembly {
            let chainBuf := mload(0x40)
            let leafBuf := add(chainBuf, 96)
            // Reserve memory safely
            mstore(0x40, add(leafBuf, 2176))

            // Populate invariant prefix for chainStep: pubSeed || leafIndex
            mstore(chainBuf, pubSeed)
            mstore(add(chainBuf, 32), shl(224, leafIndex))

            // Leaf hash domain separator byte 0x00
            mstore8(leafBuf, 0x00)
            let pkWritePtr := add(leafBuf, 1)

            for { let c := 0 } lt(c, 67) { c := add(c, 1) } {
                let d := mload(add(nibbles, mul(c, 32)))
                let h := calldataload(add(sig, mul(c, 32)))

                if lt(d, 15) {
                    // Write 2-byte chainIdx at offset 36
                    mstore(add(chainBuf, 36), shl(240, c))
                    for { let step := d } lt(step, 15) { step := add(step, 1) } {
                        mstore8(add(chainBuf, 38), step)
                        mstore(add(chainBuf, 39), h)
                        h := keccak256(chainBuf, 71)
                    }
                }
                mstore(add(pkWritePtr, mul(c, 32)), h)
            }

            // Leaf hash: keccak256(0x00 || pk[0..66]) = 1 + 67 * 32 = 2145 bytes
            node := keccak256(leafBuf, 2145)
        }

        // Merkle authentication path walk: keccak256(0x01 || left || right) = 65 bytes
        bytes32[] calldata merklePath = proof.merklePath;
        assembly {
            let pairBuf := mload(0x40)
            mstore8(pairBuf, 0x01)
            let leftPtr := add(pairBuf, 1)
            let rightPtr := add(pairBuf, 33)

            for { let level := 0 } lt(level, pathLen) { level := add(level, 1) } {
                let sibling := calldataload(add(merklePath.offset, mul(level, 32)))
                switch and(shr(level, leafIndex), 1)
                case 0 {
                    mstore(leftPtr, node)
                    mstore(rightPtr, sibling)
                }
                default {
                    mstore(leftPtr, sibling)
                    mstore(rightPtr, node)
                }
                node := keccak256(pairBuf, 65)
            }
        }

        return node;
    }

    /// @notice Verifies a WOTS+ Merkle signature proof against an expected root.
    function verify(
        bytes32 digest,
        bytes32 pubSeed,
        bytes32 expectedRoot,
        WotsProof calldata proof
    ) internal pure returns (bool) {
        if (expectedRoot == bytes32(0)) {
            return false;
        }
        return computeRoot(digest, pubSeed, proof) == expectedRoot;
    }
}

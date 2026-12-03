// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {WOTSPlusVerifier} from "./WOTSPlusVerifier.sol";

interface IERC20Locker {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IQuantumDexRouter {
    struct Pair {
        bytes32 pairId;
        address baseToken;
        address quoteToken;
        address creator;
        uint64 createdAt;
        uint64 totalFills;
        uint256 cumulativeBaseVolume;
        uint256 cumulativeQuoteVolume;
        bool exists;
    }

    function getPair(bytes32 pairId) external view returns (Pair memory);
    function createPair(address baseToken, address quoteToken) external returns (bytes32 pairId);
}

/// @title QuantumTokenLocker
/// @notice Permissionless post-quantum ERC-20 treasury/team token locker verified by WOTSPlusVerifier,
///         with optional 1-tx auto-registration of a quantum-resistant quote pair on QuantumDexRouter.
/// @dev Locks existing ERC-20 tokens only (never mints). All state-mutating actions on a lock
///      (withdrawal, timelock extension, keyset rotation) are authorized strictly via WOTS+ Merkle proofs.
contract QuantumTokenLocker {
    uint8 public constant MIN_TREE_HEIGHT = 1;
    uint8 public constant MAX_TREE_HEIGHT = 8;
    uint256 public constant MAX_LABEL_BYTES = 64;

    string public constant UNLOCK_DOMAIN = "QUANTUM_LOCKER_UNLOCK_V1";
    string public constant EXTEND_DOMAIN = "QUANTUM_LOCKER_EXTEND_V1";
    string public constant ROTATE_DOMAIN = "QUANTUM_LOCKER_ROTATE_V1";

    struct LockPosition {
        uint256 lockId;
        address token;
        address depositor;
        bytes32 merkleRoot;
        bytes32 pubSeed;
        uint8 treeHeight;
        uint256 initialAmount;
        uint256 remainingAmount;
        uint64 unlockTime;
        uint64 createdAt;
        uint256 usedLeafBitmap;
        string label;
    }

    address public immutable router;

    uint256 private _reentrancyLock = 1;

    LockPosition[] private _locks;
    mapping(address => uint256[]) private _lockIdsByToken;

    error ReentrancyBlocked();
    error ZeroAddress();
    error ZeroAmount();
    error InvalidMerkleRoot();
    error InvalidTreeHeight(uint8 treeHeight);
    error LabelTooLong(uint256 length, uint256 maxLength);
    error LockNotFound(uint256 lockId);
    error LockStillTimelocked(uint64 unlockTime, uint256 currentTime);
    error InsufficientLockedBalance(uint256 available, uint256 required);
    error InvalidUnlockExtension(uint64 currentUnlockTime, uint64 newUnlockTime);
    error InvalidMerklePathLength(uint256 expected, uint256 actual);
    error LeafIndexOutOfRange(uint256 leafIndex, uint256 maxLeaves);
    error LeafAlreadyUsed(uint256 leafIndex);
    error InvalidWotsProof();
    error TransferFailed();

    event PQLockCreated(
        uint256 indexed lockId,
        address indexed token,
        address indexed depositor,
        uint256 amount,
        uint64 unlockTime,
        bytes32 merkleRoot,
        bytes32 pairId,
        string label
    );

    event PQLockWithdrawn(
        uint256 indexed lockId,
        address indexed token,
        address indexed recipient,
        uint256 amount,
        uint256 remainingAmount,
        uint256 leafIndex,
        address relayer
    );

    event PQLockExtended(
        uint256 indexed lockId,
        uint64 oldUnlockTime,
        uint64 newUnlockTime,
        uint256 leafIndex
    );

    event PQLockKeysetRotated(
        uint256 indexed lockId,
        bytes32 oldMerkleRoot,
        bytes32 newMerkleRoot,
        bytes32 newPubSeed,
        uint8 newTreeHeight,
        uint256 leafIndex
    );

    modifier nonReentrant() {
        if (_reentrancyLock != 1) revert ReentrancyBlocked();
        _reentrancyLock = 2;
        _;
        _reentrancyLock = 1;
    }

    constructor(address _router) {
        if (_router == address(0)) revert ZeroAddress();
        router = _router;
    }

    /// @notice Locks existing ERC-20 tokens under a post-quantum WOTS+ Merkle root and timelock,
    ///         optionally registering `(token, autoPairQuoteToken)` on QuantumDexRouter in the same tx.
    function createLock(
        address token,
        uint256 amount,
        uint64 unlockTime,
        bytes32 merkleRoot,
        bytes32 pubSeed,
        uint8 treeHeight,
        address autoPairQuoteToken,
        string calldata label
    ) external nonReentrant returns (uint256 lockId, bytes32 pairId) {
        if (token == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (merkleRoot == bytes32(0)) revert InvalidMerkleRoot();
        if (treeHeight < MIN_TREE_HEIGHT || treeHeight > MAX_TREE_HEIGHT) {
            revert InvalidTreeHeight(treeHeight);
        }
        if (bytes(label).length > MAX_LABEL_BYTES) {
            revert LabelTooLong(bytes(label).length, MAX_LABEL_BYTES);
        }

        uint256 balBefore = IERC20Locker(token).balanceOf(address(this));
        _safeTransferFrom(token, msg.sender, address(this), amount);
        uint256 received = IERC20Locker(token).balanceOf(address(this)) - balBefore;
        if (received == 0) revert ZeroAmount();

        lockId = _locks.length;
        _locks.push(
            LockPosition({
                lockId: lockId,
                token: token,
                depositor: msg.sender,
                merkleRoot: merkleRoot,
                pubSeed: pubSeed,
                treeHeight: treeHeight,
                initialAmount: received,
                remainingAmount: received,
                unlockTime: unlockTime,
                createdAt: uint64(block.timestamp),
                usedLeafBitmap: 0,
                label: label
            })
        );
        _lockIdsByToken[token].push(lockId);

        if (autoPairQuoteToken != address(0) && autoPairQuoteToken != token) {
            pairId = _ensureRouterPair(token, autoPairQuoteToken);
        }

        emit PQLockCreated(lockId, token, msg.sender, received, unlockTime, merkleRoot, pairId, label);
    }

    /// @notice Withdraws tokens from an unlocked position using a WOTS+ Merkle proof.
    /// @dev Pure post-quantum authorization: anyone may relay a valid proof, and tokens transfer
    ///      strictly to the signed `recipient`.
    function withdrawWithWOTS(
        uint256 lockId,
        address recipient,
        uint256 amount,
        uint256 leafIndex,
        bytes32[67] calldata signature,
        bytes32[] calldata merklePath
    ) external nonReentrant {
        if (lockId >= _locks.length) revert LockNotFound(lockId);
        LockPosition storage lock = _locks[lockId];

        if (block.timestamp < lock.unlockTime) {
            revert LockStillTimelocked(lock.unlockTime, block.timestamp);
        }
        if (recipient == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (amount > lock.remainingAmount) {
            revert InsufficientLockedBalance(lock.remainingAmount, amount);
        }

        bytes32 digest = unlockDigest(lockId, lock.token, recipient, amount, leafIndex);
        _verifyAndConsumeLeaf(lock, digest, leafIndex, signature, merklePath);

        uint256 nextRemaining;
        unchecked {
            nextRemaining = lock.remainingAmount - amount;
        }
        lock.remainingAmount = nextRemaining;

        _safeTransfer(lock.token, recipient, amount);

        emit PQLockWithdrawn(lockId, lock.token, recipient, amount, nextRemaining, leafIndex, msg.sender);
    }

    /// @notice Pushes a lock's unlock timestamp strictly forward using a WOTS+ Merkle proof.
    function extendUnlockWithWOTS(
        uint256 lockId,
        uint64 newUnlockTime,
        uint256 leafIndex,
        bytes32[67] calldata signature,
        bytes32[] calldata merklePath
    ) external nonReentrant {
        if (lockId >= _locks.length) revert LockNotFound(lockId);
        LockPosition storage lock = _locks[lockId];

        if (newUnlockTime <= lock.unlockTime) {
            revert InvalidUnlockExtension(lock.unlockTime, newUnlockTime);
        }

        bytes32 digest = extendDigest(lockId, newUnlockTime, leafIndex);
        _verifyAndConsumeLeaf(lock, digest, leafIndex, signature, merklePath);

        uint64 oldUnlockTime = lock.unlockTime;
        lock.unlockTime = newUnlockTime;

        emit PQLockExtended(lockId, oldUnlockTime, newUnlockTime, leafIndex);
    }

    /// @notice Rotates a lock's WOTS+ Merkle keyset using a proof signed under the current keyset.
    function rotateKeysetWithWOTS(
        uint256 lockId,
        bytes32 newMerkleRoot,
        bytes32 newPubSeed,
        uint8 newTreeHeight,
        uint256 leafIndex,
        bytes32[67] calldata signature,
        bytes32[] calldata merklePath
    ) external nonReentrant {
        if (lockId >= _locks.length) revert LockNotFound(lockId);
        if (newMerkleRoot == bytes32(0)) revert InvalidMerkleRoot();
        if (newTreeHeight < MIN_TREE_HEIGHT || newTreeHeight > MAX_TREE_HEIGHT) {
            revert InvalidTreeHeight(newTreeHeight);
        }

        LockPosition storage lock = _locks[lockId];

        bytes32 digest = rotateDigest(lockId, newMerkleRoot, newPubSeed, newTreeHeight, leafIndex);
        _verifyAndConsumeLeaf(lock, digest, leafIndex, signature, merklePath);

        bytes32 oldMerkleRoot = lock.merkleRoot;
        lock.merkleRoot = newMerkleRoot;
        lock.pubSeed = newPubSeed;
        lock.treeHeight = newTreeHeight;
        lock.usedLeafBitmap = 0;

        emit PQLockKeysetRotated(lockId, oldMerkleRoot, newMerkleRoot, newPubSeed, newTreeHeight, leafIndex);
    }

    /// @notice Total number of created lock positions.
    function lockCount() external view returns (uint256) {
        return _locks.length;
    }

    /// @notice Returns a single lock position by `lockId`.
    function getLock(uint256 lockId) external view returns (LockPosition memory) {
        if (lockId >= _locks.length) revert LockNotFound(lockId);
        return _locks[lockId];
    }

    /// @notice Paginated enumeration of lock positions.
    function getLocks(uint256 offset, uint256 limit) external view returns (LockPosition[] memory result) {
        uint256 total = _locks.length;
        if (offset >= total || limit == 0) {
            return new LockPosition[](0);
        }
        uint256 remaining = total - offset;
        uint256 count = limit < remaining ? limit : remaining;
        result = new LockPosition[](count);
        for (uint256 i = 0; i < count; ++i) {
            result[i] = _locks[offset + i];
        }
    }

    /// @notice Returns all `lockId`s created for a given ERC-20 token.
    function getLockIdsByToken(address token) external view returns (uint256[] memory) {
        return _lockIdsByToken[token];
    }

    /// @notice Returns whether `leafIndex` has already been spent for `lockId`'s current keyset.
    function isLeafUsed(uint256 lockId, uint256 leafIndex) external view returns (bool) {
        if (lockId >= _locks.length) revert LockNotFound(lockId);
        if (leafIndex >= 256) return false;
        return (_locks[lockId].usedLeafBitmap & (uint256(1) << leafIndex)) != 0;
    }

    /// @notice Computes the domain-separated digest for `withdrawWithWOTS`.
    function unlockDigest(
        uint256 lockId,
        address token,
        address recipient,
        uint256 amount,
        uint256 leafIndex
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                UNLOCK_DOMAIN,
                block.chainid,
                address(this),
                lockId,
                token,
                recipient,
                amount,
                leafIndex
            )
        );
    }

    /// @notice Computes the domain-separated digest for `extendUnlockWithWOTS`.
    function extendDigest(
        uint256 lockId,
        uint64 newUnlockTime,
        uint256 leafIndex
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                EXTEND_DOMAIN,
                block.chainid,
                address(this),
                lockId,
                newUnlockTime,
                leafIndex
            )
        );
    }

    /// @notice Computes the domain-separated digest for `rotateKeysetWithWOTS`.
    function rotateDigest(
        uint256 lockId,
        bytes32 newMerkleRoot,
        bytes32 newPubSeed,
        uint8 newTreeHeight,
        uint256 leafIndex
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                ROTATE_DOMAIN,
                block.chainid,
                address(this),
                lockId,
                newMerkleRoot,
                newPubSeed,
                newTreeHeight,
                leafIndex
            )
        );
    }

    /// @notice External pure wrapper invoking WOTSPlusVerifier.verify with calldata proof layout.
    function verifyWotsProof(
        bytes32 digest,
        bytes32 pubSeed,
        bytes32 expectedRoot,
        WOTSPlusVerifier.WotsProof calldata proof
    ) external pure returns (bool) {
        return WOTSPlusVerifier.verify(digest, pubSeed, expectedRoot, proof);
    }

    function _verifyAndConsumeLeaf(
        LockPosition storage lock,
        bytes32 digest,
        uint256 leafIndex,
        bytes32[67] calldata signature,
        bytes32[] calldata merklePath
    ) internal {
        uint8 height = lock.treeHeight;
        if (merklePath.length != height) {
            revert InvalidMerklePathLength(height, merklePath.length);
        }

        uint256 maxLeaves = uint256(1) << height;
        if (leafIndex >= maxLeaves) {
            revert LeafIndexOutOfRange(leafIndex, maxLeaves);
        }

        uint256 bit = uint256(1) << leafIndex;
        uint256 bitmap = lock.usedLeafBitmap;
        if ((bitmap & bit) != 0) {
            revert LeafAlreadyUsed(leafIndex);
        }

        WOTSPlusVerifier.WotsProof memory proof = WOTSPlusVerifier.WotsProof({
            leafIndex: uint32(leafIndex),
            signature: signature,
            merklePath: merklePath
        });

        bool valid = this.verifyWotsProof(digest, lock.pubSeed, lock.merkleRoot, proof);
        if (!valid) {
            revert InvalidWotsProof();
        }

        lock.usedLeafBitmap = bitmap | bit;
    }

    function _ensureRouterPair(address baseToken, address quoteToken) internal returns (bytes32 pairId) {
        bytes32 expectedPairId = keccak256(abi.encode(baseToken, quoteToken));

        try IQuantumDexRouter(router).getPair(expectedPairId) returns (IQuantumDexRouter.Pair memory existing) {
            if (existing.exists) {
                return existing.pairId;
            }
        } catch {}

        try IQuantumDexRouter(router).createPair(baseToken, quoteToken) returns (bytes32 createdPairId) {
            return createdPairId;
        } catch {
            return bytes32(0);
        }
    }

    function _safeTransfer(address token, address to, uint256 amount) internal {
        if (token.code.length == 0) revert TransferFailed();
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(IERC20Locker.transfer.selector, to, amount)
        );
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) {
            revert TransferFailed();
        }
    }

    function _safeTransferFrom(address token, address from, address to, uint256 amount) internal {
        if (token.code.length == 0) revert TransferFailed();
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(IERC20Locker.transferFrom.selector, from, to, amount)
        );
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) {
            revert TransferFailed();
        }
    }
}

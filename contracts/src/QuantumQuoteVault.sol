// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {WOTSPlusVerifier} from "./WOTSPlusVerifier.sol";

interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IWHYPE is IERC20Minimal {
    function deposit() external payable;
    function withdraw(uint256 wad) external;
}

/// @title QuantumQuoteVault
/// @notice Post-quantum custody vault locked strictly by WOTS+ Merkle signatures.
/// @dev Deposits are permissionless ingress; withdrawals, key rotations with active balances,
///      and router settlements are authorized exclusively via WOTSPlusVerifier proofs.
contract QuantumQuoteVault {
    uint8 public constant MIN_TREE_HEIGHT = 4;
    uint8 public constant MAX_TREE_HEIGHT = 8;

    string public constant WITHDRAW_DOMAIN = "QUANTUM_VAULT_WITHDRAW_V1";
    string public constant ROTATE_DOMAIN = "QUANTUM_VAULT_ROTATE_V1";

    struct Keyset {
        bytes32 merkleRoot;
        bytes32 pubSeed;
        uint8 treeHeight;
        uint32 usedCount;
        uint256 epoch;
        bool active;
    }

    address public immutable whype;
    address public immutable deployer;
    address public router;

    uint256 private _reentrancyLock = 1;

    mapping(address => Keyset) public keysets;
    mapping(address => mapping(uint256 => uint256)) public usedLeafBitmap;
    mapping(address => mapping(address => uint256)) public vaultBalance;
    mapping(address => uint256) public nonZeroBalanceCount;

    error ReentrancyBlocked();
    error OnlyDeployer();
    error OnlyRouter();
    error RouterAlreadySet();
    error ZeroAddress();
    error ZeroAmount();
    error InvalidTreeHeight(uint8 height);
    error InvalidMerkleRoot();
    error KeysetNotActive();
    error RotationRequiresPQProof();
    error EpochMismatch(uint256 expected, uint256 actual);
    error ProofDeadlineExpired(uint256 deadline, uint256 currentTime);
    error InvalidMerklePathLength(uint256 expected, uint256 actual);
    error LeafIndexOutOfRange(uint32 leafIndex, uint32 maxLeaves);
    error LeafAlreadyUsed(uint32 leafIndex);
    error InvalidWotsProof();
    error InsufficientVaultBalance(uint256 available, uint256 required);
    error UnwrapRequiresWhype();
    error TransferFailed();
    error NativeTransferFailed();
    error DirectEthRejected();

    event RouterSet(address indexed router);
    event KeysetRegistered(
        address indexed account,
        uint256 indexed epoch,
        bytes32 merkleRoot,
        bytes32 pubSeed,
        uint8 treeHeight
    );
    event KeysetRotated(
        address indexed account,
        uint256 indexed newEpoch,
        bytes32 newMerkleRoot,
        bytes32 newPubSeed,
        uint8 newTreeHeight,
        uint32 consumedLeafIndex
    );
    event Deposited(address indexed account, address indexed token, uint256 amount);
    event PQWithdrawal(
        address indexed account,
        uint256 indexed epoch,
        address indexed token,
        uint256 amount,
        address recipient,
        uint32 leafIndex,
        bool unwrappedHype
    );

    modifier nonReentrant() {
        if (_reentrancyLock != 1) revert ReentrancyBlocked();
        _reentrancyLock = 2;
        _;
        _reentrancyLock = 1;
    }

    modifier onlyRouter() {
        if (msg.sender != router) revert OnlyRouter();
        _;
    }

    constructor(address _whype) {
        if (_whype == address(0)) revert ZeroAddress();
        whype = _whype;
        deployer = msg.sender;
    }

    receive() external payable {
        if (msg.sender != whype) revert DirectEthRejected();
    }

    /// @notice One-time router binding callable only by the deployer.
    function setRouterOnce(address _router) external {
        if (msg.sender != deployer) revert OnlyDeployer();
        if (router != address(0)) revert RouterAlreadySet();
        if (_router == address(0)) revert ZeroAddress();
        router = _router;
        emit RouterSet(_router);
    }

    /// @notice Registers a user's WOTS+ Merkle keyset.
    /// @dev Blocked if the caller already holds an active keyset with any non-zero vault balance;
    ///      in that state, rotation requires a valid WOTS+ proof via rotateKeysetWithPQProof.
    function registerKeyset(
        bytes32 merkleRoot,
        bytes32 pubSeed,
        uint8 treeHeight
    ) external {
        if (merkleRoot == bytes32(0)) revert InvalidMerkleRoot();
        if (treeHeight < MIN_TREE_HEIGHT || treeHeight > MAX_TREE_HEIGHT) {
            revert InvalidTreeHeight(treeHeight);
        }

        Keyset storage ks = keysets[msg.sender];
        if (ks.active && nonZeroBalanceCount[msg.sender] > 0) {
            revert RotationRequiresPQProof();
        }

        uint256 nextEpoch = ks.epoch + 1;
        ks.merkleRoot = merkleRoot;
        ks.pubSeed = pubSeed;
        ks.treeHeight = treeHeight;
        ks.usedCount = 0;
        ks.epoch = nextEpoch;
        ks.active = true;

        emit KeysetRegistered(msg.sender, nextEpoch, merkleRoot, pubSeed, treeHeight);
    }

    /// @notice Computes the domain-separated digest required to rotate a keyset via WOTS+.
    function rotateKeysetDigest(
        address account,
        uint256 epoch,
        bytes32 newMerkleRoot,
        bytes32 newPubSeed,
        uint8 newTreeHeight,
        uint256 deadline
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                block.chainid,
                address(this),
                ROTATE_DOMAIN,
                account,
                epoch,
                newMerkleRoot,
                newPubSeed,
                newTreeHeight,
                deadline
            )
        );
    }

    /// @notice Rotates an active keyset using a valid WOTS+ proof from the current keyset.
    /// @dev Callable by the account owner or any relayer carrying a valid PQ proof.
    function rotateKeysetWithPQProof(
        address account,
        bytes32 newMerkleRoot,
        bytes32 newPubSeed,
        uint8 newTreeHeight,
        uint256 deadline,
        WOTSPlusVerifier.WotsProof calldata proof
    ) external nonReentrant {
        if (block.timestamp > deadline) revert ProofDeadlineExpired(deadline, block.timestamp);
        if (newMerkleRoot == bytes32(0)) revert InvalidMerkleRoot();
        if (newTreeHeight < MIN_TREE_HEIGHT || newTreeHeight > MAX_TREE_HEIGHT) {
            revert InvalidTreeHeight(newTreeHeight);
        }

        Keyset storage ks = keysets[account];
        if (!ks.active) revert KeysetNotActive();

        bytes32 digest = rotateKeysetDigest(
            account,
            ks.epoch,
            newMerkleRoot,
            newPubSeed,
            newTreeHeight,
            deadline
        );
        _verifyAndConsumeLeaf(account, ks, digest, proof);

        uint256 nextEpoch = ks.epoch + 1;
        ks.merkleRoot = newMerkleRoot;
        ks.pubSeed = newPubSeed;
        ks.treeHeight = newTreeHeight;
        ks.usedCount = 0;
        ks.epoch = nextEpoch;
        ks.active = true;

        emit KeysetRotated(account, nextEpoch, newMerkleRoot, newPubSeed, newTreeHeight, proof.leafIndex);
    }

    /// @notice Deposits an ERC-20 token into msg.sender's quantum-locked vault balance.
    function deposit(address token, uint256 amount) external nonReentrant {
        if (token == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        uint256 balBefore = IERC20Minimal(token).balanceOf(address(this));
        _safeTransferFrom(token, msg.sender, address(this), amount);
        uint256 received = IERC20Minimal(token).balanceOf(address(this)) - balBefore;
        if (received == 0) revert ZeroAmount();

        _credit(msg.sender, token, received);
        emit Deposited(msg.sender, token, received);
    }

    /// @notice Wraps native HYPE into WHYPE and credits msg.sender's vault balance.
    function depositHype() external payable nonReentrant {
        if (msg.value == 0) revert ZeroAmount();
        IWHYPE(whype).deposit{value: msg.value}();
        _credit(msg.sender, whype, msg.value);
        emit Deposited(msg.sender, whype, msg.value);
    }

    /// @notice Computes the domain-separated digest required for a PQ-locked withdrawal.
    function withdrawDigest(
        address account,
        uint256 epoch,
        address token,
        uint256 amount,
        address recipient,
        uint256 deadline,
        bool unwrapHype
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                block.chainid,
                address(this),
                WITHDRAW_DOMAIN,
                account,
                epoch,
                token,
                amount,
                recipient,
                deadline,
                unwrapHype
            )
        );
    }

    /// @notice Withdraws vaulted funds using a WOTS+ Merkle signature proof.
    /// @dev Callable by anyone (user or relayer). Authorization relies exclusively on WOTSPlusVerifier.
    function withdrawWithPQProof(
        address account,
        address token,
        uint256 amount,
        address recipient,
        uint256 deadline,
        bool unwrapHype,
        WOTSPlusVerifier.WotsProof calldata proof
    ) external nonReentrant {
        if (block.timestamp > deadline) revert ProofDeadlineExpired(deadline, block.timestamp);
        if (recipient == address(0) || token == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (unwrapHype && token != whype) revert UnwrapRequiresWhype();

        Keyset storage ks = keysets[account];
        if (!ks.active) revert KeysetNotActive();

        uint256 currentEpoch = ks.epoch;
        bytes32 digest = withdrawDigest(
            account,
            currentEpoch,
            token,
            amount,
            recipient,
            deadline,
            unwrapHype
        );

        // Checks-Effects-Interactions: verify proof, burn leaf, and debit balance before transfer
        _verifyAndConsumeLeaf(account, ks, digest, proof);
        _debit(account, token, amount);

        if (unwrapHype) {
            IWHYPE(whype).withdraw(amount);
            (bool ok, ) = recipient.call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            _safeTransfer(token, recipient, amount);
        }

        emit PQWithdrawal(account, currentEpoch, token, amount, recipient, proof.leafIndex, unwrapHype);
    }

    /// @notice Verifies and burns a WOTS+ leaf on behalf of the trusted router.
    function verifyAndConsumeForRouter(
        address account,
        uint256 expectedEpoch,
        bytes32 digest,
        WOTSPlusVerifier.WotsProof calldata proof
    ) external onlyRouter returns (bytes32 merkleRoot) {
        Keyset storage ks = keysets[account];
        if (!ks.active) revert KeysetNotActive();
        if (ks.epoch != expectedEpoch) revert EpochMismatch(expectedEpoch, ks.epoch);

        _verifyAndConsumeLeaf(account, ks, digest, proof);
        return ks.merkleRoot;
    }

    /// @notice Moves vaulted funds from `from` either into `to`'s vault balance or to `to`'s external wallet.
    function transferVaultBalance(
        address from,
        address to,
        address token,
        uint256 amount,
        bool toExternalWallet
    ) external nonReentrant onlyRouter {
        if (to == address(0) || token == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        _debit(from, token, amount);

        if (toExternalWallet) {
            _safeTransfer(token, to, amount);
        } else {
            _credit(to, token, amount);
        }
    }

    /// @notice Credits tokens transferred directly into the vault by the router during RFQ settlement.
    function creditFromRouter(
        address beneficiary,
        address token,
        uint256 amount
    ) external onlyRouter {
        if (beneficiary == address(0) || token == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        _credit(beneficiary, token, amount);
    }

    /// @notice Returns true if `leafIndex` has already been consumed in `epoch` for `account`.
    function isLeafUsed(address account, uint256 epoch, uint32 leafIndex) external view returns (bool) {
        if (leafIndex >= 256) return false;
        return (usedLeafBitmap[account][epoch] & (uint256(1) << leafIndex)) != 0;
    }

    function _verifyAndConsumeLeaf(
        address account,
        Keyset storage ks,
        bytes32 digest,
        WOTSPlusVerifier.WotsProof calldata proof
    ) internal {
        uint8 height = ks.treeHeight;
        if (proof.merklePath.length != height) {
            revert InvalidMerklePathLength(height, proof.merklePath.length);
        }

        uint32 maxLeaves = uint32(1) << height;
        if (proof.leafIndex >= maxLeaves) {
            revert LeafIndexOutOfRange(proof.leafIndex, maxLeaves);
        }

        uint256 bit = uint256(1) << proof.leafIndex;
        uint256 bitmap = usedLeafBitmap[account][ks.epoch];
        if ((bitmap & bit) != 0) {
            revert LeafAlreadyUsed(proof.leafIndex);
        }

        bool valid = WOTSPlusVerifier.verify(digest, ks.pubSeed, ks.merkleRoot, proof);
        if (!valid) {
            revert InvalidWotsProof();
        }

        usedLeafBitmap[account][ks.epoch] = bitmap | bit;
        unchecked {
            ks.usedCount += 1;
        }
    }

    function _credit(address account, address token, uint256 amount) internal {
        uint256 prev = vaultBalance[account][token];
        if (prev == 0) {
            unchecked {
                nonZeroBalanceCount[account] += 1;
            }
        }
        vaultBalance[account][token] = prev + amount;
    }

    function _debit(address account, address token, uint256 amount) internal {
        uint256 prev = vaultBalance[account][token];
        if (prev < amount) revert InsufficientVaultBalance(prev, amount);
        uint256 next;
        unchecked {
            next = prev - amount;
        }
        vaultBalance[account][token] = next;
        if (next == 0) {
            unchecked {
                nonZeroBalanceCount[account] -= 1;
            }
        }
    }

    function _safeTransfer(address token, address to, uint256 amount) internal {
        if (token.code.length == 0) revert TransferFailed();
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(IERC20Minimal.transfer.selector, to, amount)
        );
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) {
            revert TransferFailed();
        }
    }

    function _safeTransferFrom(address token, address from, address to, uint256 amount) internal {
        if (token.code.length == 0) revert TransferFailed();
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(IERC20Minimal.transferFrom.selector, from, to, amount)
        );
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) {
            revert TransferFailed();
        }
    }
}

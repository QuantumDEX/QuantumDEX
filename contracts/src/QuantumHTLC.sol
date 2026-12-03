// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20HTLC {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title QuantumHTLC
/// @notice Permissionless post-quantum Hash-Time-Locked Contract (HTLC) for cross-chain atomic swaps
///         supporting both native coin (`token == address(0)`) and arbitrary ERC-20 tokens.
/// @dev Uses pure 256-bit Keccak256 hashlocks and block-timestamp timelocks with zero admin keys,
///      zero upgradeability, zero bridge multisigs, and zero ECDSA signature recovery.
contract QuantumHTLC {
    string public constant HTLC_DOMAIN = "QUANTUM_HTLC_V1";
    uint64 public constant MIN_TIMELOCK_BUFFER = 60;

    enum SwapState {
        Empty,
        Open,
        Claimed,
        Refunded
    }

    struct HTLCSwap {
        bytes32 swapId;
        address sender;
        address recipient;
        address token;
        uint256 amount;
        bytes32 hashlock;
        uint64 timelock;
        uint64 createdAt;
        uint256 targetChainId;
        bytes32 counterpartyAsset;
        SwapState state;
        bytes32 revealedPreimage;
    }

    uint256 private _reentrancyLock = 1;
    uint256 public nonce;

    mapping(bytes32 => HTLCSwap) public swaps;
    bytes32[] public swapIds;
    mapping(bytes32 => bytes32[]) private _swapIdsByHashlock;

    error ReentrancyBlocked();
    error ZeroAddress();
    error ZeroAmount();
    error InvalidHashlock();
    error TimelockTooSoon(uint64 timelock, uint256 minTimelock);
    error SwapAlreadyExists(bytes32 swapId);
    error SwapNotOpen(bytes32 swapId, SwapState currentState);
    error SwapExpired(uint64 timelock, uint256 currentTime);
    error SwapNotExpired(uint64 timelock, uint256 currentTime);
    error InvalidPreimage(bytes32 expectedHashlock, bytes32 actualHashlock);
    error TransferFailed();

    event HTLCLocked(
        bytes32 indexed swapId,
        bytes32 indexed hashlock,
        address indexed sender,
        address recipient,
        address token,
        uint256 amount,
        uint64 timelock,
        uint256 targetChainId,
        bytes32 counterpartyAsset
    );

    event HTLCClaimed(
        bytes32 indexed swapId,
        bytes32 preimage,
        address indexed recipient,
        address indexed relayer
    );

    event HTLCRefunded(
        bytes32 indexed swapId,
        address indexed sender,
        address indexed relayer
    );

    modifier nonReentrant() {
        if (_reentrancyLock != 1) revert ReentrancyBlocked();
        _reentrancyLock = 2;
        _;
        _reentrancyLock = 1;
    }

    /// @notice Locks native coins under a 256-bit Keccak256 hashlock and timelock.
    function lockNative(
        address recipient,
        bytes32 hashlock,
        uint64 timelock,
        uint256 targetChainId,
        bytes32 counterpartyAsset
    ) external payable nonReentrant returns (bytes32 swapId) {
        if (msg.value == 0) revert ZeroAmount();
        if (recipient == address(0)) revert ZeroAddress();
        if (hashlock == bytes32(0)) revert InvalidHashlock();
        if (uint256(timelock) <= block.timestamp + MIN_TIMELOCK_BUFFER) {
            revert TimelockTooSoon(timelock, block.timestamp + MIN_TIMELOCK_BUFFER);
        }

        swapId = keccak256(
            abi.encode(
                HTLC_DOMAIN,
                block.chainid,
                address(this),
                msg.sender,
                recipient,
                address(0),
                msg.value,
                hashlock,
                timelock,
                nonce++
            )
        );
        if (swaps[swapId].state != SwapState.Empty) revert SwapAlreadyExists(swapId);

        swaps[swapId] = HTLCSwap({
            swapId: swapId,
            sender: msg.sender,
            recipient: recipient,
            token: address(0),
            amount: msg.value,
            hashlock: hashlock,
            timelock: timelock,
            createdAt: uint64(block.timestamp),
            targetChainId: targetChainId,
            counterpartyAsset: counterpartyAsset,
            state: SwapState.Open,
            revealedPreimage: bytes32(0)
        });
        swapIds.push(swapId);
        _swapIdsByHashlock[hashlock].push(swapId);

        emit HTLCLocked(
            swapId,
            hashlock,
            msg.sender,
            recipient,
            address(0),
            msg.value,
            timelock,
            targetChainId,
            counterpartyAsset
        );
    }

    /// @notice Locks ERC-20 tokens (supporting non-bool and fee-on-transfer tokens) under a hashlock and timelock.
    function lockERC20(
        address token,
        uint256 amount,
        address recipient,
        bytes32 hashlock,
        uint64 timelock,
        uint256 targetChainId,
        bytes32 counterpartyAsset
    ) external nonReentrant returns (bytes32 swapId) {
        if (token == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (recipient == address(0)) revert ZeroAddress();
        if (hashlock == bytes32(0)) revert InvalidHashlock();
        if (uint256(timelock) <= block.timestamp + MIN_TIMELOCK_BUFFER) {
            revert TimelockTooSoon(timelock, block.timestamp + MIN_TIMELOCK_BUFFER);
        }

        uint256 balBefore = IERC20HTLC(token).balanceOf(address(this));
        _safeTransferFrom(token, msg.sender, address(this), amount);
        uint256 received = IERC20HTLC(token).balanceOf(address(this)) - balBefore;
        if (received == 0) revert ZeroAmount();

        swapId = keccak256(
            abi.encode(
                HTLC_DOMAIN,
                block.chainid,
                address(this),
                msg.sender,
                recipient,
                token,
                received,
                hashlock,
                timelock,
                nonce++
            )
        );
        if (swaps[swapId].state != SwapState.Empty) revert SwapAlreadyExists(swapId);

        swaps[swapId] = HTLCSwap({
            swapId: swapId,
            sender: msg.sender,
            recipient: recipient,
            token: token,
            amount: received,
            hashlock: hashlock,
            timelock: timelock,
            createdAt: uint64(block.timestamp),
            targetChainId: targetChainId,
            counterpartyAsset: counterpartyAsset,
            state: SwapState.Open,
            revealedPreimage: bytes32(0)
        });
        swapIds.push(swapId);
        _swapIdsByHashlock[hashlock].push(swapId);

        emit HTLCLocked(
            swapId,
            hashlock,
            msg.sender,
            recipient,
            token,
            received,
            timelock,
            targetChainId,
            counterpartyAsset
        );
    }

    /// @notice Claims an open HTLC swap by revealing the 256-bit Keccak256 preimage.
    /// @dev Permissionless relay: anyone may submit a valid preimage; funds transfer strictly to `swap.recipient`.
    function claim(bytes32 swapId, bytes32 preimage) external nonReentrant {
        HTLCSwap storage swap = swaps[swapId];
        if (swap.state != SwapState.Open) revert SwapNotOpen(swapId, swap.state);
        if (block.timestamp >= swap.timelock) revert SwapExpired(swap.timelock, block.timestamp);

        bytes32 computedHashlock = keccak256(abi.encodePacked(preimage));
        if (computedHashlock != swap.hashlock) {
            revert InvalidPreimage(swap.hashlock, computedHashlock);
        }

        swap.state = SwapState.Claimed;
        swap.revealedPreimage = preimage;

        address recipient = swap.recipient;
        address token = swap.token;
        uint256 amount = swap.amount;

        if (token == address(0)) {
            _safeTransferNative(recipient, amount);
        } else {
            _safeTransfer(token, recipient, amount);
        }

        emit HTLCClaimed(swapId, preimage, recipient, msg.sender);
    }

    /// @notice Refunds an expired open HTLC swap back to its immutable `sender`.
    /// @dev Permissionless relay: anyone may trigger refund after `timelock`; funds return strictly to `swap.sender`.
    function refund(bytes32 swapId) external nonReentrant {
        HTLCSwap storage swap = swaps[swapId];
        if (swap.state != SwapState.Open) revert SwapNotOpen(swapId, swap.state);
        if (block.timestamp < swap.timelock) revert SwapNotExpired(swap.timelock, block.timestamp);

        swap.state = SwapState.Refunded;

        address sender = swap.sender;
        address token = swap.token;
        uint256 amount = swap.amount;

        if (token == address(0)) {
            _safeTransferNative(sender, amount);
        } else {
            _safeTransfer(token, sender, amount);
        }

        emit HTLCRefunded(swapId, sender, msg.sender);
    }

    /// @notice Total number of created HTLC swaps.
    function swapCount() external view returns (uint256) {
        return swapIds.length;
    }

    /// @notice Returns a single HTLC swap by `swapId`.
    function getSwap(bytes32 swapId) external view returns (HTLCSwap memory) {
        return swaps[swapId];
    }

    /// @notice Paginated enumeration of HTLC swaps.
    function getSwaps(uint256 offset, uint256 limit) external view returns (HTLCSwap[] memory result) {
        uint256 total = swapIds.length;
        if (offset >= total || limit == 0) {
            return new HTLCSwap[](0);
        }
        uint256 remaining = total - offset;
        uint256 count = limit < remaining ? limit : remaining;
        result = new HTLCSwap[](count);
        for (uint256 i = 0; i < count; ++i) {
            result[i] = swaps[swapIds[offset + i]];
        }
    }

    /// @notice Returns all swap IDs indexed under a given `hashlock`.
    function getSwapIdsByHashlock(bytes32 hashlock) external view returns (bytes32[] memory) {
        return _swapIdsByHashlock[hashlock];
    }

    /// @notice Computes the 256-bit Keccak256 hashlock for a 32-byte `preimage`.
    function computeHashlock(bytes32 preimage) external pure returns (bytes32) {
        return keccak256(abi.encodePacked(preimage));
    }

    function _safeTransferNative(address to, uint256 amount) internal {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    function _safeTransfer(address token, address to, uint256 amount) internal {
        if (token.code.length == 0) revert TransferFailed();
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(IERC20HTLC.transfer.selector, to, amount)
        );
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) {
            revert TransferFailed();
        }
    }

    function _safeTransferFrom(address token, address from, address to, uint256 amount) internal {
        if (token.code.length == 0) revert TransferFailed();
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(IERC20HTLC.transferFrom.selector, from, to, amount)
        );
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) {
            revert TransferFailed();
        }
    }
}

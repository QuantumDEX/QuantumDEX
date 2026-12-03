// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {WOTSPlusVerifier} from "./WOTSPlusVerifier.sol";
import {QuantumQuoteVault, IERC20Minimal} from "./QuantumQuoteVault.sol";

/// @title QuantumDexRouter
/// @notice Permissionless quote-pair registry and Post-Quantum WOTS+ RFQ settlement router.
contract QuantumDexRouter {
    string public constant QUOTE_DOMAIN = "QUANTUM_DEX_QUOTE_V1";
    string public constant CANCEL_DOMAIN = "QUANTUM_DEX_CANCEL_V1";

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

    struct QuantumQuote {
        address maker;
        uint256 keyEpoch;
        address baseToken;
        address quoteToken;
        bool makerSellsBase;
        uint256 baseAmount;
        uint256 quoteAmount;
        uint256 expiry;
        uint256 salt;
    }

    QuantumQuoteVault public immutable vault;
    address public immutable whype;

    uint256 private _reentrancyLock = 1;

    mapping(bytes32 => Pair) public pairs;
    bytes32[] public pairIds;
    mapping(bytes32 => bool) public consumedQuotes;

    error ReentrancyBlocked();
    error ZeroAddress();
    error IdenticalTokens();
    error PairAlreadyExists(bytes32 pairId);
    error PairNotFound(bytes32 pairId);
    error ZeroAmount();
    error QuoteExpired(uint256 expiry, uint256 currentTime);
    error QuoteAlreadyConsumed(bytes32 digest);
    error TransferFailed();
    error ExactPaymentNotReceived(uint256 expected, uint256 actual);

    event PairCreated(
        bytes32 indexed pairId,
        address indexed baseToken,
        address indexed quoteToken,
        address creator
    );

    event QuantumQuoteSettled(
        bytes32 indexed digest,
        bytes32 indexed pairId,
        address indexed maker,
        address taker,
        uint32 leafIndex,
        bytes32 merkleRoot,
        uint256 baseAmount,
        uint256 quoteAmount
    );

    event QuantumQuoteCancelled(
        bytes32 indexed digest,
        address indexed maker,
        uint32 leafIndex,
        bytes32 merkleRoot
    );

    modifier nonReentrant() {
        if (_reentrancyLock != 1) revert ReentrancyBlocked();
        _reentrancyLock = 2;
        _;
        _reentrancyLock = 1;
    }

    constructor(QuantumQuoteVault _vault, address _whype) {
        if (address(_vault) == address(0) || _whype == address(0)) revert ZeroAddress();
        vault = _vault;
        whype = _whype;
    }

    /// @notice Permissionlessly creates a new quote pair for (baseToken, quoteToken).
    function createPair(address baseToken, address quoteToken) external returns (bytes32 pairId) {
        if (baseToken == address(0) || quoteToken == address(0)) revert ZeroAddress();
        if (baseToken == quoteToken) revert IdenticalTokens();

        pairId = keccak256(abi.encode(baseToken, quoteToken));
        if (pairs[pairId].exists) revert PairAlreadyExists(pairId);

        pairs[pairId] = Pair({
            pairId: pairId,
            baseToken: baseToken,
            quoteToken: quoteToken,
            creator: msg.sender,
            createdAt: uint64(block.timestamp),
            totalFills: 0,
            cumulativeBaseVolume: 0,
            cumulativeQuoteVolume: 0,
            exists: true
        });
        pairIds.push(pairId);

        emit PairCreated(pairId, baseToken, quoteToken, msg.sender);
    }

    /// @notice Total number of registered pairs.
    function pairCount() external view returns (uint256) {
        return pairIds.length;
    }

    /// @notice Fetches a single pair by its pairId.
    function getPair(bytes32 pairId) external view returns (Pair memory) {
        return pairs[pairId];
    }

    /// @notice Paginated enumeration of registered pairs.
    function getPairs(uint256 offset, uint256 limit) external view returns (Pair[] memory result) {
        uint256 total = pairIds.length;
        if (offset >= total || limit == 0) {
            return new Pair[](0);
        }
        uint256 remaining = total - offset;
        uint256 count = limit < remaining ? limit : remaining;
        result = new Pair[](count);
        for (uint256 i = 0; i < count; ++i) {
            result[i] = pairs[pairIds[offset + i]];
        }
    }

    /// @notice Computes the domain-separated WOTS+ digest for a QuantumQuote.
    function quoteDigest(QuantumQuote calldata q) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                block.chainid,
                address(this),
                QUOTE_DOMAIN,
                q.maker,
                q.keyEpoch,
                q.baseToken,
                q.quoteToken,
                q.makerSellsBase,
                q.baseAmount,
                q.quoteAmount,
                q.expiry,
                q.salt
            )
        );
    }

    /// @notice Computes the domain-separated WOTS+ digest for cancelling a QuantumQuote.
    function cancelDigest(QuantumQuote calldata q) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                block.chainid,
                address(this),
                CANCEL_DOMAIN,
                q.maker,
                q.keyEpoch,
                q.baseToken,
                q.quoteToken,
                q.makerSellsBase,
                q.baseAmount,
                q.quoteAmount,
                q.expiry,
                q.salt
            )
        );
    }

    /// @notice Settles a WOTS+-signed maker RFQ quote atomically against the maker's PQ vault.
    function fillQuantumQuote(
        QuantumQuote calldata q,
        WOTSPlusVerifier.WotsProof calldata makerProof,
        bool takerDepositsIntoVault
    ) external nonReentrant {
        if (block.timestamp > q.expiry) revert QuoteExpired(q.expiry, block.timestamp);
        if (q.baseAmount == 0 || q.quoteAmount == 0) revert ZeroAmount();

        bytes32 pairId = keccak256(abi.encode(q.baseToken, q.quoteToken));
        Pair storage pair = pairs[pairId];
        if (!pair.exists) revert PairNotFound(pairId);

        bytes32 digest = quoteDigest(q);
        if (consumedQuotes[digest]) revert QuoteAlreadyConsumed(digest);

        consumedQuotes[digest] = true;
        unchecked {
            pair.totalFills += 1;
        }
        pair.cumulativeBaseVolume += q.baseAmount;
        pair.cumulativeQuoteVolume += q.quoteAmount;

        bytes32 merkleRoot = vault.verifyAndConsumeForRouter(q.maker, q.keyEpoch, digest, makerProof);

        address makerSellToken;
        uint256 makerSellAmount;
        address takerPayToken;
        uint256 takerPayAmount;

        if (q.makerSellsBase) {
            makerSellToken = q.baseToken;
            makerSellAmount = q.baseAmount;
            takerPayToken = q.quoteToken;
            takerPayAmount = q.quoteAmount;
        } else {
            makerSellToken = q.quoteToken;
            makerSellAmount = q.quoteAmount;
            takerPayToken = q.baseToken;
            takerPayAmount = q.baseAmount;
        }

        // Release maker's sold leg from vault to taker (either external wallet or taker's PQ vault)
        vault.transferVaultBalance(
            q.maker,
            msg.sender,
            makerSellToken,
            makerSellAmount,
            !takerDepositsIntoVault
        );

        // Pull taker's payment leg directly into vault and credit maker's PQ-locked balance
        uint256 vaultBalBefore = IERC20Minimal(takerPayToken).balanceOf(address(vault));
        _safeTransferFrom(takerPayToken, msg.sender, address(vault), takerPayAmount);
        uint256 received = IERC20Minimal(takerPayToken).balanceOf(address(vault)) - vaultBalBefore;
        if (received != takerPayAmount) revert ExactPaymentNotReceived(takerPayAmount, received);
        vault.creditFromRouter(q.maker, takerPayToken, takerPayAmount);

        emit QuantumQuoteSettled(
            digest,
            pairId,
            q.maker,
            msg.sender,
            makerProof.leafIndex,
            merkleRoot,
            q.baseAmount,
            q.quoteAmount
        );
    }

    /// @notice Cancels an unfilled quote using a WOTS+ proof over the cancel domain digest.
    function cancelQuoteWithPQProof(
        QuantumQuote calldata q,
        WOTSPlusVerifier.WotsProof calldata makerProof
    ) external nonReentrant {
        bytes32 qDigest = quoteDigest(q);
        if (consumedQuotes[qDigest]) revert QuoteAlreadyConsumed(qDigest);

        bytes32 cDigest = cancelDigest(q);
        bytes32 merkleRoot = vault.verifyAndConsumeForRouter(q.maker, q.keyEpoch, cDigest, makerProof);
        consumedQuotes[qDigest] = true;

        emit QuantumQuoteCancelled(qDigest, q.maker, makerProof.leafIndex, merkleRoot);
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

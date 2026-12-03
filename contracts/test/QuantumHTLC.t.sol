// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {QuantumHTLC} from "../src/QuantumHTLC.sol";

contract HTLCMockERC20 {
    string public name;
    string public symbol;
    uint8 public decimals;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(string memory _name, string memory _symbol, uint8 _decimals) {
        name = _name;
        symbol = _symbol;
        decimals = _decimals;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "INSUFFICIENT_BALANCE");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= amount, "INSUFFICIENT_ALLOWANCE");
            allowance[from][msg.sender] = allowed - amount;
        }
        require(balanceOf[from] >= amount, "INSUFFICIENT_BALANCE");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// @dev Non-standard ERC-20 that returns no bool and charges a 2% transferFrom fee.
contract HTLCFeeNoReturnERC20 {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external {
        allowance[msg.sender][spender] = amount;
    }

    function transfer(address to, uint256 amount) external {
        require(balanceOf[msg.sender] >= amount, "INSUFFICIENT_BALANCE");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
    }

    function transferFrom(address from, address to, uint256 amount) external {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= amount, "INSUFFICIENT_ALLOWANCE");
            allowance[from][msg.sender] = allowed - amount;
        }
        require(balanceOf[from] >= amount, "INSUFFICIENT_BALANCE");
        uint256 fee = (amount * 200) / 10_000;
        balanceOf[from] -= amount;
        balanceOf[to] += (amount - fee);
    }
}

contract ReentrantNativeReceiver {
    QuantumHTLC public immutable htlc;
    bytes32 public targetSwapId;
    bytes32 public targetPreimage;
    bool public attemptedReentry;
    bool public reentryReverted;

    constructor(QuantumHTLC _htlc) {
        htlc = _htlc;
    }

    function arm(bytes32 swapId, bytes32 preimage) external {
        targetSwapId = swapId;
        targetPreimage = preimage;
    }

    receive() external payable {
        if (!attemptedReentry) {
            attemptedReentry = true;
            try htlc.claim(targetSwapId, targetPreimage) {
                reentryReverted = false;
            } catch {
                reentryReverted = true;
            }
        }
    }
}

contract QuantumHTLCTest is Test {
    QuantumHTLC internal htlcElysium;
    QuantumHTLC internal htlcBase;

    HTLCMockERC20 internal qntm;
    HTLCMockERC20 internal baseUsdc;
    HTLCFeeNoReturnERC20 internal feeToken;

    address internal alice = address(0xA11CE);
    address internal bob = address(0xB0B);
    address internal relayer = address(0xC0FFEE);
    address internal attacker = address(0xBAD);

    uint256 internal constant ELYSIUM_CHAIN_ID = 99901;
    uint256 internal constant BASE_CHAIN_ID = 8453;

    function setUp() public {
        vm.chainId(ELYSIUM_CHAIN_ID);
        vm.warp(1_760_000_000);

        htlcElysium = new QuantumHTLC();
        qntm = new HTLCMockERC20("Quantum Token", "QNTM", 18);
        feeToken = new HTLCFeeNoReturnERC20();

        vm.deal(alice, 100 ether);
        vm.deal(bob, 100 ether);
        vm.deal(relayer, 10 ether);

        qntm.mint(alice, 1_000_000 ether);
        feeToken.mint(alice, 100_000 ether);

        // Simulated remote Base (8453) HTLC deployment
        vm.chainId(BASE_CHAIN_ID);
        htlcBase = new QuantumHTLC();
        baseUsdc = new HTLCMockERC20("USD Coin", "USDC", 6);
        baseUsdc.mint(bob, 1_000_000e6);

        // Return to Elysium (99901) as default chain
        vm.chainId(ELYSIUM_CHAIN_ID);
    }

    // -------------------------------------------------------------------------
    // Test 1: Native HYPE atomic swap
    // -------------------------------------------------------------------------

    function test_NativeAtomicSwap_LockWrongPreimageRelayerClaimAndNoDoubleClaim() public {
        bytes32 preimage = keccak256("quantum-native-secret-preimage-v1");
        bytes32 hashlock = htlcElysium.computeHashlock(preimage);
        assertEq(hashlock, keccak256(abi.encodePacked(preimage)));

        uint64 timelock = uint64(block.timestamp + 2 hours);
        bytes32 counterpartyAsset = bytes32(uint256(uint160(address(baseUsdc))));
        uint256 lockAmount = 5 ether;

        uint256 aliceBalBefore = alice.balance;
        uint256 bobBalBefore = bob.balance;

        vm.prank(alice);
        bytes32 swapId = htlcElysium.lockNative{value: lockAmount}(
            bob,
            hashlock,
            timelock,
            BASE_CHAIN_ID,
            counterpartyAsset
        );

        assertEq(alice.balance, aliceBalBefore - lockAmount);
        assertEq(address(htlcElysium).balance, lockAmount);
        assertEq(htlcElysium.swapCount(), 1);

        QuantumHTLC.HTLCSwap memory swap = htlcElysium.getSwap(swapId);
        assertEq(swap.swapId, swapId);
        assertEq(swap.sender, alice);
        assertEq(swap.recipient, bob);
        assertEq(swap.token, address(0));
        assertEq(swap.amount, lockAmount);
        assertEq(swap.hashlock, hashlock);
        assertEq(swap.timelock, timelock);
        assertEq(swap.createdAt, uint64(block.timestamp));
        assertEq(swap.targetChainId, BASE_CHAIN_ID);
        assertEq(swap.counterpartyAsset, counterpartyAsset);
        assertEq(uint8(swap.state), uint8(QuantumHTLC.SwapState.Open));
        assertEq(swap.revealedPreimage, bytes32(0));

        bytes32[] memory byHashlock = htlcElysium.getSwapIdsByHashlock(hashlock);
        assertEq(byHashlock.length, 1);
        assertEq(byHashlock[0], swapId);

        // Wrong preimage must revert
        bytes32 wrongPreimage = keccak256("wrong-preimage");
        bytes32 wrongHash = htlcElysium.computeHashlock(wrongPreimage);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(QuantumHTLC.InvalidPreimage.selector, hashlock, wrongHash));
        htlcElysium.claim(swapId, wrongPreimage);

        // Claim via unrelated third-party relayer — funds MUST go strictly to bob
        uint256 relayerBalBefore = relayer.balance;
        vm.expectEmit(true, true, true, true, address(htlcElysium));
        emit QuantumHTLC.HTLCClaimed(swapId, preimage, bob, relayer);

        vm.prank(relayer);
        htlcElysium.claim(swapId, preimage);

        assertEq(bob.balance, bobBalBefore + lockAmount);
        assertEq(relayer.balance, relayerBalBefore);
        assertEq(address(htlcElysium).balance, 0);

        QuantumHTLC.HTLCSwap memory claimed = htlcElysium.getSwap(swapId);
        assertEq(uint8(claimed.state), uint8(QuantumHTLC.SwapState.Claimed));
        assertEq(claimed.revealedPreimage, preimage);

        // Double-claim must revert
        vm.prank(relayer);
        vm.expectRevert(
            abi.encodeWithSelector(QuantumHTLC.SwapNotOpen.selector, swapId, QuantumHTLC.SwapState.Claimed)
        );
        htlcElysium.claim(swapId, preimage);
    }

    // -------------------------------------------------------------------------
    // Test 2: ERC-20 atomic swap (standard + non-bool / fee-on-transfer safety)
    // -------------------------------------------------------------------------

    function test_ERC20AtomicSwap_StandardAndFeeOnTransferNoBoolSafety() public {
        bytes32 preimageStd = keccak256("quantum-erc20-std-preimage");
        bytes32 hashlockStd = htlcElysium.computeHashlock(preimageStd);
        uint64 timelock = uint64(block.timestamp + 4 hours);
        uint256 stdAmount = 25_000 ether;

        // 1. Standard ERC-20 swap
        vm.startPrank(alice);
        qntm.approve(address(htlcElysium), stdAmount);
        bytes32 stdSwapId = htlcElysium.lockERC20(
            address(qntm),
            stdAmount,
            bob,
            hashlockStd,
            timelock,
            BASE_CHAIN_ID,
            bytes32(uint256(uint160(address(baseUsdc))))
        );
        vm.stopPrank();

        assertEq(qntm.balanceOf(address(htlcElysium)), stdAmount);
        assertEq(htlcElysium.getSwap(stdSwapId).amount, stdAmount);

        vm.expectEmit(true, true, true, true, address(htlcElysium));
        emit QuantumHTLC.HTLCClaimed(stdSwapId, preimageStd, bob, relayer);

        vm.prank(relayer);
        htlcElysium.claim(stdSwapId, preimageStd);

        assertEq(qntm.balanceOf(bob), stdAmount);
        assertEq(htlcElysium.getSwap(stdSwapId).revealedPreimage, preimageStd);

        // 2. Non-bool / 2% fee-on-transfer ERC-20 swap
        bytes32 preimageFee = keccak256("quantum-erc20-fee-preimage");
        bytes32 hashlockFee = htlcElysium.computeHashlock(preimageFee);
        uint256 nominalAmount = 10_000 ether;
        uint256 expectedReceived = 9_800 ether; // 2% fee deducted on transferFrom

        vm.startPrank(alice);
        feeToken.approve(address(htlcElysium), nominalAmount);
        bytes32 feeSwapId = htlcElysium.lockERC20(
            address(feeToken),
            nominalAmount,
            bob,
            hashlockFee,
            timelock,
            42161,
            bytes32(uint256(uint160(address(0x1234))))
        );
        vm.stopPrank();

        QuantumHTLC.HTLCSwap memory feeSwap = htlcElysium.getSwap(feeSwapId);
        assertEq(feeSwap.amount, expectedReceived, "must store exact balance-delta received");
        assertEq(feeToken.balanceOf(address(htlcElysium)), expectedReceived);

        vm.expectEmit(true, true, true, true, address(htlcElysium));
        emit QuantumHTLC.HTLCClaimed(feeSwapId, preimageFee, bob, relayer);

        vm.prank(relayer);
        htlcElysium.claim(feeSwapId, preimageFee);

        assertEq(feeToken.balanceOf(bob), expectedReceived);
        assertEq(feeToken.balanceOf(address(htlcElysium)), 0);
        assertEq(uint8(htlcElysium.getSwap(feeSwapId).state), uint8(QuantumHTLC.SwapState.Claimed));
        assertEq(htlcElysium.getSwap(feeSwapId).revealedPreimage, preimageFee);
    }

    // -------------------------------------------------------------------------
    // Test 3: Refund path (native + ERC-20, timelock boundaries, relayer refund)
    // -------------------------------------------------------------------------

    function test_RefundPath_RejectBeforeTimelockRejectLateClaimSucceedViaRelayer() public {
        bytes32 preimage = keccak256("quantum-refund-test-preimage");
        bytes32 hashlock = htlcElysium.computeHashlock(preimage);
        uint64 timelock = uint64(block.timestamp + 1 hours);

        // Lock native HYPE
        uint256 nativeAmount = 3 ether;
        uint256 aliceNativeBefore = alice.balance;
        vm.prank(alice);
        bytes32 nativeSwapId = htlcElysium.lockNative{value: nativeAmount}(
            bob,
            hashlock,
            timelock,
            1,
            bytes32(0)
        );

        // Lock ERC-20 QNTM
        uint256 tokenAmount = 50_000 ether;
        uint256 aliceTokenBefore = qntm.balanceOf(alice);
        vm.startPrank(alice);
        qntm.approve(address(htlcElysium), tokenAmount);
        bytes32 tokenSwapId = htlcElysium.lockERC20(
            address(qntm),
            tokenAmount,
            bob,
            hashlock,
            timelock,
            1,
            bytes32(0)
        );
        vm.stopPrank();

        // Both swaps indexed under the shared hashlock
        bytes32[] memory indexedSwaps = htlcElysium.getSwapIdsByHashlock(hashlock);
        assertEq(indexedSwaps.length, 2);
        assertEq(indexedSwaps[0], nativeSwapId);
        assertEq(indexedSwaps[1], tokenSwapId);

        // Refund must revert before timelock (even 1 second prior)
        vm.warp(timelock - 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumHTLC.SwapNotExpired.selector, timelock, timelock - 1));
        htlcElysium.refund(nativeSwapId);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(QuantumHTLC.SwapNotExpired.selector, timelock, timelock - 1));
        htlcElysium.refund(tokenSwapId);

        // Warp to exact timelock -> claim MUST revert
        vm.warp(timelock);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(QuantumHTLC.SwapExpired.selector, timelock, timelock));
        htlcElysium.claim(nativeSwapId, preimage);

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(QuantumHTLC.SwapExpired.selector, timelock, timelock));
        htlcElysium.claim(tokenSwapId, preimage);

        // Refund succeeds via unrelated relayer and returns funds strictly to immutable sender (alice)
        uint256 relayerNativeBefore = relayer.balance;

        vm.expectEmit(true, true, true, true, address(htlcElysium));
        emit QuantumHTLC.HTLCRefunded(nativeSwapId, alice, relayer);
        vm.prank(relayer);
        htlcElysium.refund(nativeSwapId);

        vm.expectEmit(true, true, true, true, address(htlcElysium));
        emit QuantumHTLC.HTLCRefunded(tokenSwapId, alice, relayer);
        vm.prank(relayer);
        htlcElysium.refund(tokenSwapId);

        assertEq(alice.balance, aliceNativeBefore);
        assertEq(qntm.balanceOf(alice), aliceTokenBefore);
        assertEq(relayer.balance, relayerNativeBefore);
        assertEq(uint8(htlcElysium.getSwap(nativeSwapId).state), uint8(QuantumHTLC.SwapState.Refunded));
        assertEq(uint8(htlcElysium.getSwap(tokenSwapId).state), uint8(QuantumHTLC.SwapState.Refunded));

        // Double refund must revert
        vm.prank(relayer);
        vm.expectRevert(
            abi.encodeWithSelector(QuantumHTLC.SwapNotOpen.selector, nativeSwapId, QuantumHTLC.SwapState.Refunded)
        );
        htlcElysium.refund(nativeSwapId);
    }

    // -------------------------------------------------------------------------
    // Test 4: Two-leg simulated cross-chain atomic swap (Elysium 99901 <-> Base 8453)
    // -------------------------------------------------------------------------

    function test_CrossChainTwoLegAtomicSwap_ElysiumAndBase() public {
        // Alice generates a 256-bit secret preimage and its Keccak256 hashlock
        bytes32 secretPreimage = keccak256(abi.encodePacked("alice-post-quantum-atomic-swap-secret", uint256(42)));
        bytes32 sharedHashlock = htlcElysium.computeHashlock(secretPreimage);
        assertEq(sharedHashlock, htlcBase.computeHashlock(secretPreimage));

        // Timelock asymmetry: Initiator (Alice on Elysium) uses longer timelock (6h),
        // Counterparty (Bob on Base) uses shorter timelock (3h).
        uint64 aliceTimelock = uint64(block.timestamp + 6 hours);
        uint64 bobTimelock = uint64(block.timestamp + 3 hours);

        uint256 aliceElysiumAmount = 10 ether; // Native HYPE on Elysium (99901)
        uint256 bobBaseAmount = 250e6;         // 250 USDC on Base (8453)

        uint256 bobElysiumBefore = bob.balance;
        uint256 aliceBaseUsdcBefore = baseUsdc.balanceOf(alice);

        // Step 1: Alice locks 10 HYPE on Elysium (99901) for Bob
        vm.chainId(ELYSIUM_CHAIN_ID);
        vm.prank(alice);
        bytes32 elysiumSwapId = htlcElysium.lockNative{value: aliceElysiumAmount}(
            bob,
            sharedHashlock,
            aliceTimelock,
            BASE_CHAIN_ID,
            bytes32(uint256(uint160(address(baseUsdc))))
        );

        // Step 2: Bob observes Alice's Elysium swap and locks 250 USDC on Base (8453) for Alice
        // using the exact same hashlock and a shorter timelock.
        vm.chainId(BASE_CHAIN_ID);
        vm.startPrank(bob);
        baseUsdc.approve(address(htlcBase), bobBaseAmount);
        bytes32 baseSwapId = htlcBase.lockERC20(
            address(baseUsdc),
            bobBaseAmount,
            alice,
            sharedHashlock,
            bobTimelock,
            ELYSIUM_CHAIN_ID,
            bytes32(0) // native HYPE on Elysium
        );
        vm.stopPrank();

        // Swap IDs across chains are distinct even with shared hashlock
        assertTrue(elysiumSwapId != baseSwapId);

        // Step 3: Alice claims Bob's Base leg by revealing `secretPreimage` on Base
        vm.chainId(BASE_CHAIN_ID);
        vm.prank(alice);
        htlcBase.claim(baseSwapId, secretPreimage);

        assertEq(baseUsdc.balanceOf(alice), aliceBaseUsdcBefore + bobBaseAmount);

        // Step 4: Bob reads `revealedPreimage` directly from on-chain state on Base
        bytes32 observedPreimage = htlcBase.getSwap(baseSwapId).revealedPreimage;
        assertEq(observedPreimage, secretPreimage);

        // Step 5: Bob (or any relayer) submits `observedPreimage` on Elysium (99901) to claim Alice's leg
        vm.chainId(ELYSIUM_CHAIN_ID);
        vm.prank(bob);
        htlcElysium.claim(elysiumSwapId, observedPreimage);

        assertEq(bob.balance, bobElysiumBefore + aliceElysiumAmount);

        // Verify both legs are Claimed with matching revealedPreimage
        QuantumHTLC.HTLCSwap memory elysiumFinal = htlcElysium.getSwap(elysiumSwapId);
        QuantumHTLC.HTLCSwap memory baseFinal = htlcBase.getSwap(baseSwapId);
        assertEq(uint8(elysiumFinal.state), uint8(QuantumHTLC.SwapState.Claimed));
        assertEq(uint8(baseFinal.state), uint8(QuantumHTLC.SwapState.Claimed));
        assertEq(elysiumFinal.revealedPreimage, secretPreimage);
        assertEq(baseFinal.revealedPreimage, secretPreimage);
    }

    // -------------------------------------------------------------------------
    // Test 5: Input validation guards, pagination, and reentrancy protection
    // -------------------------------------------------------------------------

    function test_ValidationGuardsPaginationAndReentrancyProtection() public {
        bytes32 preimage = keccak256("guard-test-preimage");
        bytes32 hashlock = htlcElysium.computeHashlock(preimage);
        uint64 validTimelock = uint64(block.timestamp + 61);
        uint64 tooSoonTimelock = uint64(block.timestamp + 60);

        // lockNative guards
        vm.startPrank(alice);
        vm.expectRevert(QuantumHTLC.ZeroAmount.selector);
        htlcElysium.lockNative{value: 0}(bob, hashlock, validTimelock, BASE_CHAIN_ID, bytes32(0));

        vm.expectRevert(QuantumHTLC.ZeroAddress.selector);
        htlcElysium.lockNative{value: 1 ether}(address(0), hashlock, validTimelock, BASE_CHAIN_ID, bytes32(0));

        vm.expectRevert(QuantumHTLC.InvalidHashlock.selector);
        htlcElysium.lockNative{value: 1 ether}(bob, bytes32(0), validTimelock, BASE_CHAIN_ID, bytes32(0));

        vm.expectRevert(
            abi.encodeWithSelector(QuantumHTLC.TimelockTooSoon.selector, tooSoonTimelock, block.timestamp + 60)
        );
        htlcElysium.lockNative{value: 1 ether}(bob, hashlock, tooSoonTimelock, BASE_CHAIN_ID, bytes32(0));

        // lockERC20 guards
        vm.expectRevert(QuantumHTLC.ZeroAddress.selector);
        htlcElysium.lockERC20(address(0), 100, bob, hashlock, validTimelock, BASE_CHAIN_ID, bytes32(0));

        vm.expectRevert(QuantumHTLC.ZeroAmount.selector);
        htlcElysium.lockERC20(address(qntm), 0, bob, hashlock, validTimelock, BASE_CHAIN_ID, bytes32(0));

        vm.expectRevert(QuantumHTLC.ZeroAddress.selector);
        htlcElysium.lockERC20(address(qntm), 100, address(0), hashlock, validTimelock, BASE_CHAIN_ID, bytes32(0));

        vm.expectRevert(QuantumHTLC.InvalidHashlock.selector);
        htlcElysium.lockERC20(address(qntm), 100, bob, bytes32(0), validTimelock, BASE_CHAIN_ID, bytes32(0));

        vm.expectRevert(
            abi.encodeWithSelector(QuantumHTLC.TimelockTooSoon.selector, tooSoonTimelock, block.timestamp + 60)
        );
        htlcElysium.lockERC20(address(qntm), 100, bob, hashlock, tooSoonTimelock, BASE_CHAIN_ID, bytes32(0));
        vm.stopPrank();

        // Claim/refund on nonexistent swapId reverts with SwapNotOpen(Empty)
        bytes32 missingId = keccak256("nonexistent");
        vm.expectRevert(
            abi.encodeWithSelector(QuantumHTLC.SwapNotOpen.selector, missingId, QuantumHTLC.SwapState.Empty)
        );
        htlcElysium.claim(missingId, preimage);

        vm.expectRevert(
            abi.encodeWithSelector(QuantumHTLC.SwapNotOpen.selector, missingId, QuantumHTLC.SwapState.Empty)
        );
        htlcElysium.refund(missingId);

        // Reentrancy protection on native claim
        ReentrantNativeReceiver receiver = new ReentrantNativeReceiver(htlcElysium);
        vm.prank(alice);
        bytes32 reentSwapId = htlcElysium.lockNative{value: 2 ether}(
            address(receiver),
            hashlock,
            validTimelock,
            BASE_CHAIN_ID,
            bytes32(0)
        );
        receiver.arm(reentSwapId, preimage);

        // Create two more swaps for pagination check
        vm.prank(alice);
        bytes32 swap2 = htlcElysium.lockNative{value: 1 ether}(bob, hashlock, validTimelock, BASE_CHAIN_ID, bytes32(0));
        vm.prank(alice);
        bytes32 swap3 = htlcElysium.lockNative{value: 1 ether}(bob, hashlock, validTimelock, BASE_CHAIN_ID, bytes32(0));

        // Claim into reentrant receiver — inner reentrant call must revert, outer claim succeeds once
        vm.prank(relayer);
        htlcElysium.claim(reentSwapId, preimage);
        assertTrue(receiver.attemptedReentry());
        assertTrue(receiver.reentryReverted());
        assertEq(address(receiver).balance, 2 ether);

        // Pagination check
        assertEq(htlcElysium.swapCount(), 3);
        QuantumHTLC.HTLCSwap[] memory page = htlcElysium.getSwaps(1, 2);
        assertEq(page.length, 2);
        assertEq(page[0].swapId, swap2);
        assertEq(page[1].swapId, swap3);

        QuantumHTLC.HTLCSwap[] memory emptyPage = htlcElysium.getSwaps(10, 5);
        assertEq(emptyPage.length, 0);
    }
}

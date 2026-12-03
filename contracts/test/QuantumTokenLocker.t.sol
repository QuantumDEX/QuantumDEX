// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {WOTSPlusVerifier} from "../src/WOTSPlusVerifier.sol";
import {QuantumQuoteVault} from "../src/QuantumQuoteVault.sol";
import {QuantumDexRouter} from "../src/QuantumDexRouter.sol";
import {QuantumTokenLocker} from "../src/QuantumTokenLocker.sol";

contract LockerMockERC20 {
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

/// @dev Non-standard ERC-20 that returns no bool and charges a 2% transfer fee.
contract FeeNoReturnERC20 {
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

contract QuantumTokenLockerTest is Test {
    LockerMockERC20 internal whype;
    LockerMockERC20 internal montra;
    LockerMockERC20 internal projectToken;
    FeeNoReturnERC20 internal feeToken;

    QuantumQuoteVault internal vault;
    QuantumDexRouter internal router;
    QuantumTokenLocker internal locker;

    address internal founder = address(0xF00D);
    address internal treasury = address(0xBEEF);
    address internal relayer = address(0xC0FFEE);
    address internal attacker = address(0xBAD);

    struct LocalKeyset {
        bytes32 masterSeed;
        bytes32 pubSeed;
        uint8 treeHeight;
        bytes32 root;
        bytes32[] leaves;
    }

    function setUp() public {
        vm.chainId(99901);
        vm.warp(1_760_000_000);

        whype = new LockerMockERC20("Wrapped HYPE", "WHYPE", 18);
        montra = new LockerMockERC20("Montra", "MONTRA", 18);
        projectToken = new LockerMockERC20("Project Token", "PROJ", 18);
        feeToken = new FeeNoReturnERC20();

        vault = new QuantumQuoteVault(address(whype));
        router = new QuantumDexRouter(vault, address(whype));
        vault.setRouterOnce(address(router));
        locker = new QuantumTokenLocker(address(router));

        projectToken.mint(founder, 1_000_000 ether);
        feeToken.mint(founder, 100_000 ether);
    }

    // -------------------------------------------------------------------------
    // Reference WOTS+ Keygen / Signer Helpers (1:1 with WOTSPlusVerifier & wots.ts)
    // -------------------------------------------------------------------------

    function _derivePubSeed(bytes32 masterSeed) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("QUANTUM_WOTS_PUBSEED_V1", masterSeed));
    }

    function _deriveSk(bytes32 masterSeed, uint32 leafIndex, uint16 chainIdx) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("QUANTUM_WOTS_SK_V1", masterSeed, leafIndex, chainIdx));
    }

    function _buildKeyset(bytes32 masterSeed, uint8 treeHeight) internal pure returns (LocalKeyset memory ks) {
        uint256 numLeaves = uint256(1) << treeHeight;
        bytes32 pubSeed = _derivePubSeed(masterSeed);
        bytes32[] memory leaves = new bytes32[](numLeaves);

        for (uint256 leaf = 0; leaf < numLeaves; ++leaf) {
            bytes32[67] memory pk;
            for (uint16 c = 0; c < 67; ++c) {
                bytes32 h = _deriveSk(masterSeed, uint32(leaf), c);
                for (uint8 step = 0; step < 15; ++step) {
                    h = WOTSPlusVerifier.chainStep(pubSeed, uint32(leaf), c, step, h);
                }
                pk[c] = h;
            }
            leaves[leaf] = keccak256(abi.encodePacked(bytes1(0x00), pk));
        }

        bytes32[] memory level = leaves;
        for (uint8 h = 0; h < treeHeight; ++h) {
            uint256 nextLen = level.length / 2;
            bytes32[] memory nextLevel = new bytes32[](nextLen);
            for (uint256 i = 0; i < nextLen; ++i) {
                nextLevel[i] = keccak256(abi.encodePacked(bytes1(0x01), level[i * 2], level[i * 2 + 1]));
            }
            level = nextLevel;
        }

        ks.masterSeed = masterSeed;
        ks.pubSeed = pubSeed;
        ks.treeHeight = treeHeight;
        ks.root = level[0];
        ks.leaves = leaves;
    }

    function _signDigest(
        LocalKeyset memory ks,
        uint32 leafIndex,
        bytes32 digest
    ) internal pure returns (bytes32[67] memory sig, bytes32[] memory path) {
        uint8[67] memory nibbles;
        uint16 csum = 0;
        for (uint256 i = 0; i < 32; ++i) {
            uint8 b = uint8(digest[i]);
            uint8 hi = b >> 4;
            uint8 lo = b & 0x0f;
            nibbles[i * 2] = hi;
            nibbles[i * 2 + 1] = lo;
            csum += uint16(15 - hi) + uint16(15 - lo);
        }
        nibbles[64] = uint8((csum >> 8) & 0x0f);
        nibbles[65] = uint8((csum >> 4) & 0x0f);
        nibbles[66] = uint8(csum & 0x0f);

        for (uint16 c = 0; c < 67; ++c) {
            bytes32 h = _deriveSk(ks.masterSeed, leafIndex, c);
            uint8 d = nibbles[c];
            for (uint8 step = 0; step < d; ++step) {
                h = WOTSPlusVerifier.chainStep(ks.pubSeed, leafIndex, c, step, h);
            }
            sig[c] = h;
        }

        path = new bytes32[](ks.treeHeight);
        bytes32[] memory level = ks.leaves;
        uint256 idx = leafIndex;
        for (uint8 lv = 0; lv < ks.treeHeight; ++lv) {
            path[lv] = (idx & 1) == 0 ? level[idx + 1] : level[idx - 1];
            uint256 nextLen = level.length / 2;
            bytes32[] memory nextLevel = new bytes32[](nextLen);
            for (uint256 i = 0; i < nextLen; ++i) {
                nextLevel[i] = keccak256(abi.encodePacked(bytes1(0x01), level[i * 2], level[i * 2 + 1]));
            }
            level = nextLevel;
            idx >>= 1;
        }
    }

    // -------------------------------------------------------------------------
    // Test 1: Lock existing ERC-20 + 1-tx auto-registration of TOKEN/MONTRA pair
    // -------------------------------------------------------------------------

    function test_CreateLock_TransfersTokensAndAutoRegistersMontraPair() public {
        LocalKeyset memory ks = _buildKeyset(keccak256("locker-test-1"), 4);
        uint64 unlockTime = uint64(block.timestamp + 30 days);
        uint256 lockAmount = 250_000 ether;

        bytes32 expectedPairId = keccak256(abi.encode(address(projectToken), address(montra)));
        assertEq(router.pairCount(), 0);

        vm.startPrank(founder);
        projectToken.approve(address(locker), lockAmount);
        (uint256 lockId, bytes32 pairId) = locker.createLock(
            address(projectToken),
            lockAmount,
            unlockTime,
            ks.root,
            ks.pubSeed,
            ks.treeHeight,
            address(montra),
            "Team Treasury"
        );
        vm.stopPrank();

        // Tokens transferred into locker
        assertEq(projectToken.balanceOf(address(locker)), lockAmount);
        assertEq(projectToken.balanceOf(founder), 750_000 ether);

        // LockPosition created and indexed
        assertEq(lockId, 0);
        assertEq(locker.lockCount(), 1);
        QuantumTokenLocker.LockPosition memory pos = locker.getLock(lockId);
        assertEq(pos.lockId, 0);
        assertEq(pos.token, address(projectToken));
        assertEq(pos.depositor, founder);
        assertEq(pos.merkleRoot, ks.root);
        assertEq(pos.pubSeed, ks.pubSeed);
        assertEq(pos.treeHeight, 4);
        assertEq(pos.initialAmount, lockAmount);
        assertEq(pos.remainingAmount, lockAmount);
        assertEq(pos.unlockTime, unlockTime);
        assertEq(pos.createdAt, uint64(block.timestamp));
        assertEq(pos.usedLeafBitmap, 0);
        assertEq(pos.label, "Team Treasury");

        uint256[] memory tokenLocks = locker.getLockIdsByToken(address(projectToken));
        assertEq(tokenLocks.length, 1);
        assertEq(tokenLocks[0], 0);

        // Pair auto-registered on QuantumDexRouter in the same transaction
        assertEq(pairId, expectedPairId);
        assertEq(router.pairCount(), 1);
        QuantumDexRouter.Pair memory pair = router.getPair(pairId);
        assertTrue(pair.exists);
        assertEq(pair.baseToken, address(projectToken));
        assertEq(pair.quoteToken, address(montra));
        assertEq(pair.creator, address(locker));
    }

    // -------------------------------------------------------------------------
    // Test 2: Second lock for same token with already-registered MONTRA pair
    // -------------------------------------------------------------------------

    function test_CreateSecondLock_SameTokenMontraPairSucceedsWithoutReverting() public {
        LocalKeyset memory ks1 = _buildKeyset(keccak256("locker-test-2a"), 4);
        LocalKeyset memory ks2 = _buildKeyset(keccak256("locker-test-2b"), 3);
        uint64 unlockTime1 = uint64(block.timestamp + 30 days);
        uint64 unlockTime2 = uint64(block.timestamp + 90 days);

        vm.startPrank(founder);
        projectToken.approve(address(locker), 300_000 ether);

        (uint256 lockId1, bytes32 pairId1) = locker.createLock(
            address(projectToken),
            100_000 ether,
            unlockTime1,
            ks1.root,
            ks1.pubSeed,
            ks1.treeHeight,
            address(montra),
            "Montra Reserve A"
        );

        (uint256 lockId2, bytes32 pairId2) = locker.createLock(
            address(projectToken),
            200_000 ether,
            unlockTime2,
            ks2.root,
            ks2.pubSeed,
            ks2.treeHeight,
            address(montra),
            "Montra Reserve B"
        );
        vm.stopPrank();

        assertEq(lockId1, 0);
        assertEq(lockId2, 1);
        assertEq(pairId1, pairId2);
        assertTrue(pairId1 != bytes32(0));
        assertEq(router.pairCount(), 1, "existing pair must be reused, not duplicated");
        assertEq(locker.lockCount(), 2);
        assertEq(projectToken.balanceOf(address(locker)), 300_000 ether);

        uint256[] memory ids = locker.getLockIdsByToken(address(projectToken));
        assertEq(ids.length, 2);
        assertEq(ids[0], 0);
        assertEq(ids[1], 1);

        QuantumTokenLocker.LockPosition[] memory page = locker.getLocks(1, 10);
        assertEq(page.length, 1);
        assertEq(page[0].lockId, 1);
        assertEq(page[0].label, "Montra Reserve B");
    }

    // -------------------------------------------------------------------------
    // Test 3: withdrawWithWOTS timelock, tamper rejection, relayer unlock, replay block
    // -------------------------------------------------------------------------

    function test_WithdrawWithWOTS_TimelockTamperRelayerAndReplayProtection() public {
        LocalKeyset memory ks = _buildKeyset(keccak256("locker-test-3"), 4);
        uint64 unlockTime = uint64(block.timestamp + 7 days);
        uint256 lockAmount = 100_000 ether;

        vm.startPrank(founder);
        projectToken.approve(address(locker), lockAmount);
        (uint256 lockId,) = locker.createLock(
            address(projectToken),
            lockAmount,
            unlockTime,
            ks.root,
            ks.pubSeed,
            ks.treeHeight,
            address(0),
            "Team Cliff"
        );
        vm.stopPrank();

        uint256 withdrawAmount = 40_000 ether;
        uint256 leafIndex = 2;
        bytes32 digest = keccak256(
            abi.encode(
                "QUANTUM_LOCKER_UNLOCK_V1",
                block.chainid,
                address(locker),
                lockId,
                address(projectToken),
                treasury,
                withdrawAmount,
                leafIndex
            )
        );
        assertEq(digest, locker.unlockDigest(lockId, address(projectToken), treasury, withdrawAmount, leafIndex));

        (bytes32[67] memory sig, bytes32[] memory path) = _signDigest(ks, uint32(leafIndex), digest);

        // 1. Reverts before unlockTime
        vm.prank(relayer);
        vm.expectRevert(
            abi.encodeWithSelector(QuantumTokenLocker.LockStillTimelocked.selector, unlockTime, block.timestamp)
        );
        locker.withdrawWithWOTS(lockId, treasury, withdrawAmount, leafIndex, sig, path);

        // Warp to unlockTime
        vm.warp(unlockTime);

        // 2. Reverts on tampered recipient
        vm.prank(attacker);
        vm.expectRevert(QuantumTokenLocker.InvalidWotsProof.selector);
        locker.withdrawWithWOTS(lockId, attacker, withdrawAmount, leafIndex, sig, path);

        // 3. Reverts on tampered signature
        (bytes32[67] memory badSig,) = _signDigest(ks, uint32(leafIndex), digest);
        badSig[17] = bytes32(uint256(badSig[17]) ^ 1);
        vm.prank(relayer);
        vm.expectRevert(QuantumTokenLocker.InvalidWotsProof.selector);
        locker.withdrawWithWOTS(lockId, treasury, withdrawAmount, leafIndex, badSig, path);

        // 4. Succeeds after unlockTime when relayed by an unrelated third-party address
        vm.prank(relayer);
        locker.withdrawWithWOTS(lockId, treasury, withdrawAmount, leafIndex, sig, path);

        assertEq(projectToken.balanceOf(treasury), withdrawAmount);
        assertEq(projectToken.balanceOf(relayer), 0);
        QuantumTokenLocker.LockPosition memory pos = locker.getLock(lockId);
        assertEq(pos.remainingAmount, lockAmount - withdrawAmount);
        assertTrue(locker.isLeafUsed(lockId, leafIndex));
        assertEq(pos.usedLeafBitmap, uint256(1) << leafIndex);

        // 5. Reverts on leaf replay
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(QuantumTokenLocker.LeafAlreadyUsed.selector, leafIndex));
        locker.withdrawWithWOTS(lockId, treasury, withdrawAmount, leafIndex, sig, path);
    }

    // -------------------------------------------------------------------------
    // Test 4: extendUnlockWithWOTS pushes unlock time forward & enforces new timelock
    // -------------------------------------------------------------------------

    function test_ExtendUnlockWithWOTS_PushesAndEnforcesNewTimelock() public {
        LocalKeyset memory ks = _buildKeyset(keccak256("locker-test-4"), 4);
        uint64 initialUnlock = uint64(block.timestamp + 10 days);
        uint64 extendedUnlock = uint64(block.timestamp + 60 days);

        vm.startPrank(founder);
        projectToken.approve(address(locker), 50_000 ether);
        (uint256 lockId,) = locker.createLock(
            address(projectToken),
            50_000 ether,
            initialUnlock,
            ks.root,
            ks.pubSeed,
            ks.treeHeight,
            address(0),
            "Treasury Lock"
        );
        vm.stopPrank();

        // Cannot shorten or keep unlock time equal
        bytes32 badExtDigest = locker.extendDigest(lockId, initialUnlock, 0);
        (bytes32[67] memory badExtSig, bytes32[] memory badExtPath) = _signDigest(ks, 0, badExtDigest);
        vm.expectRevert(
            abi.encodeWithSelector(QuantumTokenLocker.InvalidUnlockExtension.selector, initialUnlock, initialUnlock)
        );
        locker.extendUnlockWithWOTS(lockId, initialUnlock, 0, badExtSig, badExtPath);

        // Extend unlock time using leaf 0 via unrelated relayer
        bytes32 extDigest = locker.extendDigest(lockId, extendedUnlock, 0);
        (bytes32[67] memory extSig, bytes32[] memory extPath) = _signDigest(ks, 0, extDigest);

        vm.prank(relayer);
        locker.extendUnlockWithWOTS(lockId, extendedUnlock, 0, extSig, extPath);

        assertEq(locker.getLock(lockId).unlockTime, extendedUnlock);
        assertTrue(locker.isLeafUsed(lockId, 0));

        // Warp to old unlockTime -> withdrawal MUST still revert under the new timelock
        vm.warp(initialUnlock);
        bytes32 wdDigest = locker.unlockDigest(lockId, address(projectToken), treasury, 50_000 ether, 1);
        (bytes32[67] memory wdSig, bytes32[] memory wdPath) = _signDigest(ks, 1, wdDigest);

        vm.prank(relayer);
        vm.expectRevert(
            abi.encodeWithSelector(QuantumTokenLocker.LockStillTimelocked.selector, extendedUnlock, initialUnlock)
        );
        locker.withdrawWithWOTS(lockId, treasury, 50_000 ether, 1, wdSig, wdPath);

        // Warp to new extendedUnlock -> withdrawal succeeds
        vm.warp(extendedUnlock);
        vm.prank(relayer);
        locker.withdrawWithWOTS(lockId, treasury, 50_000 ether, 1, wdSig, wdPath);
        assertEq(projectToken.balanceOf(treasury), 50_000 ether);
        assertEq(locker.getLock(lockId).remainingAmount, 0);
    }

    // -------------------------------------------------------------------------
    // Test 5: rotateKeysetWithWOTS rotates Merkle root and unlocks under new root
    // -------------------------------------------------------------------------

    function test_RotateKeysetWithWOTS_RotatesRootAndAllowsUnlockUnderNewRoot() public {
        LocalKeyset memory ks1 = _buildKeyset(keccak256("locker-test-5-old"), 3);
        LocalKeyset memory ks2 = _buildKeyset(keccak256("locker-test-5-new"), 5);
        uint64 unlockTime = uint64(block.timestamp + 1 days);

        vm.startPrank(founder);
        projectToken.approve(address(locker), 80_000 ether);
        (uint256 lockId,) = locker.createLock(
            address(projectToken),
            80_000 ether,
            unlockTime,
            ks1.root,
            ks1.pubSeed,
            ks1.treeHeight,
            address(0),
            "Key Rotation Vault"
        );
        vm.stopPrank();

        // Rotate keyset from ks1 (height 3) to ks2 (height 5) using leaf 4 of ks1
        bytes32 rotDigest = locker.rotateDigest(lockId, ks2.root, ks2.pubSeed, ks2.treeHeight, 4);
        (bytes32[67] memory rotSig, bytes32[] memory rotPath) = _signDigest(ks1, 4, rotDigest);

        vm.prank(relayer);
        locker.rotateKeysetWithWOTS(lockId, ks2.root, ks2.pubSeed, ks2.treeHeight, 4, rotSig, rotPath);

        QuantumTokenLocker.LockPosition memory pos = locker.getLock(lockId);
        assertEq(pos.merkleRoot, ks2.root);
        assertEq(pos.pubSeed, ks2.pubSeed);
        assertEq(pos.treeHeight, 5);
        assertEq(pos.usedLeafBitmap, 0, "usedLeafBitmap must reset after rotation");

        vm.warp(unlockTime);

        // Old keyset signature MUST fail against rotated root
        bytes32 oldWdDigest = locker.unlockDigest(lockId, address(projectToken), treasury, 20_000 ether, 0);
        (bytes32[67] memory oldSig, bytes32[] memory oldPath) = _signDigest(ks1, 0, oldWdDigest);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(QuantumTokenLocker.InvalidMerklePathLength.selector, 5, 3));
        locker.withdrawWithWOTS(lockId, treasury, 20_000 ether, 0, oldSig, oldPath);

        // New keyset signature (even reusing leafIndex 0 or 4) succeeds!
        bytes32 newWdDigest = locker.unlockDigest(lockId, address(projectToken), treasury, 80_000 ether, 4);
        (bytes32[67] memory newSig, bytes32[] memory newPath) = _signDigest(ks2, 4, newWdDigest);

        vm.prank(relayer);
        locker.withdrawWithWOTS(lockId, treasury, 80_000 ether, 4, newSig, newPath);

        assertEq(projectToken.balanceOf(treasury), 80_000 ether);
        assertEq(locker.getLock(lockId).remainingAmount, 0);
        assertTrue(locker.isLeafUsed(lockId, 4));
    }

    // -------------------------------------------------------------------------
    // Test 6: Fee-on-transfer & non-bool ERC-20 safety, height=1, input guards
    // -------------------------------------------------------------------------

    function test_FeeOnTransferNoBoolToken_AndValidationGuards() public {
        LocalKeyset memory ksMin = _buildKeyset(keccak256("locker-test-6-h1"), 1);
        uint64 unlockTime = uint64(block.timestamp);

        vm.startPrank(founder);
        feeToken.approve(address(locker), 10_000 ether);

        // Label > 64 bytes reverts
        string memory tooLongLabel = "01234567890123456789012345678901234567890123456789012345678901234";
        vm.expectRevert(abi.encodeWithSelector(QuantumTokenLocker.LabelTooLong.selector, 65, 64));
        locker.createLock(address(feeToken), 10_000 ether, unlockTime, ksMin.root, ksMin.pubSeed, 1, address(0), tooLongLabel);

        // Invalid tree heights 0 and 9 revert
        vm.expectRevert(abi.encodeWithSelector(QuantumTokenLocker.InvalidTreeHeight.selector, 0));
        locker.createLock(address(feeToken), 10_000 ether, unlockTime, ksMin.root, ksMin.pubSeed, 0, address(0), "Bad H");
        vm.expectRevert(abi.encodeWithSelector(QuantumTokenLocker.InvalidTreeHeight.selector, 9));
        locker.createLock(address(feeToken), 10_000 ether, unlockTime, ksMin.root, ksMin.pubSeed, 9, address(0), "Bad H");

        // Fee-on-transfer non-bool ERC-20 records exact balance delta (9,800 ether after 2% fee)
        (uint256 lockId,) = locker.createLock(
            address(feeToken),
            10_000 ether,
            unlockTime,
            ksMin.root,
            ksMin.pubSeed,
            1,
            address(0),
            "Fee Token Lock"
        );
        vm.stopPrank();

        QuantumTokenLocker.LockPosition memory pos = locker.getLock(lockId);
        assertEq(pos.initialAmount, 9_800 ether);
        assertEq(pos.remainingAmount, 9_800 ether);

        // Withdraw full actual received amount using height=1 leaf 1
        bytes32 digest = locker.unlockDigest(lockId, address(feeToken), treasury, 9_800 ether, 1);
        (bytes32[67] memory sig, bytes32[] memory path) = _signDigest(ksMin, 1, digest);
        locker.withdrawWithWOTS(lockId, treasury, 9_800 ether, 1, sig, path);

        assertEq(feeToken.balanceOf(treasury), 9_800 ether);
        assertEq(locker.getLock(lockId).remainingAmount, 0);
    }
}

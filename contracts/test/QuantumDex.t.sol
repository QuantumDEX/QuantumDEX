// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {WOTSPlusVerifier} from "../src/WOTSPlusVerifier.sol";
import {QuantumQuoteVault} from "../src/QuantumQuoteVault.sol";
import {QuantumDexRouter} from "../src/QuantumDexRouter.sol";

contract TestERC20 {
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

contract TestWHYPE is TestERC20 {
    constructor() TestERC20("Wrapped HYPE", "WHYPE", 18) {}

    function deposit() external payable {
        balanceOf[msg.sender] += msg.value;
    }

    function withdraw(uint256 wad) external {
        require(balanceOf[msg.sender] >= wad, "INSUFFICIENT_WHYPE");
        balanceOf[msg.sender] -= wad;
        (bool ok, ) = msg.sender.call{value: wad}("");
        require(ok, "ETH_SEND_FAILED");
    }
}

/// @dev External harness so forge gas-report records exact WOTSPlusVerifier.verify gas cost.
contract WotsVerifierHarness {
    function verify(
        bytes32 digest,
        bytes32 pubSeed,
        bytes32 expectedRoot,
        WOTSPlusVerifier.WotsProof calldata proof
    ) external pure returns (bool) {
        return WOTSPlusVerifier.verify(digest, pubSeed, expectedRoot, proof);
    }

    function computeRoot(
        bytes32 digest,
        bytes32 pubSeed,
        WOTSPlusVerifier.WotsProof calldata proof
    ) external pure returns (bytes32) {
        return WOTSPlusVerifier.computeRoot(digest, pubSeed, proof);
    }
}

contract QuantumDexTest is Test {
    TestWHYPE internal whype;
    TestERC20 internal usdc;
    TestERC20 internal khype;
    QuantumQuoteVault internal vault;
    QuantumDexRouter internal router;
    WotsVerifierHarness internal verifier;

    address internal maker = address(0xA11CE);
    address internal taker = address(0xB0B);
    address internal relayer = address(0xC0FFEE);
    address internal recipient = address(0xD00D);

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

        whype = new TestWHYPE();
        usdc = new TestERC20("USD Coin", "USDC", 6);
        khype = new TestERC20("kHYPE", "kHYPE", 18);

        vault = new QuantumQuoteVault(address(whype));
        router = new QuantumDexRouter(vault, address(whype));
        vault.setRouterOnce(address(router));
        verifier = new WotsVerifierHarness();

        vm.deal(maker, 100 ether);
        vm.deal(taker, 100 ether);
        vm.deal(address(whype), 1_000 ether);
        whype.mint(maker, 1_000 ether);
        usdc.mint(taker, 1_000_000e6);
        khype.mint(maker, 500 ether);
    }

    // -------------------------------------------------------------------------
    // Reference WOTS+ Keygen / Signer Helpers (1:1 with src/lib/wots.ts)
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
    ) internal pure returns (WOTSPlusVerifier.WotsProof memory proof) {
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

        bytes32[67] memory sig;
        for (uint16 c = 0; c < 67; ++c) {
            bytes32 h = _deriveSk(ks.masterSeed, leafIndex, c);
            uint8 d = nibbles[c];
            for (uint8 step = 0; step < d; ++step) {
                h = WOTSPlusVerifier.chainStep(ks.pubSeed, leafIndex, c, step, h);
            }
            sig[c] = h;
        }

        bytes32[] memory path = new bytes32[](ks.treeHeight);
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

        proof.leafIndex = leafIndex;
        proof.signature = sig;
        proof.merklePath = path;
    }

    // -------------------------------------------------------------------------
    // 1. WOTS+ Verification, Gas & Tamper Rejection Tests
    // -------------------------------------------------------------------------

    function test_WotsVerify_ValidAndMatchesReference() public view {
        LocalKeyset memory ks = _buildKeyset(keccak256("quantum-dex-test-seed-1"), 4);
        bytes32 digest = keccak256("hello-post-quantum-elysium");
        WOTSPlusVerifier.WotsProof memory proof = _signDigest(ks, 7, digest);

        bool ok = verifier.verify(digest, ks.pubSeed, ks.root, proof);
        assertTrue(ok, "valid WOTS+ proof must verify");
        assertEq(verifier.computeRoot(digest, ks.pubSeed, proof), ks.root);
    }

    function test_WotsVerify_RejectsTamperedDigestSignaturePathAndOutOfRangeLeaf() public view {
        LocalKeyset memory ks = _buildKeyset(keccak256("quantum-dex-test-seed-2"), 4);
        bytes32 digest = keccak256("authentic-digest");
        WOTSPlusVerifier.WotsProof memory proof = _signDigest(ks, 3, digest);

        // 1. Tampered digest
        bytes32 wrongDigest = keccak256("tampered-digest");
        assertFalse(verifier.verify(wrongDigest, ks.pubSeed, ks.root, proof), "tampered digest must fail");

        // 2. Tampered signature chain element
        WOTSPlusVerifier.WotsProof memory badSig = _signDigest(ks, 3, digest);
        badSig.signature[12] = bytes32(uint256(badSig.signature[12]) ^ 1);
        assertFalse(verifier.verify(digest, ks.pubSeed, ks.root, badSig), "tampered signature must fail");

        // 3. Tampered checksum chain element
        WOTSPlusVerifier.WotsProof memory badCsumSig = _signDigest(ks, 3, digest);
        badCsumSig.signature[66] = bytes32(uint256(badCsumSig.signature[66]) ^ 1);
        assertFalse(verifier.verify(digest, ks.pubSeed, ks.root, badCsumSig), "tampered checksum chain must fail");

        // 4. Tampered Merkle path sibling
        WOTSPlusVerifier.WotsProof memory badPath = _signDigest(ks, 3, digest);
        badPath.merklePath[2] = bytes32(uint256(badPath.merklePath[2]) ^ 0xff);
        assertFalse(verifier.verify(digest, ks.pubSeed, ks.root, badPath), "tampered merkle path must fail");

        // 5. Out-of-range leaf index (>= 2^4 = 16)
        WOTSPlusVerifier.WotsProof memory badLeaf = _signDigest(ks, 3, digest);
        badLeaf.leafIndex = 16;
        assertFalse(verifier.verify(digest, ks.pubSeed, ks.root, badLeaf), "out-of-range leaf must fail");
    }

    // -------------------------------------------------------------------------
    // 2. Vault Deposit, PQ Withdraw (Relayer), Replay Block & Rotation Security
    // -------------------------------------------------------------------------

    function test_Vault_DepositsAndPQWithdrawViaUnrelatedRelayer() public {
        LocalKeyset memory ks = _buildKeyset(keccak256("maker-vault-seed"), 4);

        vm.startPrank(maker);
        vault.registerKeyset(ks.root, ks.pubSeed, ks.treeHeight);

        // ERC-20 deposit
        whype.approve(address(vault), 50 ether);
        vault.deposit(address(whype), 50 ether);

        // Native HYPE deposit (auto-wrapped to WHYPE)
        vault.depositHype{value: 10 ether}();
        vm.stopPrank();

        assertEq(vault.vaultBalance(maker, address(whype)), 60 ether);
        assertEq(vault.nonZeroBalanceCount(maker), 1);

        // Withdraw 15 WHYPE unwrapped to native HYPE via completely unrelated relayer
        uint256 deadline = block.timestamp + 300;
        bytes32 digest = vault.withdrawDigest(maker, 1, address(whype), 15 ether, recipient, deadline, true);
        WOTSPlusVerifier.WotsProof memory proof = _signDigest(ks, 0, digest);

        uint256 recipientEthBefore = recipient.balance;
        vm.prank(relayer);
        vault.withdrawWithPQProof(maker, address(whype), 15 ether, recipient, deadline, true, proof);

        assertEq(recipient.balance - recipientEthBefore, 15 ether);
        assertEq(vault.vaultBalance(maker, address(whype)), 45 ether);
        assertTrue(vault.isLeafUsed(maker, 1, 0));

        // Replay of the same leaf MUST revert
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(QuantumQuoteVault.LeafAlreadyUsed.selector, 0));
        vault.withdrawWithPQProof(maker, address(whype), 15 ether, recipient, deadline, true, proof);

        // Withdraw remaining 45 WHYPE as ERC-20 using leaf 1
        bytes32 digest2 = vault.withdrawDigest(maker, 1, address(whype), 45 ether, recipient, deadline, false);
        WOTSPlusVerifier.WotsProof memory proof2 = _signDigest(ks, 1, digest2);
        vm.prank(relayer);
        vault.withdrawWithPQProof(maker, address(whype), 45 ether, recipient, deadline, false, proof2);

        assertEq(whype.balanceOf(recipient), 45 ether);
        assertEq(vault.vaultBalance(maker, address(whype)), 0);
        assertEq(vault.nonZeroBalanceCount(maker), 0);
    }

    function test_Vault_CannotRotateWithEcdsaWhenBalanceNonZero_CanRotateWithPQProof() public {
        LocalKeyset memory ks1 = _buildKeyset(keccak256("keyset-epoch-1"), 4);
        LocalKeyset memory ks2 = _buildKeyset(keccak256("keyset-epoch-2"), 5);

        vm.startPrank(maker);
        vault.registerKeyset(ks1.root, ks1.pubSeed, ks1.treeHeight);
        whype.approve(address(vault), 25 ether);
        vault.deposit(address(whype), 25 ether);

        // Attacker with stolen ECDSA key tries to overwrite Merkle root -> MUST REVERT
        vm.expectRevert(QuantumQuoteVault.RotationRequiresPQProof.selector);
        vault.registerKeyset(ks2.root, ks2.pubSeed, ks2.treeHeight);
        vm.stopPrank();

        // Legitimate PQ keyset rotation signed by current WOTS+ keyset -> SUCCEEDS (even via relayer)
        uint256 deadline = block.timestamp + 600;
        bytes32 rotDigest = vault.rotateKeysetDigest(maker, 1, ks2.root, ks2.pubSeed, ks2.treeHeight, deadline);
        WOTSPlusVerifier.WotsProof memory rotProof = _signDigest(ks1, 2, rotDigest);

        vm.prank(relayer);
        vault.rotateKeysetWithPQProof(maker, ks2.root, ks2.pubSeed, ks2.treeHeight, deadline, rotProof);

        (bytes32 storedRoot, bytes32 storedSeed, uint8 storedHeight, uint32 usedCount, uint256 epoch, bool active) =
            vault.keysets(maker);
        assertEq(storedRoot, ks2.root);
        assertEq(storedSeed, ks2.pubSeed);
        assertEq(storedHeight, 5);
        assertEq(usedCount, 0);
        assertEq(epoch, 2);
        assertTrue(active);

        // Withdraw using the NEW epoch 2 keyset works
        bytes32 wdDigest = vault.withdrawDigest(maker, 2, address(whype), 10 ether, recipient, deadline, false);
        WOTSPlusVerifier.WotsProof memory wdProof = _signDigest(ks2, 0, wdDigest);
        vm.prank(relayer);
        vault.withdrawWithPQProof(maker, address(whype), 10 ether, recipient, deadline, false, wdProof);
        assertEq(whype.balanceOf(recipient), 10 ether);
        assertEq(vault.vaultBalance(maker, address(whype)), 15 ether);
    }

    function test_Vault_RejectsOutOfRangeLeafAndTamperedProof() public {
        LocalKeyset memory ks = _buildKeyset(keccak256("tamper-vault-seed"), 4);

        vm.startPrank(maker);
        vault.registerKeyset(ks.root, ks.pubSeed, ks.treeHeight);
        whype.approve(address(vault), 10 ether);
        vault.deposit(address(whype), 10 ether);
        vm.stopPrank();

        uint256 deadline = block.timestamp + 300;
        bytes32 digest = vault.withdrawDigest(maker, 1, address(whype), 5 ether, recipient, deadline, false);

        // Out-of-range leaf index
        WOTSPlusVerifier.WotsProof memory badLeaf = _signDigest(ks, 0, digest);
        badLeaf.leafIndex = 16;
        vm.expectRevert(abi.encodeWithSelector(QuantumQuoteVault.LeafIndexOutOfRange.selector, 16, 16));
        vault.withdrawWithPQProof(maker, address(whype), 5 ether, recipient, deadline, false, badLeaf);

        // Tampered signature
        WOTSPlusVerifier.WotsProof memory badSig = _signDigest(ks, 0, digest);
        badSig.signature[0] = bytes32(uint256(badSig.signature[0]) ^ 1);
        vm.expectRevert(QuantumQuoteVault.InvalidWotsProof.selector);
        vault.withdrawWithPQProof(maker, address(whype), 5 ether, recipient, deadline, false, badSig);

        // Tampered Merkle path
        WOTSPlusVerifier.WotsProof memory badPath = _signDigest(ks, 0, digest);
        badPath.merklePath[0] = bytes32(uint256(badPath.merklePath[0]) ^ 1);
        vm.expectRevert(QuantumQuoteVault.InvalidWotsProof.selector);
        vault.withdrawWithPQProof(maker, address(whype), 5 ether, recipient, deadline, false, badPath);
    }

    // -------------------------------------------------------------------------
    // 3. Full RFQ Quote Flow, Replay Protection & PQ Cancellation
    // -------------------------------------------------------------------------

    function test_Router_FullRfqFlow_ReplayReverts_AndPQCancel() public {
        LocalKeyset memory ks = _buildKeyset(keccak256("maker-rfq-seed"), 4);

        // Create WHYPE/USDC pair
        bytes32 pairId = router.createPair(address(whype), address(usdc));
        assertEq(router.pairCount(), 1);
        QuantumDexRouter.Pair[] memory allPairs = router.getPairs(0, 10);
        assertEq(allPairs.length, 1);
        assertEq(allPairs[0].pairId, pairId);

        // Maker registers keyset and deposits 100 WHYPE into PQ vault
        vm.startPrank(maker);
        vault.registerKeyset(ks.root, ks.pubSeed, ks.treeHeight);
        whype.approve(address(vault), 100 ether);
        vault.deposit(address(whype), 100 ether);
        vm.stopPrank();

        // Maker signs a WOTS+ quote selling 20 WHYPE for 500 USDC
        QuantumDexRouter.QuantumQuote memory q = QuantumDexRouter.QuantumQuote({
            maker: maker,
            keyEpoch: 1,
            baseToken: address(whype),
            quoteToken: address(usdc),
            makerSellsBase: true,
            baseAmount: 20 ether,
            quoteAmount: 500e6,
            expiry: block.timestamp + 600,
            salt: 42
        });

        bytes32 qDigest = router.quoteDigest(q);
        WOTSPlusVerifier.WotsProof memory proof = _signDigest(ks, 4, qDigest);

        // Taker approves router for USDC and fills quote (receiving WHYPE to external wallet)
        vm.startPrank(taker);
        usdc.approve(address(router), 500e6);
        router.fillQuantumQuote(q, proof, false);
        vm.stopPrank();

        // Verify settlement balances:
        // Maker's WHYPE decreased from 100 to 80; Maker's USDC proceeds are quantum-locked INSIDE vault!
        assertEq(vault.vaultBalance(maker, address(whype)), 80 ether);
        assertEq(vault.vaultBalance(maker, address(usdc)), 500e6);
        assertEq(usdc.balanceOf(maker), 0, "maker proceeds must stay locked in PQ vault");
        // Taker received 20 WHYPE in external wallet
        assertEq(whype.balanceOf(taker), 20 ether);
        assertTrue(router.consumedQuotes(qDigest));

        // Verify pair volume & fill count updated
        QuantumDexRouter.Pair memory pair = router.getPair(pairId);
        assertEq(pair.totalFills, 1);
        assertEq(pair.cumulativeBaseVolume, 20 ether);
        assertEq(pair.cumulativeQuoteVolume, 500e6);

        // Replay of the same quote MUST revert
        vm.startPrank(taker);
        usdc.approve(address(router), 500e6);
        vm.expectRevert(abi.encodeWithSelector(QuantumDexRouter.QuoteAlreadyConsumed.selector, qDigest));
        router.fillQuantumQuote(q, proof, false);
        vm.stopPrank();

        // Second quote with takerDepositsIntoVault = true (taker receives output inside PQ vault)
        QuantumDexRouter.QuantumQuote memory q2 = QuantumDexRouter.QuantumQuote({
            maker: maker,
            keyEpoch: 1,
            baseToken: address(whype),
            quoteToken: address(usdc),
            makerSellsBase: true,
            baseAmount: 10 ether,
            quoteAmount: 250e6,
            expiry: block.timestamp + 600,
            salt: 43
        });
        WOTSPlusVerifier.WotsProof memory proof2 = _signDigest(ks, 5, router.quoteDigest(q2));
        vm.startPrank(taker);
        usdc.approve(address(router), 250e6);
        router.fillQuantumQuote(q2, proof2, true);
        vm.stopPrank();
        assertEq(vault.vaultBalance(taker, address(whype)), 10 ether);
        assertEq(vault.vaultBalance(maker, address(usdc)), 750e6);

        // Third quote cancelled via PQ cancel proof -> subsequent fill reverts
        QuantumDexRouter.QuantumQuote memory q3 = QuantumDexRouter.QuantumQuote({
            maker: maker,
            keyEpoch: 1,
            baseToken: address(whype),
            quoteToken: address(usdc),
            makerSellsBase: true,
            baseAmount: 5 ether,
            quoteAmount: 125e6,
            expiry: block.timestamp + 600,
            salt: 44
        });
        bytes32 q3Digest = router.quoteDigest(q3);
        bytes32 q3CancelDigest = router.cancelDigest(q3);
        WOTSPlusVerifier.WotsProof memory fillProof3 = _signDigest(ks, 6, q3Digest);
        WOTSPlusVerifier.WotsProof memory cancelProof3 = _signDigest(ks, 7, q3CancelDigest);

        vm.prank(relayer);
        router.cancelQuoteWithPQProof(q3, cancelProof3);
        assertTrue(router.consumedQuotes(q3Digest));
        assertTrue(vault.isLeafUsed(maker, 1, 7));

        vm.startPrank(taker);
        usdc.approve(address(router), 125e6);
        vm.expectRevert(abi.encodeWithSelector(QuantumDexRouter.QuoteAlreadyConsumed.selector, q3Digest));
        router.fillQuantumQuote(q3, fillProof3, false);
        vm.stopPrank();
    }

    // -------------------------------------------------------------------------
    // 4. Cross-Language Parity Test Vector (1:1 with src/lib/wots.ts)
    // -------------------------------------------------------------------------

    function test_CrossLanguageParity_TypeScriptVector() public view {
        // Canonical deterministic hex vector generated by TypeScript src/lib/wots.ts
        bytes32 expectedMasterSeed = 0x86dbf3faab8137fae5e7280c42e87e0256c60ae43ba1b489cbb42e7bfc8372b2;
        bytes32 expectedPubSeed = 0xf5f01af0d155aae0e736957aac414412ecb4eda43799196e32f204e5a5643a2b;
        bytes32 expectedMerkleRoot = 0x5d67f9b664c3933f371997bf5197dcc671ea2a48ee9d8c724c8375e1ef60ddcf;
        bytes32 expectedQuoteDigest = 0xcb0ca9d3196b2369ac7a849b8118d7707a96213bfbd70a94e63fd87c6dcae7cd;
        bytes32 expectedWithdrawDigest = 0xc0e968c3f7be9ade4a1039db4264d8887a6cac78ee25bc0e1b5a4ec636ea72d7;
        bytes32 expectedSignatureHash = 0xd55e5e261091ba85afa65e0e0f8846655b61ea0b86f6da2ff6669edf96ec10d8;

        bytes32 masterSeed = keccak256("QUANTUM_DEX_PARITY_VECTOR_V1");
        assertEq(masterSeed, expectedMasterSeed, "masterSeed parity mismatch");

        LocalKeyset memory ks = _buildKeyset(masterSeed, 4);
        assertEq(ks.pubSeed, expectedPubSeed, "pubSeed parity mismatch");
        assertEq(ks.root, expectedMerkleRoot, "merkleRoot parity mismatch");

        // Verify quoteDigest and withdrawDigest match TypeScript encodeAbiParameters 1:1
        address fixedRouter = address(0x1111111111111111111111111111111111111111);
        address fixedVault = address(0x2222222222222222222222222222222222222222);
        address liveWhype = 0xbA876237B0F021A6c6D852d6c26E107997cC5E81;
        address liveUsdc = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65;

        bytes32 qDigest = keccak256(
            abi.encode(
                uint256(99901),
                fixedRouter,
                "QUANTUM_DEX_QUOTE_V1",
                maker,
                uint256(1),
                liveWhype,
                liveUsdc,
                true,
                uint256(20 ether),
                uint256(500e6),
                uint256(1_800_000_000),
                uint256(777)
            )
        );
        assertEq(qDigest, expectedQuoteDigest, "quoteDigest parity mismatch");

        bytes32 wDigest = keccak256(
            abi.encode(
                uint256(99901),
                fixedVault,
                "QUANTUM_VAULT_WITHDRAW_V1",
                maker,
                uint256(1),
                liveWhype,
                uint256(5 ether),
                recipient,
                uint256(1_800_000_000),
                true
            )
        );
        assertEq(wDigest, expectedWithdrawDigest, "withdrawDigest parity mismatch");

        WOTSPlusVerifier.WotsProof memory proof = _signDigest(ks, 5, qDigest);
        assertEq(keccak256(abi.encodePacked(proof.signature)), expectedSignatureHash, "signatureHash parity mismatch");
        assertEq(proof.signature[0], 0x8b63d140f237c8e24dc39a60332d8709333812f905baaf51e0b65374fe48d9b6);
        assertEq(proof.signature[32], 0x55e8172db26b7f65df9ce5f71a100dcbbcf005281b6fda3d34f0cff49d43bfff);
        assertEq(proof.signature[64], 0xc1025c6c69f6f025dc8841cce9247b2bda0cb33397b3943b20a1ca228233c66b);
        assertEq(proof.signature[66], 0x9ab5b8dc6fb4d4dcd1782c5b637153d56a92cf279bb55d7872fff571aee9f3b2);
        assertEq(proof.merklePath[0], 0xfc5cb820579b0c0f2f117e92c7a2b60f75b1c1a15b7d0beb2f134a3f85feee2d);
        assertEq(proof.merklePath[1], 0xbdae197bb98cc7de078d80cdbb9e67e9f7ef5fb5188b2b485c14c9a8720ef3d5);
        assertEq(proof.merklePath[2], 0x2c1bb9021d6e062b5356d14bbb45971d005230169b7109c3e400446fe13aafad);
        assertEq(proof.merklePath[3], 0x042d8f88ad6717e660bbf0892602baf18411a6ad3cf17b56917510f6e352df24);

        // Verify the exact TypeScript-equivalent proof via on-chain WOTSPlusVerifier
        assertTrue(verifier.verify(expectedQuoteDigest, expectedPubSeed, expectedMerkleRoot, proof));
    }
}

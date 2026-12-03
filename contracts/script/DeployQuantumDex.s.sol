// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {QuantumQuoteVault} from "../src/QuantumQuoteVault.sol";
import {QuantumDexRouter} from "../src/QuantumDexRouter.sol";

/// @title DeployQuantumDex
/// @notice Deploys QuantumQuoteVault and QuantumDexRouter on Elysium (Chain ID 99901)
///         and seeds initial quote pairs using verified live token addresses.
contract DeployQuantumDex is Script {
    address public constant WHYPE = 0xbA876237B0F021A6c6D852d6c26E107997cC5E81;
    address public constant USDC = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65;
    address public constant KHYPE = 0x248888D396A546A69A188f3Deb476964e581E9d0;
    address public constant MONTRA = 0x063F7Cc5339f92a5FD7BaF3D22233044FdA1F327;

    function run() external returns (QuantumQuoteVault vault, QuantumDexRouter router) {
        uint256 deployerPrivateKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        vm.startBroadcast(deployerPrivateKey);

        vault = new QuantumQuoteVault(WHYPE);
        router = new QuantumDexRouter(vault, WHYPE);
        vault.setRouterOnce(address(router));

        bytes32 pWhypeUsdc = router.createPair(WHYPE, USDC);
        bytes32 pKhypeWhype = router.createPair(KHYPE, WHYPE);
        bytes32 pKhypeUsdc = router.createPair(KHYPE, USDC);
        bytes32 pMontraWhype = router.createPair(MONTRA, WHYPE);
        bytes32 pMontraUsdc = router.createPair(MONTRA, USDC);

        vm.stopBroadcast();

        console2.log("QuantumQuoteVault:", address(vault));
        console2.log("QuantumDexRouter: ", address(router));
        console2.logBytes32(pWhypeUsdc);
        console2.logBytes32(pKhypeWhype);
        console2.logBytes32(pKhypeUsdc);
        console2.logBytes32(pMontraWhype);
        console2.logBytes32(pMontraUsdc);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {QuantumHTLC} from "../src/QuantumHTLC.sol";

/// @title DeployQuantumHTLC
/// @notice Deploys QuantumHTLC (Post-Quantum Hash-Time-Locked Cross-Chain Atomic Swaps).
contract DeployQuantumHTLC is Script {
    function run() external returns (QuantumHTLC htlc) {
        uint256 deployerPrivateKey = vm.envUint("DEPLOYER_PRIVATE_KEY");

        vm.startBroadcast(deployerPrivateKey);
        htlc = new QuantumHTLC();
        vm.stopBroadcast();

        console2.log("Chain ID:    ", block.chainid);
        console2.log("QuantumHTLC: ", address(htlc));
    }
}

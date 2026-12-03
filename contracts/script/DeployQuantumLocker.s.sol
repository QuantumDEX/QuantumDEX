// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {QuantumTokenLocker} from "../src/QuantumTokenLocker.sol";

/// @title DeployQuantumLocker
/// @notice Deploys QuantumTokenLocker on Elysium (Chain ID 99901) wired to the live QuantumDexRouter.
contract DeployQuantumLocker is Script {
    address public constant DEFAULT_QUANTUM_ROUTER = 0xEd547718Cc99e322fbD777363CeE88a75dD2C06c;

    function run() external returns (QuantumTokenLocker locker) {
        uint256 deployerPrivateKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address routerAddress = vm.envOr("QUANTUM_ROUTER_ADDRESS", DEFAULT_QUANTUM_ROUTER);

        vm.startBroadcast(deployerPrivateKey);
        locker = new QuantumTokenLocker(routerAddress);
        vm.stopBroadcast();

        console2.log("QuantumDexRouter:   ", routerAddress);
        console2.log("QuantumTokenLocker: ", address(locker));
    }
}

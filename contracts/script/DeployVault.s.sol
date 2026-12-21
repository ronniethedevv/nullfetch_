// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

import {NullFetchVault} from "../src/NullFetchVault.sol";

/// @dev The wrapper surface cUSDCMock adds on top of ERC-7984, used here only as a guard.
interface IERC7984Wrapper {
    function rate() external view returns (uint256);
    function underlying() external view returns (address);
}

/// @notice P1.8: deploys {NullFetchVault} against the confidential token recorded in deployments.json.
/// @dev    Run it through `npm run deploy:testnet`, which checks for an existing deployment first and
///         records the result afterwards. The deployer's key is read from the environment and is never
///         passed on a command line, logged, or written anywhere.
///
///         The token address is read from the repository's deployments.json rather than taken from an
///         argument, so there is one place a token address lives and it is the one the registry gave.
///         Both the symbol and the underlying are checked before the vault is built: a vault's token is
///         immutable, so a wrong address here means deploying again.
contract DeployVault is Script {
    error WrongChain(uint256 chainId);
    error NoCodeAtToken(address token);
    error UnexpectedToken(string symbol);
    error UnexpectedUnderlying(address underlying);

    /// @dev The chain this script will deploy to, and nothing else. Chain 56 is deliberately excluded:
    ///      `ZamaBscConfig` supports it, but nothing in this project has been tested against mainnet.
    uint256 internal constant BNB_SMART_CHAIN_TESTNET = 97;

    function run() external returns (NullFetchVault vault, address token, uint256 deploymentBlock) {
        if (block.chainid != BNB_SMART_CHAIN_TESTNET) revert WrongChain(block.chainid);

        token = _tokenFromDeployments();

        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        vm.startBroadcast(deployerKey);
        vault = new NullFetchVault(IERC7984(token));
        vm.stopBroadcast();

        deploymentBlock = block.number;

        console2.log("chainId", block.chainid);
        console2.log("vault", address(vault));
        console2.log("token", token);
        console2.log("deploymentBlock", deploymentBlock);
        console2.log("deployer", vm.addr(deployerKey));
    }

    /// @dev Reads `.<chainId>.token` out of deployments.json and refuses anything that is not the
    ///      confidential token this build was measured against.
    function _tokenFromDeployments() internal view returns (address token) {
        string memory file = vm.readFile("../deployments.json");
        token = vm.parseJsonAddress(file, string.concat(".", vm.toString(block.chainid), ".token"));

        if (token.code.length == 0) revert NoCodeAtToken(token);

        string memory symbol = IERC7984(token).symbol();
        if (keccak256(bytes(symbol)) != keccak256("cUSDCMock")) revert UnexpectedToken(symbol);

        address expectedUnderlying =
            vm.parseJsonAddress(file, string.concat(".", vm.toString(block.chainid), ".underlying"));
        address underlying = IERC7984Wrapper(token).underlying();
        if (underlying != expectedUnderlying) revert UnexpectedUnderlying(underlying);
    }
}

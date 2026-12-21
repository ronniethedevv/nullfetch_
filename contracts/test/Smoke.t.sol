// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

/// @dev Scaffold check only: the toolchain compiles and runs an encrypted round trip.
///      Replaced by the real vault in Phase 1.
contract ScaffoldProbe is ZamaBscConfig {
    euint64 private _value;

    function set(externalEuint64 input, bytes calldata proof) external {
        euint64 v = FHE.fromExternal(input, proof);
        _value = FHE.min(v, FHE.asEuint64(1_000_000));
        FHE.allowThis(_value);
        FHE.allow(_value, msg.sender);
    }

    function value() external view returns (euint64) {
        return _value;
    }
}

contract SmokeTest is TestFhevm {
    ScaffoldProbe internal probe;
    address internal alice;
    uint256 internal aliceKey;

    function setUp() public override {
        super.setUp();
        probe = new ScaffoldProbe();
        (alice, aliceKey) = makeAddrAndKey("alice");
    }

    function test_encryptClampDecrypt() public {
        (externalEuint64 input, bytes memory proof) = encryptUint64(42, address(probe), alice);
        vm.prank(alice);
        probe.set(input, proof);
        assertEq(decrypt(probe.value(), address(probe), aliceKey), 42);
    }

    function test_clampsAboveTheCap() public {
        (externalEuint64 input, bytes memory proof) = encryptUint64(5_000_000, address(probe), alice);
        vm.prank(alice);
        probe.set(input, proof);
        assertEq(decrypt(probe.value(), address(probe), aliceKey), 1_000_000);
    }

    function test_erc7984InterfaceCompiles() public pure {
        assertTrue(IERC7984(address(0)).confidentialTotalSupply.selector != bytes4(0));
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, ebool} from "@fhevm/solidity/lib/FHE.sol";

/// Every member of this contract must be rejected by one of the two scanners.
/// It is compiled only by scripts/test-scanners.mjs and is never deployed.
contract Bad {
    euint64 private setAside;
    euint64 private spent;
    uint64 public totalSpent; // I5: unnamed getter output
    mapping(address => uint64) public balanceOf; // I5: unnamed getter output

    event Charged(uint64 amountPaid); // I5
    event Refunded(uint64 _amount); // I5

    function settleRaw(uint64 charge) external {} // I5
    function creditMany(uint64[] calldata amounts) external {} // I5

    // I10: unwraps a handle and branches on it, which leaks value equality
    function branchOnHandle() external view returns (uint256) {
        if (euint64.unwrap(setAside) == euint64.unwrap(spent)) return 1;
        return 0;
    }

    // I10: same leak through a ternary
    function ternaryOnHandle() external view returns (uint256) {
        return euint64.unwrap(setAside) == euint64.unwrap(spent) ? 1 : 2;
    }

    // I10: same leak through require, written over several lines
    function requireOnHandle() external view {
        require(
            euint64.unwrap(setAside) != euint64.unwrap(spent),
            "equal"
        );
    }

    // I10: same leak through a while condition
    function whileOnHandle() external view {
        while (euint64.unwrap(setAside) == bytes32(0)) {
            break;
        }
    }

    // I10: reveals a number to everyone
    function reveal() external {
        FHE.makePubliclyDecryptable(setAside);
    }

}

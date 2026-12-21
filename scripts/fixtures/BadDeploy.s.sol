// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {euint64} from "@fhevm/solidity/lib/FHE.sol";

/// A fixture, not a real script. It lives under script/ to prove the branch check covers deploy and
/// seeding scripts as well as src/: a script runs with a real key against a real chain, so a branch
/// on a handle there leaks exactly as much as one inside the contract.
/// It is compiled only by scripts/test-scanners.mjs and is never run.
contract BadDeploy {
    // I10: unwraps a handle and branches on it
    function run(euint64 setAside, euint64 spent) external pure returns (uint256) {
        if (euint64.unwrap(setAside) == euint64.unwrap(spent)) return 1;
        return 0;
    }
}

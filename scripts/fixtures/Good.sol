// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, ebool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";

/// Everything here is allowed and must pass both scanners unchanged.
/// Compiled only by scripts/test-scanners.mjs.
contract Good {
    euint64 private balance;
    mapping(uint256 => bytes32) public handleOf; // bytes32 is what a handle looks like

    event SessionOpened(uint256 indexed sessionId, address indexed buyer);

    /// Branching on public state is fine; none of this is an encrypted value.
    function openSession(uint256 sessionId, uint64 expiresAt) external {
        require(sessionId != 0, "id");
        require(expiresAt > block.timestamp, "expiry");
        if (msg.sender != address(0)) {
            emit SessionOpened(sessionId, msg.sender);
        }
    }

    /// Checking whether a handle exists, and who may use it, is public metadata.
    function deposit(externalEuint64 encAmount, bytes calldata proof) external {
        euint64 amount = FHE.fromExternal(encAmount, proof);
        require(FHE.isSenderAllowed(amount), "not allowed");
        balance = FHE.add(balance, amount);
        FHE.allowThis(balance);
        FHE.allow(balance, msg.sender);
    }

    /// An encrypted array's length is public: the count of values is not one of the values.
    function settle(uint256[] calldata ids, externalEuint64[] calldata totals, bytes calldata proof) external {
        require(ids.length == totals.length, "length");
        if (ids.length == 0) revert("empty");
        for (uint256 i = 0; i < totals.length; i++) {
            balance = FHE.add(balance, FHE.fromExternal(totals[i], proof));
        }
        FHE.allowThis(balance);
    }

    /// Choosing between two encrypted values without branching.
    function clamp(euint64 cap) external returns (euint64) {
        euint64 chosen = FHE.min(cap, balance);
        FHE.allowThis(chosen);
        return chosen;
    }
}

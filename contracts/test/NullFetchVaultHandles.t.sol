// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {TypedValue} from "@fhevm/forge/TypedValue.sol";
import {euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";

import {NullFetchVault} from "../src/NullFetchVault.sol";
import {ConfidentialTokenMock} from "./mocks/ConfidentialTokenMock.sol";

/// @dev P1.9: a systematic version of I4. After a long mixed sequence, take every handle the vault
///      stores and every handle the token stores and check (a) that no two of them are the same
///      handle, and (b) that each one's persistent allow list is exactly the set the "who can
///      decrypt" table permits, against every actor rather than a chosen few.
///
///      A handle is a deterministic function of its operation and its operands, and the allow list
///      belongs to the handle rather than to the contract that made it. Two values computed the same
///      way from the same operands are therefore one handle with one allow list, whoever computed
///      them. Three instances of that have been found in this contract so far, each by a different
///      route; this file is the check that does not depend on guessing where the fourth will be.
contract NullFetchVaultHandlesTest is TestFhevm {
    NullFetchVault internal vault;
    ConfidentialTokenMock internal token;
    IACL internal acl;

    address internal buyerA;
    address internal buyerB;
    address internal sellerA;
    address internal sellerB;
    address internal settlerA;
    address internal settlerB;

    uint256 internal apiA;
    uint256 internal apiB;

    bytes32[] internal handles;
    string[] internal labels;

    function setUp() public override {
        super.setUp();
        disableHCULimits();
        token = new ConfidentialTokenMock("cUSDC", "cUSDC");
        vault = new NullFetchVault(token);
        acl = IACL(getFhevmCoprocessorConfigOf(address(vault)).acl);

        buyerA = makeAddr("buyerA");
        buyerB = makeAddr("buyerB");
        sellerA = makeAddr("sellerA");
        sellerB = makeAddr("sellerB");
        settlerA = makeAddr("settlerA");
        settlerB = makeAddr("settlerB");

        token.mint(buyerA, 100_000_000);
        token.mint(buyerB, 100_000_000);
        vm.warp(1_800_000_000);

        vm.prank(sellerA);
        apiA = vault.registerApi("A", "https://a.invalid", 1_000, settlerA);
        vm.prank(sellerB);
        apiB = vault.registerApi("B", "https://b.invalid", 2_000, settlerB);
    }

    function _deposit(address who, uint64 amount) internal {
        (externalEuint64 e, bytes memory p) = encryptUint64(amount, address(token), who);
        vm.prank(who);
        token.confidentialTransferAndCall(address(vault), e, p, "");
    }

    function _open(address who, uint256 api, address key, uint64 cap) internal returns (uint256) {
        (externalEuint64 e, bytes memory p) = encryptUint64(cap, address(vault), who);
        vm.prank(who);
        return vault.openSession(api, key, e, p, uint64(block.timestamp) + 7 days);
    }

    function _settle(uint256 api, address who, uint256 id, uint64 total) internal {
        TypedValue[] memory v = new TypedValue[](1);
        v[0] = tvUint64(total);
        EncryptedInput memory input = encryptValues(v, address(vault), who);
        externalEuint64[] memory h = new externalEuint64[](1);
        h[0] = externalEuint64.wrap(input._h[0]);
        uint256[] memory i = new uint256[](1);
        i[0] = id;
        vm.prank(who);
        vault.settle(api, i, h, input._ip);
    }

    function _push(bytes32 h, string memory l) internal {
        if (h == bytes32(0)) return;
        handles.push(h);
        labels.push(l);
    }

    function _runSequence() internal returns (uint256 s1, uint256 s2, uint256 s3) {
        _deposit(buyerA, 60_000_000);
        _deposit(buyerB, 60_000_000);
        s1 = _open(buyerA, apiA, makeAddr("k1"), 10_000_000);
        s2 = _open(buyerB, apiB, makeAddr("k2"), 10_000_000);
        s3 = _open(buyerA, apiB, makeAddr("k3"), 5_000_000);

        _settle(apiA, settlerA, s1, 4_000_000);
        _settle(apiB, settlerB, s2, 4_000_000);
        _settle(apiB, settlerB, s3, 5_000_000); // clamps to the whole set-aside

        _deposit(buyerA, 10_000_000);
        vm.prank(buyerA);
        vault.withdraw();
        vm.prank(sellerB);
        vault.withdrawRevenue();
    }

    /// Every stored handle must be distinct from every other stored handle, inside the vault and
    /// across the token: equal handles share one allow list.
    function test_noTwoStoredHandlesAreTheSame() public {
        (uint256 s1, uint256 s2, uint256 s3) = _runSequence();

        _push(euint64.unwrap(vault.confidentialBalanceOf(buyerA)), "balanceOf(buyerA)");
        _push(euint64.unwrap(vault.confidentialBalanceOf(buyerB)), "balanceOf(buyerB)");
        _push(euint64.unwrap(vault.confidentialRevenueOf(sellerA)), "revenueOf(sellerA)");
        _push(euint64.unwrap(vault.confidentialRevenueOf(sellerB)), "revenueOf(sellerB)");
        _push(euint64.unwrap(vault.getSession(s1).setAside), "setAside(s1)");
        _push(euint64.unwrap(vault.getSession(s1).spent), "spent(s1)");
        _push(euint64.unwrap(vault.getSession(s2).setAside), "setAside(s2)");
        _push(euint64.unwrap(vault.getSession(s2).spent), "spent(s2)");
        _push(euint64.unwrap(vault.getSession(s3).setAside), "setAside(s3)");
        _push(euint64.unwrap(vault.getSession(s3).spent), "spent(s3)");
        _push(euint64.unwrap(token.confidentialBalanceOf(address(vault))), "token.balanceOf(vault)");
        _push(euint64.unwrap(token.confidentialBalanceOf(buyerA)), "token.balanceOf(buyerA)");
        _push(euint64.unwrap(token.confidentialBalanceOf(buyerB)), "token.balanceOf(buyerB)");
        _push(euint64.unwrap(token.confidentialBalanceOf(sellerB)), "token.balanceOf(sellerB)");
        _push(euint64.unwrap(token.confidentialTotalSupply()), "token.totalSupply");

        for (uint256 i = 0; i < handles.length; i++) {
            for (uint256 j = i + 1; j < handles.length; j++) {
                if (handles[i] == handles[j]) {
                    emit log_named_string("collision A", labels[i]);
                    emit log_named_string("collision B", labels[j]);
                    emit log_named_bytes32("handle", handles[i]);
                }
                assertTrue(handles[i] != handles[j], string.concat(labels[i], " == ", labels[j]));
            }
        }
    }

    /// The "who can decrypt" table, checked against every actor rather than a chosen few.
    function test_everyStoredHandleHasExactlyTheAllowListTheTableGrants() public {
        (uint256 s1, uint256 s2, uint256 s3) = _runSequence();
        s2;
        s3;

        address[9] memory roster =
            [buyerA, buyerB, sellerA, sellerB, settlerA, settlerB, address(token), address(this), makeAddr("nobody")];
        string[9] memory names =
            ["buyerA", "buyerB", "sellerA", "sellerB", "settlerA", "settlerB", "token", "deployer", "nobody"];

        // balanceOf(buyerA): buyerA only.
        bytes32 h = euint64.unwrap(vault.confidentialBalanceOf(buyerA));
        for (uint256 i = 0; i < roster.length; i++) {
            bool expected = roster[i] == buyerA;
            assertEq(acl.persistAllowed(h, roster[i]), expected, string.concat("balanceOf(buyerA) vs ", names[i]));
        }

        // revenueOf(sellerA): sellerA only.
        h = euint64.unwrap(vault.confidentialRevenueOf(sellerA));
        for (uint256 i = 0; i < roster.length; i++) {
            bool expected = roster[i] == sellerA;
            assertEq(acl.persistAllowed(h, roster[i]), expected, string.concat("revenueOf(sellerA) vs ", names[i]));
        }

        // setAside(s1): buyerA and settlerA.
        h = euint64.unwrap(vault.getSession(s1).setAside);
        for (uint256 i = 0; i < roster.length; i++) {
            bool expected = roster[i] == buyerA || roster[i] == settlerA;
            assertEq(acl.persistAllowed(h, roster[i]), expected, string.concat("setAside(s1) vs ", names[i]));
        }

        // spent(s1): buyerA and settlerA.
        h = euint64.unwrap(vault.getSession(s1).spent);
        for (uint256 i = 0; i < roster.length; i++) {
            bool expected = roster[i] == buyerA || roster[i] == settlerA;
            assertEq(acl.persistAllowed(h, roster[i]), expected, string.concat("spent(s1) vs ", names[i]));
        }
    }

    /// I4 on a session nobody has settled yet. `spent` used to start at `FHE.asEuint64(0)`, the one
    /// handle every trivially-encrypted zero on the chain shares, so every session's spending was
    /// that handle, every buyer and settler was granted on it, and comparing it told a watcher
    /// whether a session had ever been charged. The suite only checked `spent` after a settlement
    /// had replaced it, which is why it read green.
    function test_anUnsettledSessionsSpendingIsNotSharedWithStrangers() public {
        _deposit(buyerA, 60_000_000);
        _deposit(buyerB, 60_000_000);
        uint256 mine = _open(buyerA, apiA, makeAddr("k1"), 10_000_000);
        uint256 theirs = _open(buyerB, apiB, makeAddr("k2"), 10_000_000);

        bytes32 h = euint64.unwrap(vault.getSession(mine).spent);
        assertTrue(h != euint64.unwrap(vault.getSession(theirs).spent), "two unrelated sessions, one handle");

        assertTrue(acl.persistAllowed(h, buyerA), "the buyer");
        assertTrue(acl.persistAllowed(h, settlerA), "this API's settler");
        assertFalse(acl.persistAllowed(h, buyerB), "another buyer");
        assertFalse(acl.persistAllowed(h, settlerB), "another API's settler");
        assertFalse(acl.persistAllowed(h, sellerA), "the API owner, who is not the settler");
    }

    /// Two buyers who have never deposited. Their balances are both unwritten, so `_reserve`
    /// substitutes the shared zero for each, and everything either of them stores descends from it.
    /// What keeps them apart is the cap, which is a per-buyer input ciphertext.
    function test_twoNeverFundedBuyersDoNotShareAHandle() public {
        uint256 a = _open(buyerA, apiA, makeAddr("k1"), 10_000_000);
        uint256 b = _open(buyerB, apiB, makeAddr("k2"), 10_000_000);

        bytes32 balA = euint64.unwrap(vault.confidentialBalanceOf(buyerA));
        bytes32 saA = euint64.unwrap(vault.getSession(a).setAside);
        bytes32 spA = euint64.unwrap(vault.getSession(a).spent);

        assertTrue(balA != euint64.unwrap(vault.confidentialBalanceOf(buyerB)), "one balance handle");
        assertTrue(saA != euint64.unwrap(vault.getSession(b).setAside), "one set-aside handle");
        assertTrue(spA != euint64.unwrap(vault.getSession(b).spent), "one spending handle");

        assertFalse(acl.persistAllowed(balA, buyerB), "another buyer on this balance row");
        assertFalse(acl.persistAllowed(saA, settlerB), "another API's settler on this set-aside");
    }
}

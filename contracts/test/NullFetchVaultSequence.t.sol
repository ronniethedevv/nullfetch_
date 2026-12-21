// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {TypedValue} from "@fhevm/forge/TypedValue.sol";
import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";

import {NullFetchVault} from "../src/NullFetchVault.sol";
import {ConfidentialTokenMock} from "./mocks/ConfidentialTokenMock.sol";

/// @notice P1.9: one long sequence through paths the fuzzed handler does not drive. The handler
///         deposits through the hook, batches one session at a time, and never touches `updateApi`
///         or `refreshAcl`, so the invariants above it say nothing about the operator fallback, a
///         settler rotation mid-flight, or a batch where one session clamps and another is free.
contract NullFetchVaultSequenceTest is TestFhevm {
    NullFetchVault internal vault;
    ConfidentialTokenMock internal token;
    IACL internal acl;

    address internal buyer;
    uint256 internal buyerKey;
    address internal seller;
    uint256 internal sellerKey;
    address internal settler;
    uint256 internal settlerKey;
    address internal newSettler;
    uint256 internal newSettlerKey;

    uint256 internal apiId;

    function setUp() public override {
        super.setUp();
        disableHCULimits();
        token = new ConfidentialTokenMock("cUSDC", "cUSDC");
        vault = new NullFetchVault(token);
        acl = IACL(getFhevmCoprocessorConfigOf(address(vault)).acl);

        (buyer, buyerKey) = makeAddrAndKey("buyer");
        (seller, sellerKey) = makeAddrAndKey("seller");
        (settler, settlerKey) = makeAddrAndKey("settler");
        (newSettler, newSettlerKey) = makeAddrAndKey("newSettler");

        token.mint(buyer, 100_000_000);
        vm.warp(1_800_000_000);
        vm.prank(seller);
        apiId = vault.registerApi("A", "https://a.invalid", 1_000, settler);
    }

    function _open(address key, uint64 cap, uint64 dur) internal returns (uint256) {
        (externalEuint64 e, bytes memory p) = encryptUint64(cap, address(vault), buyer);
        vm.prank(buyer);
        return vault.openSession(apiId, key, e, p, uint64(block.timestamp) + dur);
    }

    function _batch(address who, uint256[] memory ids, uint64[] memory totals) internal {
        TypedValue[] memory v = new TypedValue[](totals.length);
        for (uint256 i = 0; i < totals.length; i++) {
            v[i] = tvUint64(totals[i]);
        }
        EncryptedInput memory input = encryptValues(v, address(vault), who);
        externalEuint64[] memory h = new externalEuint64[](totals.length);
        for (uint256 i = 0; i < totals.length; i++) {
            h[i] = externalEuint64.wrap(input._h[i]);
        }
        vm.prank(who);
        vault.settle(apiId, ids, h, input._ip);
    }

    /// Deposit through the operator fallback, open three sessions, rotate the settler, refresh two
    /// of the three, settle a real batch, close everything, withdraw both sides. I1 as equality.
    function test_longMixedSequenceStaysSolvent() public {
        vm.prank(buyer);
        token.setOperator(address(vault), uint48(block.timestamp + 30 days));
        (externalEuint64 e, bytes memory p) = encryptUint64(60_000_000, address(vault), buyer);
        vm.prank(buyer);
        vault.deposit(e, p);

        uint256 a = _open(makeAddr("k1"), 10_000_000, 3 hours);
        uint256 b = _open(makeAddr("k2"), 20_000_000, 3 hours);
        uint256 c = _open(makeAddr("k3"), 5_000_000, 3 hours);

        vm.prank(seller);
        vault.updateApi(apiId, newSettler, 2_000, false); // also deactivated
        vm.prank(seller);
        vault.refreshAcl(a);
        vm.prank(seller);
        vault.refreshAcl(c);

        uint256[] memory ids = new uint256[](3);
        ids[0] = a;
        ids[1] = b;
        ids[2] = c;
        uint64[] memory totals = new uint64[](3);
        totals[0] = 3_000_000;
        totals[1] = 25_000_000; // over the set-aside, must clamp to 20m
        totals[2] = 0;
        _batch(newSettler, ids, totals);

        // Resubmit the same batch: idempotent.
        _batch(newSettler, ids, totals);

        vm.prank(buyer);
        vault.revokeSession(b);

        vm.warp(block.timestamp + 3 hours + vault.GRACE() + 1);
        vault.closeSession(a);
        vault.closeSession(b);
        vault.closeSession(c);

        vm.prank(buyer);
        vault.withdraw();
        vm.prank(seller);
        vault.withdrawRevenue();

        assertEq(plaintextOf(token.confidentialBalanceOf(address(vault))), 0, "vault emptied");
        assertEq(
            uint256(plaintextOf(token.confidentialBalanceOf(buyer))) + plaintextOf(token.confidentialBalanceOf(seller)),
            100_000_000,
            "every unit is with its owner"
        );
        assertEq(plaintextOf(token.confidentialBalanceOf(seller)), 23_000_000, "metered, clamped at the set-aside");
        assertEq(vault.liveSessionCount(buyer, apiId), 0, "slots back");
    }
}

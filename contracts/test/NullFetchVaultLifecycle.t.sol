// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {TypedValue} from "@fhevm/forge/TypedValue.sol";
import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";

import {NullFetchVault} from "../src/NullFetchVault.sol";
import {ConfidentialTokenMock} from "./mocks/ConfidentialTokenMock.sol";

/// @dev Revoke and close (I6). No settle after the window, one refund only, a second revoke
///      cannot move the end, and the key and the slot come back.
contract NullFetchVaultLifecycleTest is TestFhevm {
    NullFetchVault internal vault;
    ConfidentialTokenMock internal token;
    IACL internal acl;

    address internal buyer;
    uint256 internal buyerKey;
    address internal seller;
    uint256 internal sellerKey;
    address internal settler;
    uint256 internal settlerKey;
    address internal appKey;

    uint256 internal apiId;
    uint256 internal sessionId;
    uint64 internal expiresAt;

    event SessionRevoked(uint256 indexed sessionId);
    event SessionClosed(uint256 indexed sessionId);

    function setUp() public override {
        super.setUp();
        token = new ConfidentialTokenMock("Confidential USDC (Mock)", "cUSDCMock");
        vault = new NullFetchVault(token);
        acl = IACL(getFhevmCoprocessorConfigOf(address(vault)).acl);

        (buyer, buyerKey) = makeAddrAndKey("buyer");
        (seller, sellerKey) = makeAddrAndKey("seller");
        (settler, settlerKey) = makeAddrAndKey("settler");
        appKey = makeAddr("appKey");

        token.mint(buyer, 100_000_000);
        vm.warp(1_800_000_000);

        vm.prank(seller);
        apiId = vault.registerApi("Demo RPC", "https://demo.invalid/rpc", 1_000, settler);

        (externalEuint64 deposited, bytes memory depositProof) = encryptUint64(100_000_000, address(token), buyer);
        vm.prank(buyer);
        token.confidentialTransferAndCall(address(vault), deposited, depositProof, "");

        expiresAt = uint64(block.timestamp) + 7 days;
        sessionId = _open(appKey, 10_000);
    }

    // ------------------------------------------------------------- helpers

    function _open(address key, uint64 cap) internal returns (uint256 id) {
        (externalEuint64 encrypted, bytes memory proof) = encryptUint64(cap, address(vault), buyer);
        resetHCU();
        vm.prank(buyer);
        id = vault.openSession(apiId, key, encrypted, encrypted, proof, expiresAt);
    }

    function _settle(uint256 id, uint64 total) internal {
        TypedValue[] memory values = new TypedValue[](1);
        values[0] = tvUint64(total);
        EncryptedInput memory input = encryptValues(values, address(vault), settler);
        externalEuint64[] memory handles = new externalEuint64[](1);
        handles[0] = externalEuint64.wrap(input._h[0]);
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        resetHCU();
        vm.prank(settler);
        vault.settle(apiId, ids, handles, input._ip);
    }

    function _balance() internal returns (uint64) {
        return decrypt(vault.confidentialBalanceOf(buyer), address(vault), buyerKey);
    }

    function _spent(uint256 id) internal returns (uint64) {
        return decrypt(vault.getSession(id).spent, address(vault), buyerKey);
    }

    function _pastTheWindow() internal {
        vm.warp(uint256(vault.sessionEnd(sessionId)) + vault.GRACE() + 1);
    }

    // ----------------------------------------------------------- revoke

    function test_revokeSetsTheEndAndEmits() public {
        vm.warp(block.timestamp + 1 days);

        vm.expectEmit(true, true, true, true, address(vault));
        emit SessionRevoked(sessionId);
        vm.prank(buyer);
        vault.revokeSession(sessionId);

        assertEq(vault.getSession(sessionId).revokedAt, uint64(block.timestamp));
        assertEq(vault.sessionEnd(sessionId), uint64(block.timestamp), "the end moves to the revocation");
    }

    function test_revokeRejectsAnyoneButTheBuyer() public {
        address[3] memory outsiders = [seller, settler, makeAddr("nobody")];
        for (uint256 i = 0; i < outsiders.length; i++) {
            vm.prank(outsiders[i]);
            vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NotBuyer.selector, sessionId, outsiders[i]));
            vault.revokeSession(sessionId);
        }
        assertEq(vault.getSession(sessionId).revokedAt, 0);
    }

    /// I6: a second revoke must not move the end and hand the seller more time.
    function test_aSecondRevokeIsRejected() public {
        vm.warp(block.timestamp + 1 days);
        vm.prank(buyer);
        vault.revokeSession(sessionId);
        uint64 firstEnd = vault.sessionEnd(sessionId);

        vm.warp(block.timestamp + 1 days);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.AlreadyRevoked.selector, sessionId));
        vault.revokeSession(sessionId);

        assertEq(vault.sessionEnd(sessionId), firstEnd, "the end did not move");
    }

    function test_revokeRejectsAnUnknownSession() public {
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.UnknownSession.selector, 99));
        vault.revokeSession(99);
    }

    function test_revokingAfterTheExpiryCannotExtendTheEnd() public {
        vm.warp(uint256(expiresAt) + 1 hours);
        vm.prank(buyer);
        vault.revokeSession(sessionId);
        assertEq(vault.sessionEnd(sessionId), expiresAt, "still the expiry, the earlier of the two");
    }

    function test_revokeDoesNotRefundOnItsOwn() public {
        vm.prank(buyer);
        vault.revokeSession(sessionId);
        assertEq(_balance(), 99_990_000, "the set-aside stays out until the session closes");
    }

    /// The seller keeps the grace window after a revoke, so a buyer cannot revoke their way out.
    function test_theSellerCanStillSettleAfterARevoke() public {
        vm.prank(buyer);
        vault.revokeSession(sessionId);

        vm.warp(uint256(vault.sessionEnd(sessionId)) + vault.GRACE());
        _settle(sessionId, 4_000);
        assertEq(_spent(sessionId), 4_000, "settled inside the grace");
    }

    // ------------------------------------------------------------ close

    function test_closeRefundsWhatWasNotSpentAndFreesTheSlot() public {
        _settle(sessionId, 4_000);
        assertEq(_balance(), 99_990_000, "set-aside still out");

        _pastTheWindow();

        vm.expectEmit(true, true, true, true, address(vault));
        emit SessionClosed(sessionId);
        vm.prank(makeAddr("anyKeeper"));
        vault.closeSession(sessionId);

        assertTrue(vault.getSession(sessionId).closed, "closed");
        assertEq(_balance(), 99_996_000, "refunded exactly the 6,000 unspent");
        assertEq(vault.liveSessionOfKey(buyer, apiId, appKey), 0, "the key is free");
        assertEq(vault.liveSessionCount(buyer, apiId), 0, "the slot is back");
    }

    function test_closeRefundsTheWholeSetAsideWhenNothingWasSpent() public {
        _pastTheWindow();
        vault.closeSession(sessionId);
        assertEq(_balance(), 100_000_000, "every unit back");
    }

    function test_closeRefundsNothingWhenTheSetAsideWasSpent() public {
        _settle(sessionId, 10_000);
        _pastTheWindow();
        vault.closeSession(sessionId);
        assertEq(_balance(), 99_990_000, "nothing left to refund, and nothing minted");
    }

    /// I6: a second close would refund twice and mint balance out of nothing.
    function test_aSecondCloseIsRejected() public {
        _pastTheWindow();
        vault.closeSession(sessionId);
        uint64 afterFirst = _balance();

        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.SessionAlreadyClosed.selector, sessionId));
        vault.closeSession(sessionId);
        assertEq(_balance(), afterFirst, "balance unchanged");
    }

    function test_closeIsRejectedWhileTheSessionCanStillBeSettled() public {
        uint64 until = uint64(uint256(expiresAt) + vault.GRACE());

        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.StillSettleable.selector, sessionId, until));
        vault.closeSession(sessionId);

        // The last block of the settle window is still too early: the two windows never overlap.
        vm.warp(until);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.StillSettleable.selector, sessionId, until));
        vault.closeSession(sessionId);

        vm.warp(uint256(until) + 1);
        vault.closeSession(sessionId);
        assertTrue(vault.getSession(sessionId).closed);
    }

    function test_closeAfterARevokeUsesTheEarlierEnd() public {
        vm.warp(block.timestamp + 1 days);
        vm.prank(buyer);
        vault.revokeSession(sessionId);

        uint64 until = uint64(uint256(block.timestamp) + vault.GRACE());
        vm.warp(until);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.StillSettleable.selector, sessionId, until));
        vault.closeSession(sessionId);

        vm.warp(uint256(until) + 1);
        vault.closeSession(sessionId);
        assertEq(_balance(), 100_000_000, "refunded well before the original expiry");
    }

    function test_closeRejectsAnUnknownSession() public {
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.UnknownSession.selector, 99));
        vault.closeSession(99);
    }

    // ------------------------------------ what a closed session can no longer do

    /// I6: no settle after close, whatever the clock says.
    function test_aClosedSessionCannotBeSettled() public {
        _settle(sessionId, 4_000);
        _pastTheWindow();
        vault.closeSession(sessionId);

        // Back inside the window, so only the closed flag stops this.
        vm.warp(uint256(expiresAt));
        _settle(sessionId, 9_000);

        assertEq(_spent(sessionId), 4_000, "spending frozen at close");
        assertEq(decrypt(vault.confidentialRevenueOf(seller), address(vault), sellerKey), 4_000, "and so is revenue");
    }

    function test_aClosedSessionCannotBeRevoked() public {
        _pastTheWindow();
        vault.closeSession(sessionId);

        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.SessionAlreadyClosed.selector, sessionId));
        vault.revokeSession(sessionId);
    }

    function test_aClosedSessionCannotHaveItsAclRefreshed() public {
        _pastTheWindow();
        vault.closeSession(sessionId);

        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.SessionAlreadyClosed.selector, sessionId));
        vault.refreshAcl(sessionId);
    }

    function test_theKeyCanBeReusedOnceTheSessionIsClosed() public {
        _pastTheWindow();
        vault.closeSession(sessionId);

        expiresAt = uint64(block.timestamp) + 7 days;
        uint256 reopened = _open(appKey, 5_000);

        assertTrue(reopened != sessionId, "a new session, not the old one");
        assertEq(vault.liveSessionOfKey(buyer, apiId, appKey), reopened);
        assertEq(vault.liveSessionCount(buyer, apiId), 1);
    }

    /// The refund is derived from the set-aside and the spending, which the settler may read. The
    /// balance it lands in must not pick up that right.
    function test_aRefundDoesNotWidenWhoCanReadTheBalance() public {
        _settle(sessionId, 4_000);
        _pastTheWindow();
        vault.closeSession(sessionId);

        bytes32 handle = euint64.unwrap(vault.confidentialBalanceOf(buyer));
        assertEq(decrypt(euint64.wrap(handle), address(vault), buyerKey), 99_996_000, "buyer");

        assertTrue(acl.persistAllowed(handle, address(vault)), "vault");
        assertFalse(acl.persistAllowed(handle, settler), "the settler, who may read the set-aside it came from");
        assertFalse(acl.persistAllowed(handle, seller), "the API owner");
        assertFalse(acl.persistAllowed(handle, address(this)), "the deployer");
        assertFalse(acl.persistAllowed(handle, address(token)), "the token");
    }

    // ------------------------------------------------- conservation

    /// Nothing is created or destroyed across a whole lifecycle: what left the balance comes back
    /// as refund plus revenue, to the unit.
    function test_aFullLifecycleConservesEveryUnit() public {
        uint256 second = _open(makeAddr("secondKey"), 20_000);

        _settle(sessionId, 7_500);

        vm.warp(block.timestamp + 1 days);
        vm.prank(buyer);
        vault.revokeSession(sessionId);

        vm.warp(uint256(vault.sessionEnd(sessionId)) + vault.GRACE() + 1);
        vault.closeSession(sessionId);

        vm.warp(uint256(expiresAt) + vault.GRACE() + 1);
        vault.closeSession(second);

        uint64 balance = _balance();
        uint64 revenue = decrypt(vault.confidentialRevenueOf(seller), address(vault), sellerKey);

        assertEq(revenue, 7_500, "the seller was paid what was metered");
        assertEq(balance, 100_000_000 - 7_500, "and the buyer has the rest");
        assertEq(uint256(balance) + uint256(revenue), 100_000_000, "every unit accounted for");
        assertEq(vault.liveSessionCount(buyer, apiId), 0, "both slots back");
    }

    /// The vault must still hold at least what it owes. Read with plaintextOf, which bypasses the
    /// ACL: a solvency check, not a claim that anyone may decrypt this.
    function test_theVaultStaysSolvent() public {
        _settle(sessionId, 7_500);
        _pastTheWindow();
        vault.closeSession(sessionId);

        uint64 held = plaintextOf(token.confidentialBalanceOf(address(vault)));
        uint64 owed = _balance() + decrypt(vault.confidentialRevenueOf(seller), address(vault), sellerKey);
        assertEq(held, owed, "holdings equal obligations");
    }
}

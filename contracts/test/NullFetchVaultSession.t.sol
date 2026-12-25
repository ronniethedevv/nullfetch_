// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";

import {NullFetchVault} from "../src/NullFetchVault.sol";
import {ConfidentialTokenMock} from "./mocks/ConfidentialTokenMock.sol";

/// @dev Opening a session. The set-aside rule (I3), one live session per key (I11), the
///      decryption rights a session grants (I4), and the public guards around all three.
contract NullFetchVaultSessionTest is TestFhevm {
    NullFetchVault internal vault;
    ConfidentialTokenMock internal token;
    IACL internal acl;

    address internal buyer;
    uint256 internal buyerKey;
    address internal otherBuyer;
    uint256 internal otherBuyerKey;
    address internal seller;
    address internal settler;
    uint256 internal settlerKey;
    address internal otherSettler;
    uint256 internal otherSettlerKey;
    address internal appKey;

    uint256 internal apiId;

    event SessionOpened(
        uint256 indexed sessionId,
        address indexed buyer,
        uint256 indexed apiId,
        address sessionKey,
        uint64 pricePerCall,
        uint64 expiresAt
    );

    function setUp() public override {
        super.setUp();
        token = new ConfidentialTokenMock("Confidential USDC (Mock)", "cUSDCMock");
        vault = new NullFetchVault(token);
        acl = IACL(getFhevmCoprocessorConfigOf(address(vault)).acl);

        (buyer, buyerKey) = makeAddrAndKey("buyer");
        (otherBuyer, otherBuyerKey) = makeAddrAndKey("otherBuyer");
        seller = makeAddr("seller");
        (settler, settlerKey) = makeAddrAndKey("settler");
        (otherSettler, otherSettlerKey) = makeAddrAndKey("otherSettler");
        appKey = makeAddr("appKey");

        token.mint(buyer, 100_000_000); // 100 cUSDC at 6 decimals
        token.mint(otherBuyer, 100_000_000);

        vm.prank(seller);
        apiId = vault.registerApi("Demo RPC", "https://demo.invalid/rpc", 1_000, settler);

        // A timestamp well clear of zero, so expiry arithmetic in the tests is readable.
        vm.warp(1_800_000_000);
    }

    // ------------------------------------------------------------- helpers

    /// A forge test is one transaction as far as the HCU meter is concerned, so it accumulates
    /// across every call the test makes. On chain each of these is its own transaction with its own
    /// budget, so the meter is reset before each one. The per-transaction and depth limits still
    /// apply to the call that follows, which is what we want to catch.
    function _deposit(address who, uint64 amount) internal {
        (externalEuint64 encrypted, bytes memory proof) = encryptUint64(amount, address(token), who);
        resetHCU();
        vm.prank(who);
        token.confidentialTransferAndCall(address(vault), encrypted, proof, "");
    }

    function _open(address who, uint256 api, address key, uint64 cap, uint64 expiresAt)
        internal
        returns (uint256 sessionId)
    {
        (externalEuint64 encrypted, bytes memory proof) = encryptUint64(cap, address(vault), who);
        resetHCU();
        vm.prank(who);
        sessionId = vault.openSession(api, key, encrypted, encrypted, proof, expiresAt);
    }

    function _defaultExpiry() internal view returns (uint64) {
        return uint64(block.timestamp) + 7 days;
    }

    function _balance(address who, uint256 key) internal returns (uint64) {
        return decrypt(vault.confidentialBalanceOf(who), address(vault), key);
    }

    // ------------------------------------------------- I3: the set-aside rule

    function test_setAsideIsTheCapWhenTheBalanceCoversIt() public {
        _deposit(buyer, 100_000_000);
        uint256 sessionId = _open(buyer, apiId, appKey, 30_000_000, _defaultExpiry());

        NullFetchVault.Session memory session = vault.getSession(sessionId);
        assertEq(decrypt(session.setAside, address(vault), buyerKey), 30_000_000, "set aside");
        assertEq(decrypt(session.spent, address(vault), buyerKey), 0, "spent starts at zero");
        assertEq(_balance(buyer, buyerKey), 70_000_000, "balance falls by exactly the set-aside");
    }

    function test_setAsideIsTheBalanceWhenTheCapExceedsIt() public {
        _deposit(buyer, 10_000_000);
        uint256 sessionId = _open(buyer, apiId, appKey, 50_000_000, _defaultExpiry());

        NullFetchVault.Session memory session = vault.getSession(sessionId);
        assertEq(decrypt(session.setAside, address(vault), buyerKey), 10_000_000, "clamped to the balance");
        assertEq(_balance(buyer, buyerKey), 0, "balance emptied, not wrapped");
    }

    function test_setAsideIsZeroWhenTheBuyerNeverDeposited() public {
        uint256 sessionId = _open(buyer, apiId, appKey, 50_000_000, _defaultExpiry());

        NullFetchVault.Session memory session = vault.getSession(sessionId);
        assertEq(decrypt(session.setAside, address(vault), buyerKey), 0, "nothing to set aside");
        assertEq(_balance(buyer, buyerKey), 0, "an uninitialized balance reads as zero, not as 2^64");
    }

    function test_aZeroCapOpensASessionThatCanNeverBeCharged() public {
        _deposit(buyer, 100_000_000);
        uint256 sessionId = _open(buyer, apiId, appKey, 0, _defaultExpiry());

        NullFetchVault.Session memory session = vault.getSession(sessionId);
        assertEq(decrypt(session.setAside, address(vault), buyerKey), 0, "set aside");
        assertEq(_balance(buyer, buyerKey), 100_000_000, "balance untouched");
    }

    function test_twoSessionsTakeTheBalanceInOrder() public {
        _deposit(buyer, 100_000_000);
        uint256 first = _open(buyer, apiId, appKey, 60_000_000, _defaultExpiry());
        uint256 second = _open(buyer, apiId, makeAddr("secondKey"), 60_000_000, _defaultExpiry());

        assertEq(decrypt(vault.getSession(first).setAside, address(vault), buyerKey), 60_000_000, "first");
        assertEq(
            decrypt(vault.getSession(second).setAside, address(vault), buyerKey),
            40_000_000,
            "second gets what is left, not its full cap"
        );
        assertEq(_balance(buyer, buyerKey), 0, "balance emptied");
    }

    // --------------------------------------------------- stored public state

    function test_openSessionStoresTheSessionAndEmits() public {
        _deposit(buyer, 100_000_000);
        uint64 expiresAt = _defaultExpiry();

        // Encrypt first: encryptUint64 emits its own logs, and expectEmit watches the next call.
        (externalEuint64 cap, bytes memory proof) = encryptUint64(30_000_000, address(vault), buyer);
        vm.expectEmit(true, true, true, true, address(vault));
        emit SessionOpened(1, buyer, apiId, appKey, 1_000, expiresAt);
        vm.prank(buyer);
        uint256 sessionId = vault.openSession(apiId, appKey, cap, cap, proof, expiresAt);

        assertEq(sessionId, 1, "ids start at 1");
        assertEq(vault.sessionCount(), 1);

        NullFetchVault.Session memory session = vault.getSession(sessionId);
        assertEq(session.buyer, buyer);
        assertEq(session.apiId, apiId);
        assertEq(session.sessionKey, appKey);
        assertEq(session.pricePerCall, 1_000);
        assertEq(session.expiresAt, expiresAt);
        assertEq(session.revokedAt, 0);
        assertFalse(session.closed);

        assertEq(vault.liveSessionOfKey(buyer, apiId, appKey), sessionId);
        assertEq(vault.liveSessionCount(buyer, apiId), 1);
        assertEq(vault.sessionEnd(sessionId), expiresAt, "end is the expiry until a revoke moves it");
    }

    function test_pricePerCallIsSnapshotAtOpen() public {
        _deposit(buyer, 100_000_000);
        uint256 sessionId = _open(buyer, apiId, appKey, 30_000_000, _defaultExpiry());

        vm.prank(seller);
        vault.updateApi(apiId, settler, 9_999, true);

        assertEq(vault.getSession(sessionId).pricePerCall, 1_000, "a price change cannot reach an open session");
        assertEq(vault.getApi(apiId).pricePerCall, 9_999, "but it does change the API");
    }

    function test_getSessionAndSessionEndRejectAnUnknownId() public {
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.UnknownSession.selector, 0));
        vault.getSession(0);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.UnknownSession.selector, 1));
        vault.getSession(1);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.UnknownSession.selector, 1));
        vault.sessionEnd(1);
    }

    // --------------------------------------------------------- public guards

    function test_openSessionRejectsAnUnknownApi() public {
        (externalEuint64 cap, bytes memory proof) = encryptUint64(1, address(vault), buyer);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.UnknownApi.selector, 7));
        vault.openSession(7, appKey, cap, cap, proof, _defaultExpiry());
    }

    function test_openSessionRejectsAnInactiveApi() public {
        vm.prank(seller);
        vault.updateApi(apiId, settler, 1_000, false);

        (externalEuint64 cap, bytes memory proof) = encryptUint64(1, address(vault), buyer);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.ApiInactive.selector, apiId));
        vault.openSession(apiId, appKey, cap, cap, proof, _defaultExpiry());
    }

    function test_openSessionRejectsAZeroSessionKey() public {
        (externalEuint64 cap, bytes memory proof) = encryptUint64(1, address(vault), buyer);
        vm.prank(buyer);
        vm.expectRevert(NullFetchVault.ZeroAddress.selector);
        vault.openSession(apiId, address(0), cap, cap, proof, _defaultExpiry());
    }

    /// `FHE.fromExternal(h, "")` does not verify a proof: it falls through to an ACL check that a
    /// transient grant satisfies, and returns the globally shared zero for `bytes32(0)` with no check
    /// at all. A buyer could set aside their whole balance by passing its own handle, and two buyers
    /// passing a zero word would share a set-aside and a balance row.
    function test_openSessionRejectsAnEmptyInputProof() public {
        _deposit(buyer, 50_000_000);
        bytes32 balanceHandle = euint64.unwrap(vault.confidentialBalanceOf(buyer));

        vm.prank(buyer);
        vm.expectRevert(NullFetchVault.MissingInputProof.selector);
        vault.openSession(
            apiId,
            appKey,
            externalEuint64.wrap(balanceHandle),
            externalEuint64.wrap(balanceHandle),
            "",
            _defaultExpiry()
        );

        vm.prank(buyer);
        vm.expectRevert(NullFetchVault.MissingInputProof.selector);
        vault.openSession(
            apiId, appKey, externalEuint64.wrap(bytes32(0)), externalEuint64.wrap(bytes32(0)), "", _defaultExpiry()
        );
    }

    function test_openSessionRejectsAnExpiryBelowMinDuration() public {
        uint64 tooSoon = uint64(block.timestamp) + vault.MIN_DURATION() - 1;
        (externalEuint64 cap, bytes memory proof) = encryptUint64(1, address(vault), buyer);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.BadExpiry.selector, tooSoon));
        vault.openSession(apiId, appKey, cap, cap, proof, tooSoon);
    }

    function test_openSessionAcceptsExactlyMinDuration() public {
        uint64 atMin = uint64(block.timestamp) + vault.MIN_DURATION();
        uint256 sessionId = _open(buyer, apiId, appKey, 1, atMin);
        assertEq(vault.getSession(sessionId).expiresAt, atMin);
    }

    function test_openSessionRejectsAnExpiryAboveMaxDuration() public {
        uint64 tooLate = uint64(block.timestamp) + vault.MAX_DURATION() + 1;
        (externalEuint64 cap, bytes memory proof) = encryptUint64(1, address(vault), buyer);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.BadExpiry.selector, tooLate));
        vault.openSession(apiId, appKey, cap, cap, proof, tooLate);
    }

    function test_openSessionAcceptsExactlyMaxDuration() public {
        uint64 atMax = uint64(block.timestamp) + vault.MAX_DURATION();
        uint256 sessionId = _open(buyer, apiId, appKey, 1, atMax);
        assertEq(vault.getSession(sessionId).expiresAt, atMax);
    }

    /// @dev The HCU depth cap counts the longest chain of dependent operations in a transaction, and
    ///      a whole forge test is one transaction, so 32 opens that are 32 transactions on chain pile
    ///      into one chain here. Measured: depth resets at a real transaction boundary, so this is a
    ///      harness artifact, not a limit this loop would meet on chain. The cap is lifted for the
    ///      setup only; `test_openSessionFitsTheHcuBudget` holds one open to both real budgets.
    function test_openSessionRejectsMoreThanMaxLiveSessions() public {
        disableHCUDepthLimit();
        _deposit(buyer, 100_000_000);
        uint16 cap = vault.MAX_LIVE_SESSIONS();
        for (uint16 i = 0; i < cap; i++) {
            _open(buyer, apiId, address(uint160(0xA11CE + i)), 1_000, _defaultExpiry());
        }
        assertEq(vault.liveSessionCount(buyer, apiId), cap);

        (externalEuint64 encrypted, bytes memory proof) = encryptUint64(1_000, address(vault), buyer);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.TooManySessions.selector, buyer, apiId));
        vault.openSession(apiId, address(uint160(0xB0B)), encrypted, encrypted, proof, _defaultExpiry());
    }

    // ------------------------------------- I11: one live session per key, per buyer, per API

    function test_aSecondSessionOnTheSameKeyIsRejected() public {
        _deposit(buyer, 100_000_000);
        uint256 first = _open(buyer, apiId, appKey, 10_000_000, _defaultExpiry());

        (externalEuint64 cap, bytes memory proof) = encryptUint64(10_000_000, address(vault), buyer);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.KeyInUse.selector, appKey, first));
        vault.openSession(apiId, appKey, cap, cap, proof, _defaultExpiry());
    }

    function test_oneKeyCanServeTwoBuyers() public {
        _deposit(buyer, 100_000_000);
        _deposit(otherBuyer, 100_000_000);

        uint256 mine = _open(buyer, apiId, appKey, 10_000_000, _defaultExpiry());
        uint256 theirs = _open(otherBuyer, apiId, appKey, 20_000_000, _defaultExpiry());

        assertTrue(mine != theirs, "two distinct sessions");
        assertEq(vault.liveSessionOfKey(buyer, apiId, appKey), mine);
        assertEq(vault.liveSessionOfKey(otherBuyer, apiId, appKey), theirs);
    }

    function test_aThirdPartyCannotLockABuyersKey() public {
        _deposit(buyer, 100_000_000);
        // The attacker opens on the buyer's intended key first. The registry is per buyer, so this
        // takes nothing from the buyer.
        _open(otherBuyer, apiId, appKey, 0, _defaultExpiry());

        uint256 mine = _open(buyer, apiId, appKey, 10_000_000, _defaultExpiry());
        assertEq(decrypt(vault.getSession(mine).setAside, address(vault), buyerKey), 10_000_000);
    }

    function test_oneKeyCanServeTwoApis() public {
        _deposit(buyer, 100_000_000);
        vm.prank(seller);
        uint256 secondApi = vault.registerApi("Other RPC", "https://other.invalid/rpc", 2_000, settler);

        uint256 first = _open(buyer, apiId, appKey, 10_000_000, _defaultExpiry());
        uint256 second = _open(buyer, secondApi, appKey, 20_000_000, _defaultExpiry());

        assertTrue(first != second);
        assertEq(vault.liveSessionCount(buyer, apiId), 1);
        assertEq(vault.liveSessionCount(buyer, secondApi), 1);
    }

    // ------------------------------------------------ I4: who can read a set-aside

    function test_onlyTheBuyerTheSettlerAndTheVaultCanReadASetAside() public {
        _deposit(buyer, 100_000_000);
        uint256 sessionId = _open(buyer, apiId, appKey, 30_000_000, _defaultExpiry());
        bytes32 handle = euint64.unwrap(vault.getSession(sessionId).setAside);

        // Real decrypts prove the positive cases: they enforce the ACL.
        assertEq(decrypt(euint64.wrap(handle), address(vault), buyerKey), 30_000_000, "buyer");
        assertEq(decrypt(euint64.wrap(handle), address(vault), settlerKey), 30_000_000, "settler");

        assertTrue(acl.persistAllowed(handle, address(vault)), "vault");
        assertFalse(acl.persistAllowed(handle, seller), "the API owner, who is not the settler");
        assertFalse(acl.persistAllowed(handle, otherBuyer), "another buyer");
        assertFalse(acl.persistAllowed(handle, otherSettler), "another API's settler");
        assertFalse(acl.persistAllowed(handle, appKey), "the session key itself");
        assertFalse(acl.persistAllowed(handle, address(this)), "the deployer");
        assertFalse(acl.persistAllowed(handle, address(token)), "the token");
    }

    function test_aSettlerCannotReadAnotherApisSetAside() public {
        _deposit(buyer, 100_000_000);
        vm.prank(makeAddr("otherSeller"));
        uint256 otherApi = vault.registerApi("Theirs", "https://theirs.invalid", 1_000, otherSettler);

        uint256 mine = _open(buyer, apiId, appKey, 30_000_000, _defaultExpiry());
        uint256 theirs = _open(buyer, otherApi, makeAddr("theirKey"), 10_000_000, _defaultExpiry());

        assertFalse(acl.persistAllowed(euint64.unwrap(vault.getSession(mine).setAside), otherSettler), "theirs on mine");
        assertFalse(acl.persistAllowed(euint64.unwrap(vault.getSession(theirs).setAside), settler), "mine on theirs");
    }

    /// A buyer's remaining balance is theirs alone. Opening a session must not widen it to the
    /// settler, even though the settler may read what was set aside out of it.
    function test_openingASessionDoesNotGrantTheSettlerTheBalance() public {
        _deposit(buyer, 100_000_000);
        _open(buyer, apiId, appKey, 30_000_000, _defaultExpiry());

        bytes32 balanceHandle = euint64.unwrap(vault.confidentialBalanceOf(buyer));
        assertTrue(acl.persistAllowed(balanceHandle, buyer), "buyer");
        assertTrue(acl.persistAllowed(balanceHandle, address(vault)), "vault");
        assertFalse(acl.persistAllowed(balanceHandle, settler), "the settler");
        assertFalse(acl.persistAllowed(balanceHandle, seller), "the API owner");
    }

    // --------------------------------- refreshAcl, the positive cases deferred from the registry tests

    function test_refreshAclGrantsTheNewSettlerAfterARotation() public {
        _deposit(buyer, 100_000_000);
        uint256 sessionId = _open(buyer, apiId, appKey, 30_000_000, _defaultExpiry());

        vm.prank(seller);
        vault.updateApi(apiId, otherSettler, 1_000, true);

        bytes32 before = euint64.unwrap(vault.getSession(sessionId).setAside);
        assertFalse(acl.persistAllowed(before, otherSettler), "the new settler starts with nothing");

        vm.prank(seller);
        vault.refreshAcl(sessionId);

        NullFetchVault.Session memory session = vault.getSession(sessionId);
        assertEq(decrypt(session.setAside, address(vault), otherSettlerKey), 30_000_000, "new settler reads it");
        assertEq(decrypt(session.spent, address(vault), otherSettlerKey), 0, "and reads spending");
        // Grants cannot be taken back, so the old settler keeps what it had. This is in the threat model.
        assertTrue(acl.persistAllowed(euint64.unwrap(session.setAside), settler), "the old settler keeps it");
    }

    function test_refreshAclDoesNotGrantTheCaller() public {
        _deposit(buyer, 100_000_000);
        uint256 sessionId = _open(buyer, apiId, appKey, 30_000_000, _defaultExpiry());

        vm.prank(seller);
        vault.refreshAcl(sessionId);

        // The owner is not the settler here, and refreshAcl grants only the settler.
        assertFalse(acl.persistAllowed(euint64.unwrap(vault.getSession(sessionId).setAside), seller), "the owner");
    }

    function test_refreshAclRejectsAnotherSellerWithTheirOwnApi() public {
        _deposit(buyer, 100_000_000);
        uint256 sessionId = _open(buyer, apiId, appKey, 30_000_000, _defaultExpiry());

        address otherSeller = makeAddr("otherSeller");
        vm.prank(otherSeller);
        vault.registerApi("Theirs", "https://theirs.invalid", 1_000, otherSettler);

        vm.prank(otherSeller);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NotApiOwner.selector, apiId, otherSeller));
        vault.refreshAcl(sessionId);

        assertFalse(acl.persistAllowed(euint64.unwrap(vault.getSession(sessionId).setAside), otherSettler));
    }
}

/// @dev Measured on its own, because a whole forge test is one transaction: the deposit has to sit
///      in setUp, behind a real transaction boundary, or its chain is counted into the open's depth.
contract NullFetchVaultSessionCostTest is TestFhevm {
    NullFetchVault internal vault;
    ConfidentialTokenMock internal token;
    address internal buyer;
    uint256 internal apiId;

    function setUp() public override {
        super.setUp();
        token = new ConfidentialTokenMock("Confidential USDC (Mock)", "cUSDCMock");
        vault = new NullFetchVault(token);
        buyer = makeAddr("buyer");
        token.mint(buyer, 100_000_000);

        vm.prank(makeAddr("seller"));
        apiId = vault.registerApi("Demo RPC", "https://demo.invalid/rpc", 1_000, makeAddr("settler"));

        (externalEuint64 encrypted, bytes memory proof) = encryptUint64(100_000_000, address(token), buyer);
        vm.prank(buyer);
        token.confidentialTransferAndCall(address(vault), encrypted, proof, "");

        vm.warp(1_800_000_000);
    }

    /// Records what one open costs against the limits read from the deployed HCULimit:
    /// 20,000,000 HCU per transaction and 5,000,000 of depth. A change that pushes either toward
    /// its cap fails here rather than on chain.
    function test_openSessionFitsTheHcuBudget() public {
        (externalEuint64 cap, bytes memory proof) = encryptUint64(30_000_000, address(vault), buyer);

        resetHCU();
        vm.prank(buyer);
        vault.openSession(apiId, makeAddr("appKey"), cap, cap, proof, uint64(block.timestamp) + 7 days);
        FhevmHCUMeter memory meter = lastHCU();

        emit log_named_uint("openSession HCU", meter.transaction);
        emit log_named_uint("openSession HCU depth", meter.maxHandle);
        assertLt(meter.transaction, 20_000_000, "per-transaction budget");
        assertLt(meter.maxHandle, 5_000_000, "depth budget");
    }

    function test_depositFitsTheHcuBudget() public {
        (externalEuint64 encrypted, bytes memory proof) = encryptUint64(5_000_000, address(token), buyer);

        resetHCU();
        vm.prank(buyer);
        token.confidentialTransferAndCall(address(vault), encrypted, proof, "");
        FhevmHCUMeter memory meter = lastHCU();

        emit log_named_uint("deposit HCU", meter.transaction);
        emit log_named_uint("deposit HCU depth", meter.maxHandle);
        assertLt(meter.transaction, 20_000_000, "per-transaction budget");
        assertLt(meter.maxHandle, 5_000_000, "depth budget");
    }
}

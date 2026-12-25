// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {TypedValue} from "@fhevm/forge/TypedValue.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";

import {NullFetchVault} from "../src/NullFetchVault.sol";
import {ConfidentialTokenMock} from "./mocks/ConfidentialTokenMock.sol";

/// @dev Batch settlement. Idempotence, the clamp to the set-aside (I2), who may settle (I8),
///      who may read spending and revenue (I4), and what happens to an ineligible session.
contract NullFetchVaultSettleTest is TestFhevm {
    NullFetchVault internal vault;
    ConfidentialTokenMock internal token;
    IACL internal acl;

    address internal buyer;
    uint256 internal buyerKey;
    address internal seller;
    uint256 internal sellerKey;
    address internal settler;
    uint256 internal settlerKey;
    address internal otherSettler;
    uint256 internal otherSettlerKey;

    uint256 internal apiId;
    uint256 internal sessionId;
    uint64 internal expiresAt;

    event Settled(uint256 indexed apiId, uint256 indexed batchId, uint256[] sessionIds);

    function setUp() public override {
        super.setUp();
        token = new ConfidentialTokenMock("Confidential USDC (Mock)", "cUSDCMock");
        vault = new NullFetchVault(token);
        acl = IACL(getFhevmCoprocessorConfigOf(address(vault)).acl);

        (buyer, buyerKey) = makeAddrAndKey("buyer");
        (seller, sellerKey) = makeAddrAndKey("seller");
        (settler, settlerKey) = makeAddrAndKey("settler");
        (otherSettler, otherSettlerKey) = makeAddrAndKey("otherSettler");

        token.mint(buyer, 100_000_000);
        vm.warp(1_800_000_000);

        vm.prank(seller);
        apiId = vault.registerApi("Demo RPC", "https://demo.invalid/rpc", 1_000, settler);

        (externalEuint64 deposited, bytes memory depositProof) = encryptUint64(100_000_000, address(token), buyer);
        vm.prank(buyer);
        token.confidentialTransferAndCall(address(vault), deposited, depositProof, "");

        expiresAt = uint64(block.timestamp) + 7 days;
        sessionId = _open(apiId, makeAddr("appKey"), 10_000);
    }

    // ------------------------------------------------------------- helpers

    function _open(uint256 api, address key, uint64 cap) internal returns (uint256 id) {
        (externalEuint64 encrypted, bytes memory proof) = encryptUint64(cap, address(vault), buyer);
        vm.prank(buyer);
        id = vault.openSession(api, key, encrypted, encrypted, proof, expiresAt);
    }

    function _one(uint256 id) internal pure returns (uint256[] memory ids) {
        ids = new uint256[](1);
        ids[0] = id;
    }

    /// Encrypts one batch of totals under a single input proof, as the gate does.
    function _totals(address who, uint64[] memory amounts)
        internal
        returns (externalEuint64[] memory handles, bytes memory proof)
    {
        TypedValue[] memory values = new TypedValue[](amounts.length);
        for (uint256 i = 0; i < amounts.length; i++) {
            values[i] = tvUint64(amounts[i]);
        }
        EncryptedInput memory input = encryptValues(values, address(vault), who);
        handles = new externalEuint64[](amounts.length);
        for (uint256 i = 0; i < amounts.length; i++) {
            handles[i] = externalEuint64.wrap(input._h[i]);
        }
        proof = input._ip;
    }

    function _oneTotal(uint64 amount) internal returns (externalEuint64[] memory, bytes memory) {
        uint64[] memory amounts = new uint64[](1);
        amounts[0] = amount;
        return _totals(settler, amounts);
    }

    function _settle(uint256 id, uint64 total) internal {
        (externalEuint64[] memory handles, bytes memory proof) = _oneTotal(total);
        resetHCU();
        vm.prank(settler);
        vault.settle(apiId, _one(id), handles, proof);
    }

    function _spent(uint256 id, uint256 key) internal returns (uint64) {
        return decrypt(vault.getSession(id).spent, address(vault), key);
    }

    function _revenue(address who, uint256 key) internal returns (uint64) {
        return decrypt(vault.confidentialRevenueOf(who), address(vault), key);
    }

    // ------------------------------------------------------ charging

    function test_settleChargesTheReportedTotal() public {
        _settle(sessionId, 5_000);
        assertEq(_spent(sessionId, buyerKey), 5_000, "spent");
        assertEq(_revenue(seller, sellerKey), 5_000, "revenue");
    }

    function test_settleIsIdempotent() public {
        _settle(sessionId, 5_000);
        _settle(sessionId, 5_000);
        assertEq(_spent(sessionId, buyerKey), 5_000, "the same total charges once");
        assertEq(_revenue(seller, sellerKey), 5_000, "and pays once");
    }

    function test_settleChargesOnlyWhatIsNew() public {
        _settle(sessionId, 5_000);
        _settle(sessionId, 8_000);
        assertEq(_spent(sessionId, buyerKey), 8_000, "cumulative, not a sum of deltas");
        assertEq(_revenue(seller, sellerKey), 8_000);
    }

    /// I2: never charge past what the buyer set aside, whatever the settler reports.
    function test_settleClampsToTheSetAside() public {
        _settle(sessionId, type(uint64).max);
        assertEq(_spent(sessionId, buyerKey), 10_000, "clamped to the set-aside");
        assertEq(_revenue(seller, sellerKey), 10_000, "and the seller is paid no more");
    }

    function test_settleClampsAcrossSeveralCalls() public {
        _settle(sessionId, 9_000);
        _settle(sessionId, 50_000);
        _settle(sessionId, 50_000);
        assertEq(_spent(sessionId, buyerKey), 10_000, "still the set-aside");
        assertEq(_revenue(seller, sellerKey), 10_000);
    }

    function test_aTotalBelowWhatIsSettledChargesNothing() public {
        _settle(sessionId, 8_000);
        _settle(sessionId, 3_000);
        assertEq(_spent(sessionId, buyerKey), 8_000, "saturates to zero rather than wrapping");
        assertEq(_revenue(seller, sellerKey), 8_000, "and credits the seller nothing");
    }

    function test_revenueAddsUpAcrossTwoOfTheOwnersApis() public {
        vm.prank(seller);
        uint256 secondApi = vault.registerApi("Other RPC", "https://other.invalid", 2_000, settler);
        uint256 second = _open(secondApi, makeAddr("secondKey"), 7_000);

        _settle(sessionId, 4_000);

        (externalEuint64[] memory handles, bytes memory proof) = _oneTotal(3_000);
        vm.prank(settler);
        vault.settle(secondApi, _one(second), handles, proof);

        assertEq(_revenue(seller, sellerKey), 7_000, "one revenue balance across the owner's APIs");
    }

    // --------------------------------------------------- I8: who may settle

    function test_settleRejectsAnyoneButTheApiSettler() public {
        address[4] memory outsiders = [buyer, seller, otherSettler, makeAddr("nobody")];
        for (uint256 i = 0; i < outsiders.length; i++) {
            (externalEuint64[] memory handles, bytes memory proof) = _totals(outsiders[i], _amounts(5_000));
            vm.prank(outsiders[i]);
            vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NotSettler.selector, apiId, outsiders[i]));
            vault.settle(apiId, _one(sessionId), handles, proof);
        }
        assertEq(_spent(sessionId, buyerKey), 0, "nothing was charged");
    }

    function test_aSettlerCannotSettleAnotherApisSessions() public {
        vm.prank(makeAddr("otherSeller"));
        uint256 otherApi = vault.registerApi("Theirs", "https://theirs.invalid", 1_000, otherSettler);

        // Naming our session under their API skips it: the session is not of that API.
        (externalEuint64[] memory handles, bytes memory proof) = _totals(otherSettler, _amounts(5_000));
        vm.prank(otherSettler);
        vault.settle(otherApi, _one(sessionId), handles, proof);

        assertEq(_spent(sessionId, buyerKey), 0, "untouched");
    }

    function test_aRotatedSettlerSettlesAndTheOldOneCannot() public {
        vm.prank(seller);
        vault.updateApi(apiId, otherSettler, 1_000, true);

        (externalEuint64[] memory stale, bytes memory staleProof) = _totals(settler, _amounts(5_000));
        vm.prank(settler);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NotSettler.selector, apiId, settler));
        vault.settle(apiId, _one(sessionId), stale, staleProof);

        (externalEuint64[] memory handles, bytes memory proof) = _totals(otherSettler, _amounts(5_000));
        vm.prank(otherSettler);
        vault.settle(apiId, _one(sessionId), handles, proof);
        assertEq(_spent(sessionId, buyerKey), 5_000, "the new settler can settle");
    }

    function _amounts(uint64 a) internal pure returns (uint64[] memory out) {
        out = new uint64[](1);
        out[0] = a;
    }

    // ------------------------------------------------- malformed batches

    function test_settleRejectsAnEmptyBatch() public {
        (externalEuint64[] memory handles, bytes memory proof) = _oneTotal(1);
        externalEuint64[] memory none = new externalEuint64[](0);
        vm.prank(settler);
        vm.expectRevert(NullFetchVault.EmptyBatch.selector);
        vault.settle(apiId, new uint256[](0), none, proof);
        handles;
    }

    /// The same hole as `openSession`: with no proof a settler could charge a session using a handle
    /// it was merely lent, such as the session's own set-aside, instead of a total it encrypted.
    function test_settleRejectsAnEmptyInputProof() public {
        externalEuint64[] memory handles = new externalEuint64[](1);
        handles[0] = externalEuint64.wrap(euint64.unwrap(vault.getSession(sessionId).setAside));

        vm.prank(settler);
        vm.expectRevert(NullFetchVault.MissingInputProof.selector);
        vault.settle(apiId, _one(sessionId), handles, "");
    }

    function test_settleRejectsMismatchedLengths() public {
        uint64[] memory two = new uint64[](2);
        two[0] = 1_000;
        two[1] = 2_000;
        (externalEuint64[] memory handles, bytes memory proof) = _totals(settler, two);

        vm.prank(settler);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.LengthMismatch.selector, 1, 2));
        vault.settle(apiId, _one(sessionId), handles, proof);
    }

    function test_settleRejectsAnOversizedBatch() public {
        uint256 size = vault.MAX_BATCH() + 1;
        uint256[] memory ids = new uint256[](size);
        externalEuint64[] memory handles = new externalEuint64[](size);
        for (uint256 i = 0; i < size; i++) {
            ids[i] = i + 1;
        }
        vm.prank(settler);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.BatchTooLarge.selector, size));
        vault.settle(apiId, ids, handles, "");
    }

    function test_settleRejectsARepeatedSessionId() public {
        uint256[] memory ids = new uint256[](2);
        ids[0] = sessionId;
        ids[1] = sessionId;
        uint64[] memory two = new uint64[](2);
        two[0] = 9_000;
        two[1] = 9_000;
        (externalEuint64[] memory handles, bytes memory proof) = _totals(settler, two);

        vm.prank(settler);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.BatchNotSorted.selector, 1, sessionId));
        vault.settle(apiId, ids, handles, proof);

        assertEq(_spent(sessionId, buyerKey), 0, "a duplicate cannot charge twice");
    }

    function test_settleRejectsAnOutOfOrderBatch() public {
        uint256 second = _open(apiId, makeAddr("secondKey"), 5_000);
        uint256[] memory ids = new uint256[](2);
        ids[0] = second;
        ids[1] = sessionId;
        uint64[] memory two = new uint64[](2);
        two[0] = 1_000;
        two[1] = 1_000;
        (externalEuint64[] memory handles, bytes memory proof) = _totals(settler, two);

        vm.prank(settler);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.BatchNotSorted.selector, 1, sessionId));
        vault.settle(apiId, ids, handles, proof);
    }

    // ------------------------------------- skipping, not reverting

    function test_settleSkipsASessionPastItsWindow() public {
        vm.warp(uint256(expiresAt) + vault.GRACE() + 1);
        _settle(sessionId, 5_000);
        assertEq(_spent(sessionId, buyerKey), 0, "too late to settle");
    }

    function test_settleStillChargesAtTheLastMomentOfTheGrace() public {
        vm.warp(uint256(expiresAt) + vault.GRACE());
        _settle(sessionId, 5_000);
        assertEq(_spent(sessionId, buyerKey), 5_000, "the window is inclusive at its end");
    }

    function test_settleSkipsAnUnknownSessionId() public {
        _settle(9_999, 5_000);
        // Nothing eligible means nothing written, so there is no revenue handle to read. Asserting
        // on the raw handle rather than decrypting it, because an unset handle has no plaintext.
        assertEq(euint64.unwrap(vault.confidentialRevenueOf(seller)), bytes32(0), "nothing charged, nothing reverted");
        assertEq(vault.batchCount(apiId), 1, "the batch still counted");
    }

    function test_oneIneligibleSessionDoesNotCostTheOthersTheirBatch() public {
        uint256 second = _open(apiId, makeAddr("secondKey"), 5_000);

        uint256[] memory ids = new uint256[](3);
        ids[0] = sessionId;
        ids[1] = second;
        ids[2] = 9_999; // names no session
        uint64[] memory amounts = new uint64[](3);
        amounts[0] = 4_000;
        amounts[1] = 3_000;
        amounts[2] = 1_000;
        (externalEuint64[] memory handles, bytes memory proof) = _totals(settler, amounts);

        vm.prank(settler);
        vault.settle(apiId, ids, handles, proof);

        assertEq(_spent(sessionId, buyerKey), 4_000, "first charged");
        assertEq(_spent(second, buyerKey), 3_000, "second charged");
        assertEq(_revenue(seller, sellerKey), 7_000, "and only those two paid");
    }

    // ------------------------------------------------- I4: who can read

    function test_onlyTheBuyerTheSettlerAndTheVaultCanReadSpending() public {
        _settle(sessionId, 5_000);
        bytes32 handle = euint64.unwrap(vault.getSession(sessionId).spent);

        assertEq(decrypt(euint64.wrap(handle), address(vault), buyerKey), 5_000, "buyer");
        assertEq(decrypt(euint64.wrap(handle), address(vault), settlerKey), 5_000, "settler");

        assertTrue(acl.persistAllowed(handle, address(vault)), "vault");
        assertFalse(acl.persistAllowed(handle, seller), "the API owner, who is not the settler");
        assertFalse(acl.persistAllowed(handle, otherSettler), "another API's settler");
        assertFalse(acl.persistAllowed(handle, address(this)), "the deployer");
        assertFalse(acl.persistAllowed(handle, address(token)), "the token");
    }

    function test_onlyTheOwnerAndTheVaultCanReadRevenue() public {
        _settle(sessionId, 5_000);
        bytes32 handle = euint64.unwrap(vault.confidentialRevenueOf(seller));

        assertEq(decrypt(euint64.wrap(handle), address(vault), sellerKey), 5_000, "owner");

        assertTrue(acl.persistAllowed(handle, address(vault)), "vault");
        assertFalse(acl.persistAllowed(handle, settler), "the settler, which meters but is not paid");
        assertFalse(acl.persistAllowed(handle, buyer), "the buyer");
        assertFalse(acl.persistAllowed(handle, address(this)), "the deployer");
    }

    /// Both accumulators start life at zero and rise by the same charge, so the naive derivation
    /// gives them one handle and one allow list. They must stay apart, because equal handles are
    /// readable by everyone on either list and the public handles say which sessions carry them.
    function test_spendingAndRevenueAreNotTheSameHandle() public {
        _settle(sessionId, 5_000);

        bytes32 spentHandle = euint64.unwrap(vault.getSession(sessionId).spent);
        bytes32 revenueHandle = euint64.unwrap(vault.confidentialRevenueOf(seller));

        assertEq(decrypt(euint64.wrap(spentHandle), address(vault), buyerKey), 5_000, "equal values");
        assertEq(decrypt(euint64.wrap(revenueHandle), address(vault), sellerKey), 5_000, "equal values");
        assertTrue(spentHandle != revenueHandle, "but distinct handles");

        // And they stay apart once both chains are running.
        _settle(sessionId, 6_000);
        assertTrue(
            euint64.unwrap(vault.getSession(sessionId).spent) != euint64.unwrap(vault.confidentialRevenueOf(seller)),
            "distinct after a second settle"
        );
    }

    /// Two sessions whose spending reaches the same figure the same way would otherwise share a
    /// handle, which would let anyone on either allow list read the other buyer's session.
    function test_twoSessionsAtTheSameFigureAreNotTheSameHandle() public {
        uint256 second = _open(apiId, makeAddr("secondKey"), 10_000);

        uint256[] memory ids = new uint256[](2);
        ids[0] = sessionId < second ? sessionId : second;
        ids[1] = sessionId < second ? second : sessionId;
        uint64[] memory amounts = new uint64[](2);
        amounts[0] = 5_000;
        amounts[1] = 5_000;
        (externalEuint64[] memory handles, bytes memory proof) = _totals(settler, amounts);

        vm.prank(settler);
        vault.settle(apiId, ids, handles, proof);

        assertEq(_spent(sessionId, buyerKey), 5_000);
        assertEq(_spent(second, buyerKey), 5_000);
        assertTrue(
            euint64.unwrap(vault.getSession(sessionId).spent) != euint64.unwrap(vault.getSession(second).spent),
            "same figure, distinct handles"
        );
    }

    // --------------------------------------------------------- bookkeeping

    /// The event names what was charged, not what the caller passed. Registration is permissionless,
    /// so otherwise anyone could publish another seller's session ids for the price of the gas: every
    /// id would be skipped as not of their API, and the event would carry them all the same.
    function test_aStrangerCannotNameAnotherSellersSessionsInAnEvent() public {
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        uint256 theirApi = vault.registerApi("Theirs", "https://theirs.invalid", 1_000, stranger);

        (externalEuint64[] memory handles, bytes memory proof) = _totals(stranger, _amounts(1_000));

        vm.expectEmit(true, true, true, true, address(vault));
        emit Settled(theirApi, 1, new uint256[](0));
        vm.prank(stranger);
        vault.settle(theirApi, _one(sessionId), handles, proof);

        assertEq(plaintextOf(vault.getSession(sessionId).spent), 0, "and nothing was charged");
    }

    /// A batch that mixes one chargeable session with one id that names nothing: the event names the
    /// first and not the second, so a reader can tell which ids were actually charged.
    function test_theSettledEventNamesOnlyTheSessionsItCharged() public {
        uint256[] memory both = new uint256[](2);
        both[0] = sessionId;
        both[1] = sessionId + 1_000; // no such session

        uint64[] memory totals = new uint64[](2);
        totals[0] = 1_000;
        totals[1] = 1_000;
        (externalEuint64[] memory handles, bytes memory proof) = _totals(settler, totals);

        uint256[] memory expected = new uint256[](1);
        expected[0] = sessionId;

        vm.expectEmit(true, true, true, true, address(vault));
        emit Settled(apiId, 1, expected);
        vm.prank(settler);
        vault.settle(apiId, both, handles, proof);
    }

    function test_settleEmitsTheBatchAndCountsIt() public {
        (externalEuint64[] memory handles, bytes memory proof) = _oneTotal(5_000);
        uint256[] memory ids = _one(sessionId);

        vm.expectEmit(true, true, true, true, address(vault));
        emit Settled(apiId, 1, ids);
        vm.prank(settler);
        uint256 batchId = vault.settle(apiId, ids, handles, proof);

        assertEq(batchId, 1);
        assertEq(vault.batchCount(apiId), 1);

        (externalEuint64[] memory again, bytes memory againProof) = _oneTotal(6_000);
        vm.prank(settler);
        assertEq(vault.settle(apiId, ids, again, againProof), 2, "batch ids rise per API");
        assertEq(vault.batchCount(apiId), 2);
    }

    function test_settleRejectsAnUnknownApi() public {
        (externalEuint64[] memory handles, bytes memory proof) = _oneTotal(5_000);
        vm.prank(settler);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.UnknownApi.selector, 7));
        vault.settle(7, _one(sessionId), handles, proof);
    }
}

/// @dev Sizes the batch. The sessions are opened in setUp, behind a real transaction boundary, so
///      the settle call is measured on its own chain rather than on top of theirs.
contract NullFetchVaultBatchSizeTest is TestFhevm {
    NullFetchVault internal vault;
    ConfidentialTokenMock internal token;

    address internal buyer;
    address internal settler;
    uint256 internal apiId;
    uint256[] internal ids;

    function setUp() public override {
        super.setUp();
        // Opening MAX_BATCH sessions is MAX_BATCH transactions on chain, one here, so their chains
        // pile into one depth figure. Lifted for the setup only; the measurement below is unaffected,
        // because depth resets at the boundary between setUp and the test body.
        disableHCUDepthLimit();

        token = new ConfidentialTokenMock("Confidential USDC (Mock)", "cUSDCMock");
        vault = new NullFetchVault(token);
        buyer = makeAddr("buyer");
        settler = makeAddr("settler");
        token.mint(buyer, 100_000_000);
        vm.warp(1_800_000_000);

        vm.prank(makeAddr("seller"));
        apiId = vault.registerApi("Demo RPC", "https://demo.invalid/rpc", 1_000, settler);

        (externalEuint64 deposited, bytes memory depositProof) = encryptUint64(100_000_000, address(token), buyer);
        vm.prank(buyer);
        token.confidentialTransferAndCall(address(vault), deposited, depositProof, "");

        uint64 expiresAt = uint64(block.timestamp) + 7 days;
        for (uint256 i = 0; i < vault.MAX_BATCH(); i++) {
            (externalEuint64 cap, bytes memory proof) = encryptUint64(1_000_000, address(vault), buyer);
            vm.prank(buyer);
            ids.push(vault.openSession(apiId, address(uint160(0xA11CE + i)), cap, cap, proof, expiresAt));
        }
    }

    function test_aFullBatchFitsTheHcuBudget() public {
        _measureAFullBatch();
    }

    /// The dearest batch there is: every session in it settles for the first time that day, so every
    /// one of them has its ceiling worked out again.
    function test_aFullBatchOnANewDayFitsTheHcuBudget() public {
        vm.warp(block.timestamp + 1 days);
        _measureAFullBatch();
    }

    function _measureAFullBatch() internal {
        uint256 size = vault.MAX_BATCH();
        TypedValue[] memory values = new TypedValue[](size);
        for (uint256 i = 0; i < size; i++) {
            values[i] = tvUint64(5_000);
        }
        EncryptedInput memory input = encryptValues(values, address(vault), settler);
        externalEuint64[] memory handles = new externalEuint64[](size);
        for (uint256 i = 0; i < size; i++) {
            handles[i] = externalEuint64.wrap(input._h[i]);
        }

        resetHCU();
        vm.prank(settler);
        vault.settle(apiId, ids, handles, input._ip);
        FhevmHCUMeter memory meter = lastHCU();

        emit log_named_uint("batch size", size);
        emit log_named_uint("settle HCU", meter.transaction);
        emit log_named_uint("settle HCU depth", meter.maxHandle);
        emit log_named_uint("HCU per session", meter.transaction / size);
        emit log_named_uint("depth per session", meter.maxHandle / size);

        assertLt(meter.transaction, 20_000_000, "per-transaction budget");
        assertLt(meter.maxHandle, 5_000_000, "depth budget");
        // Keep the margin, not just the limit. A change that eats into it fails here rather than
        // costing a settler a round trip through the relayer to find out.
        assertLt(meter.transaction, 17_000_000, "at least 15 percent of the transaction budget spare");
    }
}

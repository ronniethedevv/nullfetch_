// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {TypedValue} from "@fhevm/forge/TypedValue.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";

import {NullFetchVault} from "../src/NullFetchVault.sol";
import {ConfidentialTokenMock} from "./mocks/ConfidentialTokenMock.sol";

/// @dev Shared by the suites below: a funded buyer, one listing, and ways to open and settle.
abstract contract DailyBase is TestFhevm {
    NullFetchVault internal vault;
    ConfidentialTokenMock internal token;
    IACL internal acl;

    address internal buyer;
    uint256 internal buyerKey;
    address internal seller;
    uint256 internal sellerKey;
    address internal settler;
    uint256 internal settlerKey;

    uint256 internal apiId;

    /// Midnight UTC, and the clock starts at noon.
    uint256 internal constant DAY = 20_834 days;

    function setUp() public virtual override {
        super.setUp();
        token = new ConfidentialTokenMock("Confidential USDC (Mock)", "cUSDCMock");
        vault = new NullFetchVault(token);
        acl = IACL(getFhevmCoprocessorConfigOf(address(vault)).acl);

        (buyer, buyerKey) = makeAddrAndKey("buyer");
        (seller, sellerKey) = makeAddrAndKey("seller");
        (settler, settlerKey) = makeAddrAndKey("settler");

        token.mint(buyer, 100_000_000);
        vm.warp(DAY + 12 hours);

        vm.prank(seller);
        apiId = vault.registerApi("Demo RPC", "https://demo.invalid/rpc", 1_000, settler);

        (externalEuint64 deposited, bytes memory depositProof) = encryptUint64(90_000_000, address(token), buyer);
        vm.prank(buyer);
        token.confidentialTransferAndCall(address(vault), deposited, depositProof, "");
    }

    /// Two values under one proof, which is how the buyer page and every other client sends them.
    function _open(string memory key, uint64 cap, uint64 daily) internal returns (uint256 id) {
        TypedValue[] memory values = new TypedValue[](2);
        values[0] = tvUint64(cap);
        values[1] = tvUint64(daily);
        EncryptedInput memory input = encryptValues(values, address(vault), buyer);
        vm.prank(buyer);
        id = vault.openSession(
            apiId,
            makeAddr(key),
            externalEuint64.wrap(input._h[0]),
            externalEuint64.wrap(input._h[1]),
            input._ip,
            uint64(block.timestamp) + 7 days
        );
    }

    function _settle(uint256 id, uint64 total) internal {
        (externalEuint64 handle, bytes memory proof) = encryptUint64(total, address(vault), settler);
        externalEuint64[] memory handles = new externalEuint64[](1);
        handles[0] = handle;
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        vm.prank(settler);
        vault.settle(apiId, ids, handles, proof);
    }

    function _spent(uint256 id) internal returns (uint64) {
        return decrypt(vault.getSession(id).spent, address(vault), buyerKey);
    }

    function _revenue() internal returns (uint64) {
        return decrypt(vault.confidentialRevenueOf(seller), address(vault), sellerKey);
    }

    function _balance() internal returns (uint64) {
        return decrypt(vault.confidentialBalanceOf(buyer), address(vault), buyerKey);
    }
}

/// @dev The daily limit: what may be charged in one UTC day, whatever the settler reports.
contract NullFetchVaultDailyTest is DailyBase {
    function test_aSessionStartsWithItsDailyLimitOnTheDayItOpens() public {
        uint256 id = _open("app", 10_000, 3_000);
        NullFetchVault.Session memory session = vault.getSession(id);
        assertEq(session.day, 20_834, "the UTC day it opened on");
        assertEq(decrypt(session.dailyLimit, address(vault), buyerKey), 3_000, "the limit asked for");
        assertEq(decrypt(session.dayCeiling, address(vault), buyerKey), 3_000, "and the whole of it to spend");
        assertEq(decrypt(session.setAside, address(vault), buyerKey), 10_000, "the full cap is still set aside");
    }

    function test_theDailyLimitIsNeverMoreThanTheSetAside() public {
        uint256 id = _open("app", 10_000, type(uint64).max);
        assertEq(decrypt(vault.getSession(id).dailyLimit, address(vault), buyerKey), 10_000);

        // The balance binds before the cap here, and the limit follows what was really set aside.
        uint256 poor = _open("other", type(uint64).max, type(uint64).max);
        assertEq(decrypt(vault.getSession(poor).dailyLimit, address(vault), buyerKey), 90_000_000 - 10_000);
    }

    function test_oneDayNeverChargesPastTheLimit() public {
        uint256 id = _open("app", 10_000, 3_000);
        _settle(id, type(uint64).max);
        assertEq(_spent(id), 3_000, "whatever the settler reports");
        _settle(id, type(uint64).max);
        assertEq(_spent(id), 3_000, "and however often");
        assertEq(_revenue(), 3_000, "the seller is paid no more");
    }

    function test_theLimitRefillsAtMidnightUtcAndNotBefore() public {
        uint256 id = _open("app", 10_000, 3_000);
        _settle(id, 9_000);

        vm.warp(DAY + 1 days - 1);
        _settle(id, 9_000);
        assertEq(_spent(id), 3_000, "the last second of the same day");

        vm.warp(DAY + 1 days);
        _settle(id, 9_000);
        assertEq(_spent(id), 6_000, "the first second of the next");
        assertEq(vault.getSession(id).day, 20_835);
    }

    function test_anUnusedDayIsNotCarriedOver() public {
        uint256 id = _open("app", 10_000, 3_000);
        _settle(id, 1_000);
        vm.warp(DAY + 3 days);
        _settle(id, type(uint64).max);
        assertEq(_spent(id), 4_000, "one day's worth on top of what was spent, not three");
    }

    function test_theSetAsideStillBoundsTheWholeSession() public {
        uint256 id = _open("app", 4_000, 3_000);
        for (uint256 i = 0; i < 3; i++) {
            _settle(id, type(uint64).max);
            vm.warp(block.timestamp + 1 days);
        }
        assertEq(_spent(id), 4_000, "3,000, then the last 1,000, then nothing");
        assertEq(_revenue(), 4_000);
    }

    /// The first settlement of a new day works the ceiling out again. It must do that once, and from what was
    /// spent before it, or a settler could raise the ceiling by settling often.
    function test_settlingManyTimesInOneDayDoesNotRaiseTheCeiling() public {
        uint256 id = _open("app", 10_000, 3_000);
        vm.warp(DAY + 1 days);
        _settle(id, 1_000);
        _settle(id, 2_000);
        _settle(id, 3_000);
        _settle(id, 9_000);
        assertEq(_spent(id), 3_000);
        assertEq(decrypt(vault.getSession(id).dayCeiling, address(vault), buyerKey), 3_000);
    }

    /// What a gate serves is never more than the ceiling it can see. Midnight between serving and settling must
    /// not turn that into an unpaid call.
    function test_whatWasServedBeforeMidnightIsPaidAfterIt() public {
        uint256 id = _open("app", 10_000, 3_000);
        _settle(id, 1_000);
        // Metered up to the ceiling late in the day, and settled early in the next.
        vm.warp(DAY + 1 days + 5 minutes);
        _settle(id, 3_000);
        assertEq(_spent(id), 3_000, "paid in full");
        // It counts on the day it was settled: 2,000 of this day's 3,000 are gone.
        _settle(id, type(uint64).max);
        assertEq(_spent(id), 4_000);
    }

    function test_aRepeatedTotalChargesNothingOnANewDay() public {
        uint256 id = _open("app", 10_000, 3_000);
        _settle(id, 2_000);
        vm.warp(DAY + 1 days);
        _settle(id, 2_000);
        _settle(id, 1_000);
        assertEq(_spent(id), 2_000, "a total already settled, or below it, is nothing new");
    }

    function test_aZeroDailyLimitChargesNothingEver() public {
        uint256 id = _open("app", 10_000, 0);
        _settle(id, 5_000);
        vm.warp(DAY + 1 days);
        _settle(id, 5_000);
        assertEq(_spent(id), 0);
    }

    function test_closingReturnsWhatTheDaysDidNotUse() public {
        uint256 before = _balance();
        uint256 id = _open("app", 10_000, 3_000);
        _settle(id, type(uint64).max);
        vm.warp(vault.sessionEnd(id) + vault.GRACE() + 1);
        vault.closeSession(id);
        assertEq(_balance(), before - 3_000);
    }

    function test_onlyTheBuyerTheSettlerAndTheVaultCanReadTheLimit() public {
        uint256 id = _open("app", 10_000, 3_000);
        _checkReaders(vault.getSession(id).dailyLimit);
        _checkReaders(vault.getSession(id).dayCeiling);
        vm.warp(DAY + 1 days);
        _settle(id, 1_000);
        _checkReaders(vault.getSession(id).dayCeiling);
    }

    function _checkReaders(euint64 value) internal view {
        bytes32 handle = euint64.unwrap(value);
        assertTrue(acl.persistAllowed(handle, address(vault)), "vault");
        assertTrue(acl.persistAllowed(handle, buyer), "buyer");
        assertTrue(acl.persistAllowed(handle, settler), "settler");
        assertFalse(acl.persistAllowed(handle, seller), "the API owner");
        assertFalse(acl.persistAllowed(handle, address(token)), "the token");
        assertFalse(acl.persistAllowed(handle, address(this)), "the deployer");
    }

    /// A shared handle is a shared allow list. Two sessions with the same figures must not meet anywhere.
    function test_twoSessionsWithTheSameLimitShareNoHandle() public {
        uint256 first = _open("app", 10_000, 3_000);
        uint256 second = _open("other", 10_000, 3_000);
        for (uint256 i = 0; i < 2; i++) {
            NullFetchVault.Session memory a = vault.getSession(first);
            NullFetchVault.Session memory b = vault.getSession(second);
            assertTrue(euint64.unwrap(a.dailyLimit) != euint64.unwrap(b.dailyLimit));
            assertTrue(euint64.unwrap(a.dayCeiling) != euint64.unwrap(b.dayCeiling));
            assertTrue(euint64.unwrap(a.dailyLimit) != euint64.unwrap(a.setAside));
            assertTrue(euint64.unwrap(a.dayCeiling) != euint64.unwrap(a.spent));
            assertTrue(euint64.unwrap(a.spent) != euint64.unwrap(vault.confidentialRevenueOf(seller)));
            vm.warp(DAY + 1 days);
            _settle(first, 1_000);
            _settle(second, 1_000);
        }
    }

    function test_aNewSettlerIsGivenTheLimitToo() public {
        uint256 id = _open("app", 10_000, 3_000);
        // On the first day the ceiling is the limit itself, handle and all. After this they are two.
        vm.warp(DAY + 1 days);
        _settle(id, 1_000);
        (address next, uint256 nextKey) = makeAddrAndKey("nextSettler");
        vm.startPrank(seller);
        vault.updateApi(apiId, next, 1_000, true);
        vault.refreshAcl(id);
        vm.stopPrank();
        assertEq(decrypt(vault.getSession(id).dailyLimit, address(vault), nextKey), 3_000);
        assertEq(decrypt(vault.getSession(id).dayCeiling, address(vault), nextKey), 3_000);
    }

    /// Any sequence of days and reported totals, against the rule written out in plain numbers.
    function testFuzz_theLimitHoldsOnEveryDay(
        uint64 cap,
        uint64 daily,
        uint64[6] memory reports,
        uint8[6] memory hoursLater
    ) public {
        // Six settlements are six transactions on chain and one here, so their chains add up.
        disableHCULimits();
        cap = uint64(bound(cap, 1, 90_000_000));
        uint256 id = _open("app", cap, daily);
        uint256 limit = daily < cap ? daily : cap;

        uint256 spent;
        uint256 day = 20_834;
        uint256 ceiling = limit;
        for (uint256 i = 0; i < reports.length; i++) {
            vm.warp(block.timestamp + uint256(hoursLater[i] % 30) * 1 hours);
            uint64 total = uint64(bound(reports[i], 0, uint256(cap) * 2));
            _settle(id, total);

            if (block.timestamp / 1 days != day) {
                day = block.timestamp / 1 days;
                ceiling = spent + limit < cap ? spent + limit : cap;
            }
            uint256 allowed = total < ceiling ? total : ceiling;
            if (allowed > spent) spent = allowed;
            assertEq(plaintextOf(vault.getSession(id).spent), spent);
        }
    }
}

/// @dev Money back from a seller to a buyer.
contract NullFetchVaultRefundTest is DailyBase {
    uint256 internal id;

    event Refunded(uint256 indexed sessionId, address indexed buyer);

    function setUp() public override {
        super.setUp();
        id = _open("app", 10_000, 10_000);
        _settle(id, 8_000);
    }

    function _refund(address who, uint256 session, uint64 amount) internal {
        (externalEuint64 handle, bytes memory proof) = encryptUint64(amount, address(vault), who);
        vm.prank(who);
        vault.refund(session, handle, proof);
    }

    function test_aRefundMovesRevenueToTheBuyersBalance() public {
        uint64 before = _balance();
        (externalEuint64 handle, bytes memory proof) = encryptUint64(3_000, address(vault), seller);
        vm.expectEmit(true, true, true, true, address(vault));
        emit Refunded(id, buyer);
        vm.prank(seller);
        vault.refund(id, handle, proof);
        assertEq(_revenue(), 5_000);
        assertEq(_balance(), before + 3_000);
    }

    /// The figure the next cumulative total is compared with has to stay, or the refund is charged straight back.
    function test_aRefundIsNotChargedBackByTheNextSettlement() public {
        _refund(seller, id, 3_000);
        assertEq(_spent(id), 8_000, "spent stays where it was");
        _settle(id, 8_000);
        assertEq(_spent(id), 8_000);
        assertEq(_revenue(), 5_000);
    }

    function test_aRefundIsHeldToWhatTheSellerHas() public {
        uint64 before = _balance();
        _refund(seller, id, type(uint64).max);
        assertEq(_revenue(), 0, "all of it and no more");
        assertEq(_balance(), before + 8_000, "nothing is made out of nothing");
        _refund(seller, id, 1_000);
        assertEq(_balance(), before + 8_000, "and there is nothing left to give");
    }

    function test_aClosedSessionCanStillBeRefunded() public {
        vm.warp(vault.sessionEnd(id) + vault.GRACE() + 1);
        vault.closeSession(id);
        uint64 before = _balance();
        _refund(seller, id, 3_000);
        assertEq(_balance(), before + 3_000);
    }

    function test_aBuyerWhoWithdrewEverythingCanStillBeRefunded() public {
        vm.prank(buyer);
        vault.withdraw();
        _refund(seller, id, 3_000);
        assertEq(_balance(), 3_000);
        vm.prank(buyer);
        vault.withdraw();
        assertEq(decrypt(token.confidentialBalanceOf(buyer), address(token), buyerKey), 100_000_000 - 10_000 + 3_000);
    }

    function test_onlyTheOwnerOfThatApiCanRefund() public {
        address[3] memory others = [buyer, settler, makeAddr("nobody")];
        for (uint256 i = 0; i < others.length; i++) {
            (externalEuint64 handle, bytes memory proof) = encryptUint64(1_000, address(vault), others[i]);
            vm.prank(others[i]);
            vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NotApiOwner.selector, apiId, others[i]));
            vault.refund(id, handle, proof);
        }
    }

    function test_aRefundNeedsAnInputProof() public {
        bytes32 revenue = euint64.unwrap(vault.confidentialRevenueOf(seller));
        vm.startPrank(seller);
        vm.expectRevert(NullFetchVault.MissingInputProof.selector);
        vault.refund(id, externalEuint64.wrap(revenue), "");
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.UnknownSession.selector, 99));
        vault.refund(99, externalEuint64.wrap(revenue), "");
        vm.stopPrank();
    }

    function test_aSellerWithNoRevenueHasNothingToRefund() public {
        address fresh = makeAddr("fresh");
        vm.prank(fresh);
        apiId = vault.registerApi("Fresh", "https://fresh.invalid", 1_000, settler);
        uint256 theirs = _open("app", 1_000, 1_000);
        (externalEuint64 handle, bytes memory proof) = encryptUint64(1_000, address(vault), fresh);
        vm.prank(fresh);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NothingToRefund.selector, fresh));
        vault.refund(theirs, handle, proof);
    }

    function test_aRefundGivesNobodyNewSight() public {
        _refund(seller, id, 3_000);
        bytes32 revenue = euint64.unwrap(vault.confidentialRevenueOf(seller));
        bytes32 balance = euint64.unwrap(vault.confidentialBalanceOf(buyer));
        assertFalse(acl.persistAllowed(revenue, buyer), "the buyer and the seller's revenue");
        assertFalse(acl.persistAllowed(revenue, settler), "the settler and the seller's revenue");
        assertFalse(acl.persistAllowed(balance, seller), "the seller and the buyer's balance");
        assertFalse(acl.persistAllowed(balance, settler), "the settler and the buyer's balance");
        assertTrue(revenue != balance);
    }

    function test_aRefundLeavesTheSellersOtherMoneyWithdrawable() public {
        _refund(seller, id, 3_000);
        vm.prank(seller);
        vault.withdrawRevenue();
        assertEq(decrypt(token.confidentialBalanceOf(seller), address(token), sellerKey), 5_000);
    }

    function test_refundCost() public {
        (externalEuint64 handle, bytes memory proof) = encryptUint64(3_000, address(vault), seller);
        resetHCU();
        vm.prank(seller);
        vault.refund(id, handle, proof);
        FhevmHCUMeter memory meter = lastHCU();
        emit log_named_uint("refund HCU", meter.transaction);
        emit log_named_uint("refund HCU depth", meter.maxHandle);
        assertLt(meter.transaction, 2_000_000);
        assertLt(meter.maxHandle, 1_500_000);
    }
}

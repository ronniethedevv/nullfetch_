// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Test} from "forge-std/Test.sol";
import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {EncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {TypedValue} from "@fhevm/forge/TypedValue.sol";
import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";

/// @dev The FHEVM helpers live on the test contract, because a contract that inherits `TestFhevm`
///      bootstraps the local stack when it is deployed, and the stack is already up by then. The
///      handler reaches them through this interface instead.
interface IFhevmHelper {
    function encryptFor(uint64 value, address target, address user)
        external
        returns (externalEuint64 handle, bytes memory proof);
    function encryptTwoFor(uint64 first, uint64 second, address target, address user)
        external
        returns (externalEuint64 firstHandle, externalEuint64 secondHandle, bytes memory proof);
    function plainOf(bytes32 handle) external returns (uint64);
}

import {NullFetchVault} from "../src/NullFetchVault.sol";
import {ConfidentialTokenMock} from "./mocks/ConfidentialTokenMock.sol";

/// @dev Drives the vault through random sequences of every documented entry point. Each action
///      bounds its own inputs and swallows the reverts that are the contract working as specified
///      (an expired window, a key already in use, nothing to withdraw), because the invariants are
///      about what holds after any accepted sequence, not about which calls get accepted.
contract VaultHandler is Test {
    NullFetchVault public immutable vault;
    ConfidentialTokenMock public immutable token;
    IFhevmHelper public immutable helper;

    address[3] public buyers;
    address[2] public sellers;
    address[2] public settlers;
    uint256[2] public apis;

    uint256 public deposits;
    uint256 public payouts;
    uint256 public opened;
    uint256 public charged;
    uint256 public closed;
    uint256 public skipped;
    uint256 public openedWithBudget;
    uint256 public settleAttempts;
    uint256 public settleOk;
    uint256 public settledOnANewDay;
    uint256 public refunded;

    /// What each session was charged on each UTC day, added up from the outside.
    mapping(uint256 sessionId => mapping(uint256 day => uint256 amount)) public chargedOn;
    /// The largest of them for each session.
    mapping(uint256 sessionId => uint256 amount) public mostInOneDay;

    constructor(
        NullFetchVault vault_,
        ConfidentialTokenMock token_,
        address[3] memory buyers_,
        address[2] memory sellers_,
        address[2] memory settlers_,
        uint256[2] memory apis_
    ) {
        vault = vault_;
        token = token_;
        buyers = buyers_;
        // Set here and never again: an external setter would be fuzzed too, and random actors would
        // make most actions revert on an unknown API instead of exercising the contract.
        sellers = sellers_;
        settlers = settlers_;
        apis = apis_;
        helper = IFhevmHelper(msg.sender);
    }

    function _plain(euint64 handle) internal returns (uint64) {
        if (!FHE.isInitialized(handle)) return 0;
        return helper.plainOf(euint64.unwrap(handle));
    }

    function _buyer(uint256 seed) internal view returns (address) {
        return buyers[seed % buyers.length];
    }

    function _api(uint256 seed) internal view returns (uint256) {
        return apis[seed % apis.length];
    }

    // ----------------------------------------------------------- actions

    function deposit(uint256 who, uint64 amount) external {
        address buyer = _buyer(who);
        amount = uint64(bound(amount, 1, 5_000_000));
        if (_plain(token.confidentialBalanceOf(buyer)) < amount) return;

        (externalEuint64 encrypted, bytes memory proof) = helper.encryptFor(amount, address(token), buyer);
        vm.prank(buyer);
        token.confidentialTransferAndCall(address(vault), encrypted, proof, "");
        deposits += amount;
    }

    function openSession(uint256 who, uint256 api, uint256 key, uint64 cap, uint64 daily, uint64 duration) external {
        address buyer = _buyer(who);
        cap = uint64(bound(cap, 1, 5_000_000));
        // Just above the floor, not up to 30 days. `passTime` steps 90 minutes at most, so a run of
        // 64 calls moves the clock a few hours; with longer sessions `end + GRACE` was never
        // reached and nothing was ever closed, which left `invariant_closedSessionsHoldNothing`
        // vacuous in 5 runs out of 6 and the refund path in `closeSession` barely fuzzed.
        duration = uint64(bound(duration, vault.MIN_DURATION(), vault.MIN_DURATION() + 1 hours));
        address sessionKey = address(uint160(0xA11CE000 + (key % 8)));

        // Fund the buyer first when their balance will not cover the cap. A session opened against an
        // empty balance has a zero set-aside and can never be charged, and without this most of them
        // were: 4 of every 5, which left the settlement paths barely explored. The fuzzer still
        // produces zero set-asides whenever the wallet itself is empty.
        if (_plain(vault.confidentialBalanceOf(buyer)) < cap && _plain(token.confidentialBalanceOf(buyer)) >= cap) {
            (externalEuint64 top, bytes memory topProof) = helper.encryptFor(cap, address(token), buyer);
            vm.prank(buyer);
            token.confidentialTransferAndCall(address(vault), top, topProof, "");
            deposits += cap;
        }

        // Half the cap and more as often as not, so that both the day and the set-aside get to bind.
        daily = uint64(bound(daily, 0, uint256(cap) * 2));
        (externalEuint64 encryptedCap, externalEuint64 encryptedDaily, bytes memory proof) =
            helper.encryptTwoFor(cap, daily, address(vault), buyer);
        vm.prank(buyer);
        try vault.openSession(
            _api(api), sessionKey, encryptedCap, encryptedDaily, proof, uint64(block.timestamp) + duration
        ) returns (
            uint256 id
        ) {
            opened++;
            if (_plain(vault.getSession(id).setAside) > 0) openedWithBudget++;
        } catch {}
    }

    function settle(uint256 session, uint64 total) external {
        if (vault.sessionCount() == 0) return;
        uint256 sessionId = bound(session, 1, vault.sessionCount());
        uint256 apiId = vault.getSession(sessionId).apiId;
        total = uint64(bound(total, 1, 10_000_000));
        address settler = vault.getApi(apiId).settler;

        (externalEuint64 handle, bytes memory proof) = helper.encryptFor(total, address(vault), settler);
        externalEuint64[] memory handles = new externalEuint64[](1);
        handles[0] = handle;
        uint256[] memory ids = new uint256[](1);
        ids[0] = sessionId;

        uint64 before = _plain(vault.getSession(sessionId).spent);
        uint32 dayBefore = vault.getSession(sessionId).day;
        settleAttempts++;
        vm.prank(settler);
        try vault.settle(apiId, ids, handles, proof) {
            settleOk++;
            uint64 rise = _plain(vault.getSession(sessionId).spent) - before;
            if (rise == 0) return;
            charged++;
            if (vault.getSession(sessionId).day != dayBefore) settledOnANewDay++;
            uint256 today = chargedOn[sessionId][block.timestamp / 1 days] += rise;
            if (today > mostInOneDay[sessionId]) mostInOneDay[sessionId] = today;
        } catch {}
    }

    /// The skip path: a settler naming a session that is not of the API it is settling. The contract
    /// must take it and charge nothing rather than revert, so one bad id cannot cost a batch.
    function settleUnderTheWrongApi(uint256 api, uint256 session, uint64 total) external {
        if (vault.sessionCount() == 0) return;
        uint256 sessionId = bound(session, 1, vault.sessionCount());
        uint256 apiId = _api(api);
        if (vault.getSession(sessionId).apiId == apiId) return;
        total = uint64(bound(total, 1, 10_000_000));
        address settler = vault.getApi(apiId).settler;

        (externalEuint64 handle, bytes memory proof) = helper.encryptFor(total, address(vault), settler);
        externalEuint64[] memory handles = new externalEuint64[](1);
        handles[0] = handle;
        uint256[] memory ids = new uint256[](1);
        ids[0] = sessionId;

        uint64 before = _plain(vault.getSession(sessionId).spent);
        vm.prank(settler);
        vault.settle(apiId, ids, handles, proof);
        require(_plain(vault.getSession(sessionId).spent) == before, "a session of another API was charged");
        skipped++;
    }

    function refund(uint256 session, uint64 amount) external {
        if (vault.sessionCount() == 0) return;
        uint256 sessionId = bound(session, 1, vault.sessionCount());
        address owner = vault.getApi(vault.getSession(sessionId).apiId).owner;
        amount = uint64(bound(amount, 1, 5_000_000));
        uint64 before = _plain(vault.confidentialRevenueOf(owner));

        (externalEuint64 handle, bytes memory proof) = helper.encryptFor(amount, address(vault), owner);
        vm.prank(owner);
        try vault.refund(sessionId, handle, proof) {
            if (_plain(vault.confidentialRevenueOf(owner)) < before) refunded++;
        } catch {}
    }

    function revokeSession(uint256 who, uint256 session) external {
        if (vault.sessionCount() == 0) return;
        uint256 sessionId = bound(session, 1, vault.sessionCount());
        vm.prank(_buyer(who));
        try vault.revokeSession(sessionId) {} catch {}
    }

    function closeSession(uint256 session) external {
        if (vault.sessionCount() == 0) return;
        uint256 sessionId = bound(session, 1, vault.sessionCount());
        try vault.closeSession(sessionId) {
            closed++;
        } catch {}
    }

    /// Waits out the chosen session's own window and closes it. Without this the refund path was
    /// reached about once a run: `passTime` steps 90 minutes, a session lives at least two hours and
    /// the grace is another two, so a sequence had to spend most of its calls on the clock to close
    /// anything. The jump is bounded by that session's window, a few hours, so it does not push the
    /// other sessions out of settling range the way an unbounded warp did.
    function closeAfterTheWindow(uint256 session) external {
        if (vault.sessionCount() == 0) return;
        uint256 sessionId = bound(session, 1, vault.sessionCount());
        if (vault.getSession(sessionId).closed) return;

        uint256 openUntil = uint256(vault.sessionEnd(sessionId)) + vault.GRACE();
        if (block.timestamp <= openUntil) vm.warp(openUntil + 1);

        try vault.closeSession(sessionId) {
            closed++;
        } catch {}
    }

    function withdraw(uint256 who) external {
        address buyer = _buyer(who);
        uint64 before = _plain(token.confidentialBalanceOf(buyer));
        vm.prank(buyer);
        try vault.withdraw() {
            payouts += _plain(token.confidentialBalanceOf(buyer)) - before;
        } catch {}
    }

    function withdrawRevenue(uint256 who) external {
        address seller = sellers[who % sellers.length];
        uint64 before = _plain(token.confidentialBalanceOf(seller));
        vm.prank(seller);
        try vault.withdrawRevenue() {
            payouts += _plain(token.confidentialBalanceOf(seller)) - before;
        } catch {}
    }

    /// Small steps on purpose. A run makes dozens of these, so a large bound would push the clock
    /// years ahead and leave every session long out of its window, which is how the first version of
    /// this handler managed 490 settlements without charging anything.
    function passTime(uint64 seconds_) external {
        vm.warp(block.timestamp + bound(seconds_, 1 minutes, 90 minutes));
    }
}

/// @dev What must hold after any sequence the contract accepts.
///
///      The HCU caps are lifted for the whole run. A Foundry invariant run drives hundreds of calls
///      through one metering context, so the depth and transaction figures it accumulates are not
///      the ones any real transaction would see. The real budgets are held by the cost tests in the
///      per-function suites, which measure one call each behind a transaction boundary.
///
///      Encrypted values are read with `plaintextOf`, which bypasses the ACL. That is test-side
///      accounting, not a claim that anyone may decrypt them; who may decrypt is I4, and the per
///      function suites test it with `acl.persistAllowed` and real decrypts.
contract NullFetchVaultInvariantTest is TestFhevm {
    NullFetchVault internal vault;
    ConfidentialTokenMock internal token;
    VaultHandler internal handler;

    address[3] internal buyers;
    address[2] internal sellers;
    uint256[2] internal apis;

    uint64 internal constant MINTED_EACH = 50_000_000;

    function setUp() public override {
        super.setUp();
        disableHCULimits();

        token = new ConfidentialTokenMock("Confidential USDC (Mock)", "cUSDCMock");
        vault = new NullFetchVault(token);
        // 20:00 UTC, so that most runs live through a midnight.
        vm.warp(1_800_000_000 + 12 hours);

        buyers = [makeAddr("buyerA"), makeAddr("buyerB"), makeAddr("buyerC")];
        sellers = [makeAddr("sellerA"), makeAddr("sellerB")];
        address[2] memory settlers = [makeAddr("settlerA"), makeAddr("settlerB")];

        for (uint256 i = 0; i < buyers.length; i++) {
            token.mint(buyers[i], MINTED_EACH);
        }

        for (uint256 i = 0; i < sellers.length; i++) {
            vm.prank(sellers[i]);
            apis[i] = vault.registerApi("API", "https://api.invalid", uint64(1_000 * (i + 1)), settlers[i]);
        }

        handler = new VaultHandler(vault, token, buyers, sellers, settlers, apis);
        targetContract(address(handler));
    }

    // ------------------------------------------------------- the invariants

    /// I1. The vault holds exactly what it owes: free balances, the unspent part of every open
    ///     session's set-aside, and revenue not yet withdrawn. Equality, not just an inequality,
    ///     because every path into and out of the vault goes through a documented entry point here.
    function invariant_solvency() public {
        uint256 owed;

        for (uint256 i = 0; i < buyers.length; i++) {
            owed += _plain(vault.confidentialBalanceOf(buyers[i]));
        }
        for (uint256 i = 0; i < sellers.length; i++) {
            owed += _plain(vault.confidentialRevenueOf(sellers[i]));
        }
        for (uint256 id = 1; id <= vault.sessionCount(); id++) {
            NullFetchVault.Session memory session = vault.getSession(id);
            if (session.closed) continue;
            owed += _plain(session.setAside) - _plain(session.spent);
        }

        assertEq(_plain(token.confidentialBalanceOf(address(vault))), owed, "holdings equal obligations");
    }

    /// I2. No session is ever charged past what its buyer set aside.
    function invariant_noOverchargeOnAnySession() public {
        for (uint256 id = 1; id <= vault.sessionCount(); id++) {
            NullFetchVault.Session memory session = vault.getSession(id);
            assertLe(_plain(session.spent), _plain(session.setAside), "spent never exceeds the set-aside");
        }
    }

    /// I2, a day at a time. No session is ever charged more on one UTC day than its buyer allowed.
    function invariant_noDayIsChargedPastItsLimit() public {
        for (uint256 id = 1; id <= vault.sessionCount(); id++) {
            NullFetchVault.Session memory session = vault.getSession(id);
            assertLe(handler.mostInOneDay(id), _plain(session.dailyLimit), "one day never exceeds the limit");
            assertLe(_plain(session.spent), _plain(session.dayCeiling), "spent never exceeds the day's ceiling");
            assertLe(_plain(session.dayCeiling), _plain(session.setAside), "which never exceeds the set-aside");
        }
    }

    /// Nothing is created or destroyed: what the vault holds plus what everyone holds in their own
    /// wallets is still the whole supply that was minted.
    function invariant_noValueIsCreatedOrDestroyed() public {
        uint256 total = _plain(token.confidentialBalanceOf(address(vault)));
        for (uint256 i = 0; i < buyers.length; i++) {
            total += _plain(token.confidentialBalanceOf(buyers[i]));
        }
        for (uint256 i = 0; i < sellers.length; i++) {
            total += _plain(token.confidentialBalanceOf(sellers[i]));
        }
        assertEq(total, uint256(MINTED_EACH) * buyers.length, "the supply is conserved");
    }

    /// The live session bookkeeping has to match the sessions themselves, or a buyer could be locked
    /// out of a key or out of their session cap by a count that drifted.
    function invariant_liveSessionBookkeepingMatches() public {
        for (uint256 b = 0; b < buyers.length; b++) {
            for (uint256 a = 0; a < apis.length; a++) {
                uint16 counted;
                for (uint256 id = 1; id <= vault.sessionCount(); id++) {
                    NullFetchVault.Session memory session = vault.getSession(id);
                    if (session.buyer != buyers[b] || session.apiId != apis[a] || session.closed) continue;
                    counted++;
                    assertEq(
                        vault.liveSessionOfKey(buyers[b], apis[a], session.sessionKey),
                        id,
                        "an open session owns its key"
                    );
                }
                assertEq(vault.liveSessionCount(buyers[b], apis[a]), counted, "the live count matches");
                assertLe(counted, vault.MAX_LIVE_SESSIONS(), "and never passes the cap");
            }
        }
    }

    /// A closed session keeps no claim on the vault and holds no key.
    function invariant_closedSessionsHoldNothing() public {
        for (uint256 id = 1; id <= vault.sessionCount(); id++) {
            NullFetchVault.Session memory session = vault.getSession(id);
            if (!session.closed) continue;
            assertTrue(
                vault.liveSessionOfKey(session.buyer, session.apiId, session.sessionKey) != id,
                "a closed session has given its key back"
            );
        }
    }

    /// An invariant that holds because nothing happened proves nothing, and the first version of this
    /// handler ran 490 settlements without charging anything. This drives the handler's own actions in
    /// a fixed order and checks each one does what it claims, so the fuzz runs above are known to be
    /// exploring real state. It is not an invariant: a single 64-call sequence may legitimately open
    /// nothing, so the check belongs here rather than in `afterInvariant`.
    function test_theHandlerReachesEveryOutcomeItClaims() public {
        handler.deposit(0, 4_000_000);
        assertGt(handler.deposits(), 0, "deposited");

        handler.openSession(0, 0, 0, 2_000_000, 400_000, 7 days);
        assertEq(handler.opened(), 1, "opened");
        assertEq(handler.openedWithBudget(), 1, "with something set aside");

        handler.settle(1, 500_000);
        assertEq(handler.settleOk(), 1, "settled");
        assertEq(handler.charged(), 1, "and charged");
        assertEq(handler.mostInOneDay(1), 400_000, "up to the daily limit");

        handler.refund(1, 50_000);
        assertEq(handler.refunded(), 1, "and some of it given back");

        handler.settleUnderTheWrongApi(1, 1, 500_000);
        assertEq(handler.skipped(), 1, "a session of another API was taken and charged nothing");

        handler.revokeSession(0, 1);
        assertTrue(vault.getSession(1).revokedAt != 0, "revoked");

        // 90 minutes is passTime's own ceiling, so two of them clear the two hour grace.
        handler.passTime(90 minutes);
        handler.passTime(90 minutes);
        handler.passTime(90 minutes);
        handler.closeSession(1);
        assertTrue(vault.getSession(1).closed, "closed");
        assertEq(handler.closed(), 1, "and the handler counted it");

        handler.openSession(0, 0, 1, 1_000_000, 1_000_000, 7 days);
        handler.closeAfterTheWindow(2);
        assertTrue(vault.getSession(2).closed, "closed out of its own window");
        assertEq(handler.closed(), 2, "both closes counted");

        handler.withdraw(0);
        handler.withdrawRevenue(0);
        assertGt(handler.payouts(), 0, "and paid out");
    }

    function _plain(euint64 handle) internal returns (uint256) {
        if (!FHE.isInitialized(handle)) return 0;
        return plaintextOf(handle);
    }

    // ------------------------------------------- helpers the handler calls back for

    function encryptFor(uint64 value, address target, address user)
        external
        returns (externalEuint64 handle, bytes memory proof)
    {
        return encryptUint64(value, target, user);
    }

    function encryptTwoFor(uint64 first, uint64 second, address target, address user)
        external
        returns (externalEuint64 firstHandle, externalEuint64 secondHandle, bytes memory proof)
    {
        TypedValue[] memory values = new TypedValue[](2);
        values[0] = tvUint64(first);
        values[1] = tvUint64(second);
        EncryptedInput memory input = encryptValues(values, target, user);
        return (externalEuint64.wrap(input._h[0]), externalEuint64.wrap(input._h[1]), input._ip);
    }

    function plainOf(bytes32 handle) external returns (uint64) {
        return plaintextOf(euint64.wrap(handle));
    }
}

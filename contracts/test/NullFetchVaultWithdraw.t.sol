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

/// @dev Withdrawals (I7). Nothing this contract exposes may stand between a holder and their
///      own balance, in any state the rest of the contract can be put into.
contract NullFetchVaultWithdrawTest is TestFhevm {
    NullFetchVault internal vault;
    ConfidentialTokenMock internal token;
    IACL internal acl;

    address internal buyer;
    uint256 internal buyerKey;
    address internal seller;
    uint256 internal sellerKey;
    address internal settler;
    address internal appKey;

    uint256 internal apiId;
    uint64 internal expiresAt;

    event Withdrawn(address indexed account);

    function setUp() public override {
        super.setUp();
        token = new ConfidentialTokenMock("Confidential USDC (Mock)", "cUSDCMock");
        vault = new NullFetchVault(token);
        acl = IACL(getFhevmCoprocessorConfigOf(address(vault)).acl);

        (buyer, buyerKey) = makeAddrAndKey("buyer");
        (seller, sellerKey) = makeAddrAndKey("seller");
        settler = makeAddr("settler");
        appKey = makeAddr("appKey");

        token.mint(buyer, 100_000_000);
        vm.warp(1_800_000_000);

        vm.prank(seller);
        apiId = vault.registerApi("Demo RPC", "https://demo.invalid/rpc", 1_000, settler);
        expiresAt = uint64(block.timestamp) + 7 days;
    }

    // ------------------------------------------------------------- helpers

    function _deposit(uint64 amount) internal {
        (externalEuint64 encrypted, bytes memory proof) = encryptUint64(amount, address(token), buyer);
        resetHCU();
        vm.prank(buyer);
        token.confidentialTransferAndCall(address(vault), encrypted, proof, "");
    }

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

    function _wallet(address who) internal returns (uint64) {
        return plaintextOf(token.confidentialBalanceOf(who));
    }

    function _vaultBalance() internal returns (uint64) {
        return decrypt(vault.confidentialBalanceOf(buyer), address(vault), buyerKey);
    }

    // ------------------------------------------------------- the happy path

    function test_withdrawSendsTheWholeFreeBalance() public {
        _deposit(40_000_000);
        assertEq(_wallet(buyer), 60_000_000, "spent on the deposit");

        // resetHCU calls into the metering stack, which emits, so it goes before expectEmit.
        resetHCU();
        vm.expectEmit(true, true, true, true, address(vault));
        emit Withdrawn(buyer);
        vm.prank(buyer);
        vault.withdraw();

        assertEq(_wallet(buyer), 100_000_000, "every unit back in the wallet");
        assertEq(_vaultBalance(), 0, "and the row is empty");
    }

    function test_withdrawRevenueSendsTheWholeRevenue() public {
        _deposit(40_000_000);
        uint256 sessionId = _open(appKey, 10_000);
        _settle(sessionId, 6_000);

        resetHCU();
        vm.prank(seller);
        vault.withdrawRevenue();

        assertEq(_wallet(seller), 6_000, "paid out");
        assertEq(decrypt(vault.confidentialRevenueOf(seller), address(vault), sellerKey), 0, "row empty");
    }

    function test_depositingAgainAfterAWithdrawalWorks() public {
        _deposit(40_000_000);
        vm.prank(buyer);
        vault.withdraw();

        _deposit(25_000_000);
        assertEq(_vaultBalance(), 25_000_000, "credited on top of an emptied row");
        assertEq(_wallet(buyer), 75_000_000);
    }

    function test_withdrawTwiceSendsNothingTheSecondTime() public {
        _deposit(40_000_000);
        vm.prank(buyer);
        vault.withdraw();
        vm.prank(buyer);
        vault.withdraw();

        assertEq(_wallet(buyer), 100_000_000, "no double payout");
        assertEq(_vaultBalance(), 0);
    }

    function test_withdrawRejectsAnAccountThatNeverHeldAnything() public {
        address nobody = makeAddr("nobody");
        vm.prank(nobody);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NothingToWithdraw.selector, nobody));
        vault.withdraw();

        vm.prank(nobody);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NothingToWithdraw.selector, nobody));
        vault.withdrawRevenue();
    }

    // ------------------------------------------------- I7: always callable

    function test_withdrawWorksWhileTheApiIsInactive() public {
        _deposit(40_000_000);
        _open(appKey, 10_000);

        vm.prank(seller);
        vault.updateApi(apiId, settler, 1_000, false);

        vm.prank(buyer);
        vault.withdraw();
        assertEq(_wallet(buyer), 99_990_000, "the free balance left, the set-aside stayed");
    }

    function test_withdrawWorksWithAnOpenSessionPartWaySettled() public {
        _deposit(40_000_000);
        uint256 sessionId = _open(appKey, 10_000);
        _settle(sessionId, 4_000);

        vm.prank(buyer);
        vault.withdraw();
        assertEq(_wallet(buyer), 99_990_000, "free balance out while the session runs");

        // And the rest once the session is closed and the set-aside comes back.
        vm.warp(uint256(expiresAt) + vault.GRACE() + 1);
        vault.closeSession(sessionId);
        vm.prank(buyer);
        vault.withdraw();

        assertEq(_wallet(buyer), 99_996_000, "all but what the seller metered");
    }

    function test_withdrawWorksAtEveryStageOfASession() public {
        _deposit(40_000_000);
        uint256 sessionId = _open(appKey, 10_000);

        vm.prank(buyer);
        vault.withdraw();
        uint64 afterOpen = _wallet(buyer);

        _settle(sessionId, 3_000);
        vm.prank(buyer);
        vault.withdraw();
        assertEq(_wallet(buyer), afterOpen, "nothing free to take mid-settle, and no revert");

        vm.prank(buyer);
        vault.revokeSession(sessionId);
        vm.prank(buyer);
        vault.withdraw();
        assertEq(_wallet(buyer), afterOpen, "still callable after a revoke");

        vm.warp(uint256(vault.sessionEnd(sessionId)) + vault.GRACE() + 1);
        vault.closeSession(sessionId);
        vm.prank(buyer);
        vault.withdraw();
        assertEq(_wallet(buyer), 100_000_000 - 3_000, "and the refund is withdrawable");
    }

    function test_aSellerCanWithdrawRevenueFromAnApiTheyDeactivated() public {
        _deposit(40_000_000);
        uint256 sessionId = _open(appKey, 10_000);
        _settle(sessionId, 6_000);

        vm.prank(seller);
        vault.updateApi(apiId, settler, 1_000, false);

        vm.prank(seller);
        vault.withdrawRevenue();
        assertEq(_wallet(seller), 6_000);
    }

    function test_aSettlerCannotWithdrawTheOwnersRevenue() public {
        _deposit(40_000_000);
        uint256 sessionId = _open(appKey, 10_000);
        _settle(sessionId, 6_000);

        vm.prank(settler);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NothingToWithdraw.selector, settler));
        vault.withdrawRevenue();

        assertEq(decrypt(vault.confidentialRevenueOf(seller), address(vault), sellerKey), 6_000, "untouched");
    }

    function test_aBuyerCannotWithdrawAnotherBuyersBalance() public {
        _deposit(40_000_000);

        address otherBuyer = makeAddr("otherBuyer");
        vm.prank(otherBuyer);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NothingToWithdraw.selector, otherBuyer));
        vault.withdraw();

        assertEq(_vaultBalance(), 40_000_000, "untouched");
    }

    // --------------------------------------------------------------- I4

    function test_aWithdrawalLeavesNobodyNewOnTheRow() public {
        _deposit(40_000_000);
        vm.prank(buyer);
        vault.withdraw();

        bytes32 handle = euint64.unwrap(vault.confidentialBalanceOf(buyer));
        assertEq(decrypt(euint64.wrap(handle), address(vault), buyerKey), 0, "buyer still reads it");

        assertTrue(acl.persistAllowed(handle, address(vault)), "vault");
        assertFalse(acl.persistAllowed(handle, address(token)), "the token, which held it transiently");
        assertFalse(acl.persistAllowed(handle, seller), "the API owner");
        assertFalse(acl.persistAllowed(handle, address(this)), "the deployer");
    }

    // ------------------------------------------------------------ solvency

    function test_theVaultIsEmptyOnceEveryoneHasWithdrawn() public {
        _deposit(40_000_000);
        uint256 sessionId = _open(appKey, 10_000);
        _settle(sessionId, 6_000);

        vm.warp(uint256(expiresAt) + vault.GRACE() + 1);
        vault.closeSession(sessionId);

        vm.prank(buyer);
        vault.withdraw();
        vm.prank(seller);
        vault.withdrawRevenue();

        assertEq(_wallet(address(vault)), 0, "the vault holds nothing it does not owe");
        assertEq(_wallet(buyer) + _wallet(seller), 100_000_000, "every unit is with its owner");
    }
}

/// @dev Measured with the deposit in setUp, behind a real transaction boundary, so the withdrawal is
///      metered on its own chain.
contract NullFetchVaultWithdrawCostTest is TestFhevm {
    NullFetchVault internal vault;
    ConfidentialTokenMock internal token;
    address internal buyer;

    function setUp() public override {
        super.setUp();
        token = new ConfidentialTokenMock("Confidential USDC (Mock)", "cUSDCMock");
        vault = new NullFetchVault(token);
        buyer = makeAddr("buyer");
        token.mint(buyer, 100_000_000);

        (externalEuint64 encrypted, bytes memory proof) = encryptUint64(40_000_000, address(token), buyer);
        vm.prank(buyer);
        token.confidentialTransferAndCall(address(vault), encrypted, proof, "");
    }

    function test_withdrawFitsTheHcuBudget() public {
        resetHCU();
        vm.prank(buyer);
        vault.withdraw();
        FhevmHCUMeter memory meter = lastHCU();

        emit log_named_uint("withdraw HCU", meter.transaction);
        emit log_named_uint("withdraw HCU depth", meter.maxHandle);
        assertLt(meter.transaction, 20_000_000, "per-transaction budget");
        assertLt(meter.maxHandle, 5_000_000, "depth budget");
    }
}

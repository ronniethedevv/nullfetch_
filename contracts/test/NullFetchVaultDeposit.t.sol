// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

import {NullFetchVault} from "../src/NullFetchVault.sol";
import {ConfidentialTokenMock} from "./mocks/ConfidentialTokenMock.sol";

/// @dev A contract that holds a handle it is allowed on, so a test can hand the vault a handle whose
///      value belongs to someone else. Stands in for any contract or account an attacker controls.
contract HandleHolder is ZamaBscConfig {
    function callHook(NullFetchVault vault, address from, euint64 handle) external returns (ebool) {
        return vault.onConfidentialTransferReceived(address(this), from, handle, "");
    }
}

/// @dev P1.2: both deposit paths, and the guards that stop the hook minting balance from nothing.
contract NullFetchVaultDepositTest is TestFhevm {
    NullFetchVault internal vault;
    ConfidentialTokenMock internal token;

    address internal buyer;
    uint256 internal buyerKey;
    address internal victim;
    uint256 internal victimKey;
    address internal attacker;
    uint256 internal attackerKey;

    IACL internal acl;

    event Deposited(address indexed buyer);

    function setUp() public override {
        super.setUp();
        token = new ConfidentialTokenMock("Confidential USDC (Mock)", "cUSDCMock");
        vault = new NullFetchVault(token);
        acl = IACL(getFhevmCoprocessorConfigOf(address(vault)).acl);
        (buyer, buyerKey) = makeAddrAndKey("buyer");
        (victim, victimKey) = makeAddrAndKey("victim");
        (attacker, attackerKey) = makeAddrAndKey("attacker");
        token.mint(buyer, 100_000_000); // 100 cUSDC at 6 decimals
        token.mint(victim, 250_000_000);
        token.mint(attacker, 50_000_000);
    }

    // ------------------------------------------------- receiver hook path

    function test_hookCreditsTheAmountTransferred() public {
        (externalEuint64 amount, bytes memory proof) = encryptUint64(25_000_000, address(token), buyer);

        vm.expectEmit(true, true, true, true, address(vault));
        emit Deposited(buyer);
        vm.prank(buyer);
        token.confidentialTransferAndCall(address(vault), amount, proof, "");

        assertEq(decrypt(vault.confidentialBalanceOf(buyer), address(vault), buyerKey), 25_000_000);
        // The vault's own token balance is allowed to nobody, so this is a solvency read, not a
        // permission check: plaintextOf bypasses the ACL by design and is only ever used that way.
        assertEq(plaintextOf(token.confidentialBalanceOf(address(vault))), 25_000_000);
    }

    function test_hookDepositsAddUp() public {
        _depositViaHook(buyer, 10_000_000);
        _depositViaHook(buyer, 15_000_000);
        assertEq(decrypt(vault.confidentialBalanceOf(buyer), address(vault), buyerKey), 25_000_000);
    }

    /// An ERC-7984 transfer the sender cannot pay moves an encrypted zero instead of reverting, so
    /// the vault must credit what moved, not what was asked for.
    function test_hookCreditsZeroWhenTheBuyerCannotPay() public {
        _depositViaHook(buyer, 500_000_000); // more than the 100 minted
        assertEq(decrypt(vault.confidentialBalanceOf(buyer), address(vault), buyerKey), 0);
        assertEq(decrypt(token.confidentialBalanceOf(buyer), address(token), buyerKey), 100_000_000);
    }

    function test_hookCreditsFromNotOperator() public {
        vm.prank(victim);
        token.setOperator(buyer, uint48(block.timestamp + 1 days));

        (externalEuint64 amount, bytes memory proof) = encryptUint64(40_000_000, address(token), buyer);
        vm.prank(buyer);
        token.confidentialTransferFromAndCall(victim, address(vault), amount, proof, "");

        // The victim's tokens moved, so the victim's balance is what grows.
        assertEq(decrypt(vault.confidentialBalanceOf(victim), address(vault), victimKey), 40_000_000);
        _assertNeverCredited(buyer);
    }

    // ---------------------------------------------------- the C1 guards

    /// Anyone can call the hook. Without the token check, a caller hands over a handle this vault is
    /// allowed on and mints balance from nothing, because the vault's own ACL rights are what make the
    /// add succeed. Then they withdraw real tokens.
    function test_hookRejectsADirectCallFromAnEoa() public {
        _depositViaHook(victim, 50_000_000);
        euint64 victimsBalance = vault.confidentialBalanceOf(victim);

        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NotToken.selector, attacker));
        vault.onConfidentialTransferReceived(attacker, attacker, victimsBalance, "");

        assertEq(decrypt(vault.confidentialBalanceOf(victim), address(vault), victimKey), 50_000_000);
    }

    function test_hookRejectsADirectCallFromAContract() public {
        HandleHolder holder = new HandleHolder();
        _depositViaHook(victim, 50_000_000);
        euint64 victimsBalance = vault.confidentialBalanceOf(victim);

        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NotToken.selector, address(holder)));
        holder.callHook(vault, attacker, victimsBalance);
    }

    /// The attacker cannot give themselves a balance by replaying their own deposit's handle either.
    function test_hookCannotBeReplayedWithAnOwnHandle() public {
        _depositViaHook(attacker, 1_000_000);
        euint64 ownBalance = vault.confidentialBalanceOf(attacker);

        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NotToken.selector, attacker));
        vault.onConfidentialTransferReceived(attacker, attacker, ownBalance, "");

        assertEq(decrypt(vault.confidentialBalanceOf(attacker), address(vault), attackerKey), 1_000_000);
    }

    // ------------------------------------------------- operator fallback

    function test_depositPullsWithOperatorApproval() public {
        vm.prank(buyer);
        token.setOperator(address(vault), uint48(block.timestamp + 1 days));

        (externalEuint64 amount, bytes memory proof) = encryptUint64(30_000_000, address(vault), buyer);
        vm.prank(buyer);
        vault.deposit(amount, proof);

        assertEq(decrypt(vault.confidentialBalanceOf(buyer), address(vault), buyerKey), 30_000_000);
        assertEq(decrypt(token.confidentialBalanceOf(buyer), address(token), buyerKey), 70_000_000);
    }

    function test_depositNeedsOperatorApproval() public {
        (externalEuint64 amount, bytes memory proof) = encryptUint64(30_000_000, address(vault), buyer);
        vm.prank(buyer);
        vm.expectRevert();
        vault.deposit(amount, proof);
    }

    function test_depositCreditsZeroWhenTheBuyerCannotPay() public {
        vm.prank(buyer);
        token.setOperator(address(vault), uint48(block.timestamp + 1 days));

        (externalEuint64 amount, bytes memory proof) = encryptUint64(500_000_000, address(vault), buyer);
        vm.prank(buyer);
        vault.deposit(amount, proof);

        assertEq(decrypt(vault.confidentialBalanceOf(buyer), address(vault), buyerKey), 0);
        assertEq(decrypt(token.confidentialBalanceOf(buyer), address(token), buyerKey), 100_000_000);
    }

    function test_depositOnlyCreditsTheCaller() public {
        vm.prank(victim);
        token.setOperator(address(vault), uint48(block.timestamp + 1 days));

        (externalEuint64 amount, bytes memory proof) = encryptUint64(10_000_000, address(vault), victim);
        vm.prank(victim);
        vault.deposit(amount, proof);

        assertEq(decrypt(vault.confidentialBalanceOf(victim), address(vault), victimKey), 10_000_000);
        _assertNeverCredited(buyer);
    }

    // --------------------------------------------- who can decrypt (I4)

    /// A handle is a deterministic function of its operation and operands, and its allow list
    /// belongs to the handle rather than to the contract that wrote it. On a first deposit the token
    /// derives its own balance of the vault from exactly the operands an `add(asEuint64(0), amount)`
    /// would use here, so the naive form hands the buyer's balance the handle the token granted
    /// itself on. The two accounting chains must stay apart from the first deposit onward.
    function test_aBuyerBalanceIsNotTheVaultsOwnTokenBalance() public {
        _depositViaHook(buyer, 25_000_000);

        bytes32 buyerBalance = euint64.unwrap(vault.confidentialBalanceOf(buyer));
        bytes32 vaultHoldings = euint64.unwrap(token.confidentialBalanceOf(address(vault)));

        assertTrue(buyerBalance != bytes32(0), "the buyer was credited");
        assertTrue(vaultHoldings != bytes32(0), "the vault holds the tokens");
        assertTrue(buyerBalance != vaultHoldings, "distinct handles");

        // And they stay apart once the chain is running.
        _depositViaHook(buyer, 10_000_000);
        assertTrue(
            euint64.unwrap(vault.confidentialBalanceOf(buyer))
                != euint64.unwrap(token.confidentialBalanceOf(address(vault))),
            "distinct handles after a second deposit"
        );
    }

    function test_onlyTheBuyerAndTheVaultCanReadABalance() public {
        _depositViaHook(buyer, 25_000_000);
        bytes32 handle = euint64.unwrap(vault.confidentialBalanceOf(buyer));

        // A real decrypt proves the positive case: it enforces the ACL and fails when the contract
        // forgot an FHE.allow. The negative cases go through the ACL directly, because decrypt is an
        // internal cheatcode call and vm.expectRevert cannot catch one.
        assertEq(decrypt(euint64.wrap(handle), address(vault), buyerKey), 25_000_000);

        assertTrue(acl.persistAllowed(handle, buyer), "buyer");
        assertTrue(acl.persistAllowed(handle, address(vault)), "vault");

        assertFalse(acl.persistAllowed(handle, victim), "another buyer");
        assertFalse(acl.persistAllowed(handle, attacker), "an unrelated account");
        assertFalse(acl.persistAllowed(handle, address(this)), "the deployer");
        assertFalse(acl.persistAllowed(handle, address(token)), "the token");
    }

    /// @dev A deposit with no input proof is refused, the way `openSession` and `settle` refuse one.
    ///      `FHE.fromExternal` does not verify an empty proof: it returns the globally shared trivial
    ///      zero for `bytes32(0)`, and otherwise hands back any handle the caller is merely allowed
    ///      on. Both are a way into this vault's books that the proof is supposed to close.
    function test_depositRejectsAnEmptyInputProof() public {
        vm.prank(buyer);
        token.setOperator(address(vault), uint48(block.timestamp + 1 days));

        vm.prank(buyer);
        vm.expectRevert(NullFetchVault.MissingInputProof.selector);
        vault.deposit(externalEuint64.wrap(bytes32(0)), "");

        vm.prank(victim);
        token.setOperator(address(vault), uint48(block.timestamp + 1 days));
        (externalEuint64 funded, bytes memory fundedProof) = encryptUint64(40_000_000, address(vault), victim);
        vm.prank(victim);
        vault.deposit(funded, fundedProof);
        bytes32 victimBalance = euint64.unwrap(vault.confidentialBalanceOf(victim));
        vm.prank(buyer);
        vm.expectRevert(NullFetchVault.MissingInputProof.selector);
        vault.deposit(externalEuint64.wrap(victimBalance), "");
    }

    /// @dev The reason the guard above matters. Without it, two accounts that were never credited
    ///      could each deposit the trivial zero, and because every step of that path computes on
    ///      operand-independent values, both balance rows came out as one handle with both accounts
    ///      on its access list: each could decrypt the other's row. The value is zero, so no money
    ///      and no real figure was exposed, but the row is supposed to belong to one account.
    function test_twoEmptyProofDepositsDoNotCollapseOntoOneBalanceHandle() public {
        vm.prank(buyer);
        token.setOperator(address(vault), uint48(block.timestamp + 1 days));
        vm.prank(victim);
        token.setOperator(address(vault), uint48(block.timestamp + 1 days));

        vm.prank(buyer);
        vm.expectRevert(NullFetchVault.MissingInputProof.selector);
        vault.deposit(externalEuint64.wrap(bytes32(0)), "");
        vm.prank(victim);
        vm.expectRevert(NullFetchVault.MissingInputProof.selector);
        vault.deposit(externalEuint64.wrap(bytes32(0)), "");

        // Neither call wrote a row, so there is no shared handle and no cross grant to find.
        _assertNeverCredited(buyer);
        _assertNeverCredited(victim);
    }

    // ------------------------------------------------------------ helper

    /// @dev An account that was never credited has an unwritten handle, which reads as zero and
    ///      cannot be decrypted at all. Asserting that is stronger than decrypting a zero.
    function _assertNeverCredited(address who) private view {
        assertEq(euint64.unwrap(vault.confidentialBalanceOf(who)), bytes32(0));
    }

    function _depositViaHook(address who, uint64 value) private {
        (externalEuint64 amount, bytes memory proof) = encryptUint64(value, address(token), who);
        vm.prank(who);
        token.confidentialTransferAndCall(address(vault), amount, proof, "");
    }
}

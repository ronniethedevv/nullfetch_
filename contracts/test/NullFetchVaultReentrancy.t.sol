// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

import {NullFetchVault} from "../src/NullFetchVault.sol";

/// @dev An ERC-7984 that re-enters the vault from inside `confidentialTransfer`, before moving
///      anything. `ERC7984._update` and `ERC7984ERC20Wrapper._update` in the installed package make
///      no external call, so cUSDC as deployed cannot do this; the vault treats the token as
///      untrusted anyway, because the token address is the one dependency it cannot verify.
contract ReenteringToken is ERC7984, ZamaBscConfig {
    NullFetchVault public vault;
    address public attacker;
    uint256 public sessionToClose;
    /// 0 = behave, 1 = credit the attacker through the deposit hook, 2 = close a session
    uint8 public mode;

    bool private _in;

    constructor() ERC7984("Reentrant cUSDC", "rcUSDC", "https://example.invalid") {}

    function arm(NullFetchVault vault_, uint8 mode_, address attacker_, uint256 sessionToClose_) external {
        vault = vault_;
        mode = mode_;
        attacker = attacker_;
        sessionToClose = sessionToClose_;
    }

    function mint(address to, uint64 amount) external {
        euint64 e = FHE.asEuint64(amount);
        FHE.allowThis(e);
        _mint(to, e);
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function confidentialTransfer(address to, euint64 amount) public override returns (euint64) {
        if (!_in && mode != 0 && address(vault) != address(0)) {
            _in = true;
            if (mode == 1) {
                // Paying out a row grants this token a transient ACL right on that exact handle, so
                // `FHE.isSenderAllowed(amount)` inside the hook passes and the vault would credit
                // whoever the token names, out of nothing.
                vault.onConfidentialTransferReceived(attacker, attacker, amount, "");
            } else if (mode == 2) {
                // `closeSession` is permissionless. A refund it credits here lands on a row the
                // frame below is about to overwrite.
                vault.closeSession(sessionToClose);
            }
            _in = false;
        }
        return super.confidentialTransfer(to, amount);
    }
}

/// @notice P1.9: the token is the only address this contract calls out to, and both re-entries it
///         can reach were real. Each test here fires the attack, checks the guard stops it, then
///         disarms the token and checks the honest path still settles correctly.
contract NullFetchVaultReentrancyTest is TestFhevm {
    ReenteringToken internal token;
    NullFetchVault internal vault;

    address internal victim;
    uint256 internal victimKey;
    address internal attacker;
    uint256 internal attackerKey;
    address internal seller;
    address internal settler;

    uint256 internal apiId;

    function setUp() public override {
        super.setUp();
        disableHCUDepthLimit();
        token = new ReenteringToken();
        vault = new NullFetchVault(token);

        (victim, victimKey) = makeAddrAndKey("victim");
        (attacker, attackerKey) = makeAddrAndKey("attacker");
        seller = makeAddr("seller");
        settler = makeAddr("settler");

        token.mint(victim, 100_000_000);
        token.mint(attacker, 10_000_000);
        vm.warp(1_800_000_000);

        vm.prank(seller);
        apiId = vault.registerApi("A", "https://a.invalid", 1_000, settler);
    }

    function _deposit(address who, uint64 amount) internal {
        (externalEuint64 e, bytes memory p) = encryptUint64(amount, address(token), who);
        vm.prank(who);
        token.confidentialTransferAndCall(address(vault), e, p, "");
    }

    function _open(address who, uint64 cap) internal returns (uint256) {
        (externalEuint64 e, bytes memory p) = encryptUint64(cap, address(vault), who);
        vm.prank(who);
        return vault.openSession(apiId, makeAddr("appKey"), e, p, uint64(block.timestamp) + 7 days);
    }

    function _held() internal returns (uint64) {
        return plaintextOf(token.confidentialBalanceOf(address(vault)));
    }

    // ------------------------------------------------------- the deposit hook

    function test_theDepositHookCannotBeReEnteredFromAPayout() public {
        _deposit(victim, 40_000_000);
        _deposit(attacker, 10_000_000);

        token.arm(vault, 1, attacker, 0);

        vm.prank(victim);
        vm.expectRevert(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector);
        vault.withdraw();

        // Nothing moved, and nothing was conjured for the attacker.
        assertEq(_held(), 50_000_000, "the vault still holds both deposits");
        assertEq(decrypt(vault.confidentialBalanceOf(attacker), address(vault), attackerKey), 10_000_000, "attacker");
        assertEq(decrypt(vault.confidentialBalanceOf(victim), address(vault), victimKey), 40_000_000, "victim");
    }

    function test_theHonestPayoutStillWorksOnceTheTokenBehaves() public {
        _deposit(victim, 40_000_000);
        _deposit(attacker, 10_000_000);

        token.arm(vault, 0, attacker, 0);

        vm.prank(victim);
        vault.withdraw();

        assertEq(_held(), 10_000_000, "only the attacker's own deposit is left");
        assertEq(decrypt(vault.confidentialBalanceOf(victim), address(vault), victimKey), 0, "victim paid in full");
    }

    // --------------------------------------------------------- closeSession

    function test_closeSessionCannotBeReEnteredFromAPayout() public {
        _deposit(victim, 40_000_000);
        uint256 id = _open(victim, 10_000_000);
        vm.warp(uint256(vault.sessionEnd(id)) + vault.GRACE() + 1);

        token.arm(vault, 2, attacker, id);

        vm.prank(victim);
        vm.expectRevert(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector);
        vault.withdraw();

        assertFalse(vault.getSession(id).closed, "the session was not closed inside the withdrawal");
        assertEq(_held(), 40_000_000, "nothing left the vault");
    }

    /// The sequence the attack was trying to corrupt, run honestly: the refund has to survive and
    /// the buyer has to get every unit back.
    function test_aRefundSurvivesAPayoutInTheSameTransactionOrder() public {
        _deposit(victim, 40_000_000);
        uint256 id = _open(victim, 10_000_000);
        vm.warp(uint256(vault.sessionEnd(id)) + vault.GRACE() + 1);

        token.arm(vault, 0, attacker, id);

        vm.prank(victim);
        vault.withdraw(); // pays out the 30,000,000 that was never set aside

        vault.closeSession(id); // refunds the 10,000,000 that was
        assertEq(decrypt(vault.confidentialBalanceOf(victim), address(vault), victimKey), 10_000_000, "refund");

        vm.prank(victim);
        vault.withdraw();

        assertEq(_held(), 0, "the vault is empty");
        assertEq(decrypt(vault.confidentialBalanceOf(victim), address(vault), victimKey), 0, "paid in full");
    }
}

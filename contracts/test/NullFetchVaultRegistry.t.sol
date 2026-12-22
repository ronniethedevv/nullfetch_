// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

import {NullFetchVault} from "../src/NullFetchVault.sol";

/// @dev The API registry, and the access control the registry is responsible for (I8).
///      `refreshAcl`'s ownership binding needs a session to exist, so its positive cases live in the session tests;
///      what can be checked without one is here.
contract NullFetchVaultRegistryTest is TestFhevm {
    NullFetchVault internal vault;

    address internal tokenAddress = address(0xC0FFEE);
    address internal seller = address(0xA11CE);
    address internal otherSeller = address(0xB0B);
    address internal settler = address(0x5E771E);
    address internal newSettler = address(0x5E772E);

    event ApiRegistered(
        uint256 indexed apiId,
        address indexed owner,
        address indexed settler,
        uint64 pricePerCall,
        string name,
        string endpoint
    );
    event ApiUpdated(uint256 indexed apiId, address indexed settler, uint64 pricePerCall, bool active);

    function setUp() public override {
        super.setUp();
        vault = new NullFetchVault(IERC7984(tokenAddress));
    }

    // ---------------------------------------------------------------- setup

    function test_constructorStoresTheToken() public view {
        assertEq(address(vault.token()), tokenAddress);
    }

    function test_constructorRejectsTheZeroToken() public {
        vm.expectRevert(NullFetchVault.ZeroAddress.selector);
        new NullFetchVault(IERC7984(address(0)));
    }

    function test_startsEmpty() public view {
        assertEq(vault.apiCount(), 0);
        assertEq(vault.sessionCount(), 0);
    }

    function test_constantsMatchTheSpec() public view {
        // docs/threat-model.md. GRACE was raised from 10 minutes after an early review, and
        // MIN_DURATION must be at least GRACE so a session is never born unsettleable.
        assertEq(vault.GRACE(), 2 hours);
        assertEq(vault.MIN_DURATION(), 2 hours);
        assertEq(vault.MAX_DURATION(), 30 days);
        assertTrue(vault.MIN_DURATION() >= vault.GRACE());
        assertEq(vault.MAX_LIVE_SESSIONS(), 32);
    }

    // --------------------------------------------------------- registerApi

    function test_registerApiStoresEveryField() public {
        vm.prank(seller);
        uint256 apiId = vault.registerApi("BSC RPC", "https://rpc.example", 1000, settler);

        assertEq(apiId, 1);
        assertEq(vault.apiCount(), 1);

        NullFetchVault.Api memory api = vault.getApi(apiId);
        assertEq(api.owner, seller);
        assertEq(api.settler, settler);
        assertEq(api.pricePerCall, 1000);
        assertTrue(api.active);
        assertEq(api.name, "BSC RPC");
        assertEq(api.endpoint, "https://rpc.example");
    }

    function test_registerApiEmits() public {
        vm.expectEmit(true, true, true, true, address(vault));
        emit ApiRegistered(1, seller, settler, 1000, "BSC RPC", "https://rpc.example");
        vm.prank(seller);
        vault.registerApi("BSC RPC", "https://rpc.example", 1000, settler);
    }

    function test_registerApiIsPermissionlessAndIdsIncrement() public {
        vm.prank(seller);
        assertEq(vault.registerApi("one", "https://a.example", 1, settler), 1);
        vm.prank(otherSeller);
        assertEq(vault.registerApi("two", "https://b.example", 2, settler), 2);

        // Permissionless registration is why nothing here is verified, and why the dashboards mark
        // every listing unverified: a lookalike can carry the real provider's name and endpoint.
        assertEq(vault.getApi(1).owner, seller);
        assertEq(vault.getApi(2).owner, otherSeller);
        assertEq(vault.getApi(1).name, "one");
        assertEq(vault.getApi(2).name, "two");
    }

    function test_registerApiRejectsTheZeroSettler() public {
        vm.prank(seller);
        vm.expectRevert(NullFetchVault.ZeroAddress.selector);
        vault.registerApi("x", "https://x.example", 1, address(0));
    }

    function test_registerApiRejectsAZeroPrice() public {
        // A zero price would make the gate's `remaining < pricePerCall` check always pass, so the
        // session would serve calls forever at no charge.
        vm.prank(seller);
        vm.expectRevert(NullFetchVault.ZeroPrice.selector);
        vault.registerApi("x", "https://x.example", 0, settler);
    }

    function test_registerApiRejectsAnEmptyName() public {
        vm.prank(seller);
        vm.expectRevert(NullFetchVault.EmptyName.selector);
        vault.registerApi("", "https://x.example", 1, settler);
    }

    function test_registerApiBoundsTheText() public {
        string memory tooLong = _repeat("a", vault.MAX_TEXT_BYTES() + 1);
        string memory atLimit = _repeat("a", vault.MAX_TEXT_BYTES());

        vm.prank(seller);
        vm.expectRevert(NullFetchVault.TextTooLong.selector);
        vault.registerApi(tooLong, "https://x.example", 1, settler);

        vm.prank(seller);
        vm.expectRevert(NullFetchVault.TextTooLong.selector);
        vault.registerApi("x", tooLong, 1, settler);

        vm.prank(seller);
        vault.registerApi(atLimit, atLimit, 1, settler);
        assertEq(vault.apiCount(), 1);
    }

    // ----------------------------------------------------------- updateApi

    function test_updateApiByTheOwnerChangesSettlerPriceAndActive() public {
        uint256 apiId = _register(seller);

        vm.expectEmit(true, true, true, true, address(vault));
        emit ApiUpdated(apiId, newSettler, 2000, false);
        vm.prank(seller);
        vault.updateApi(apiId, newSettler, 2000, false);

        NullFetchVault.Api memory api = vault.getApi(apiId);
        assertEq(api.settler, newSettler);
        assertEq(api.pricePerCall, 2000);
        assertFalse(api.active);
        assertEq(api.owner, seller, "owner must never change");
    }

    /// I8: only the API's owner may change it.
    function test_updateApiRejectsAnyoneElse() public {
        uint256 apiId = _register(seller);

        vm.prank(otherSeller);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NotApiOwner.selector, apiId, otherSeller));
        vault.updateApi(apiId, newSettler, 2000, false);

        // Owning a different API is not a credential for this one.
        vm.prank(otherSeller);
        vault.registerApi("theirs", "https://theirs.example", 5, settler);
        vm.prank(otherSeller);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NotApiOwner.selector, apiId, otherSeller));
        vault.updateApi(apiId, newSettler, 2000, false);

        assertEq(vault.getApi(apiId).settler, settler, "nothing changed");
    }

    function test_updateApiRejectsZeroSettlerAndZeroPrice() public {
        uint256 apiId = _register(seller);

        vm.prank(seller);
        vm.expectRevert(NullFetchVault.ZeroAddress.selector);
        vault.updateApi(apiId, address(0), 1, true);

        vm.prank(seller);
        vm.expectRevert(NullFetchVault.ZeroPrice.selector);
        vault.updateApi(apiId, settler, 0, true);
    }

    function test_updateApiRejectsAnUnknownApi() public {
        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.UnknownApi.selector, uint256(1)));
        vault.updateApi(1, settler, 1, true);

        _register(seller);
        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.UnknownApi.selector, uint256(2)));
        vault.updateApi(2, settler, 1, true);
    }

    // ---------------------------------------------------------- refreshAcl

    function test_refreshAclRejectsAnUnknownSession() public {
        _register(seller);
        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.UnknownSession.selector, uint256(1)));
        vault.refreshAcl(1);
    }

    // --------------------------------------------------------------- views

    function test_getApiRejectsAnUnknownApi() public {
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.UnknownApi.selector, uint256(0)));
        vault.getApi(0);
        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.UnknownApi.selector, uint256(1)));
        vault.getApi(1);
    }

    function test_sessionViewsStartEmpty() public {
        uint256 apiId = _register(seller);
        assertEq(vault.liveSessionOfKey(seller, apiId, address(0xDEAD)), 0);
        assertEq(vault.liveSessionCount(seller, apiId), 0);
    }

    // ------------------------------------------------------------- helpers

    function _register(address owner) private returns (uint256 apiId) {
        vm.prank(owner);
        apiId = vault.registerApi("BSC RPC", "https://rpc.example", 1000, settler);
    }

    function _repeat(string memory unit, uint256 times) private pure returns (string memory out) {
        bytes memory u = bytes(unit);
        bytes memory buffer = new bytes(u.length * times);
        for (uint256 i = 0; i < times; i++) {
            for (uint256 j = 0; j < u.length; j++) {
                buffer[i * u.length + j] = u[j];
            }
        }
        out = string(buffer);
    }
}

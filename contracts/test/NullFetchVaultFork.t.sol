// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {StdFhevmChains, FHEVM_TESTNET_GROUP} from "@fhevm/forge/StdFhevmChains.sol";
import {FhevmProtocolConfig} from "@fhevm/forge/IFhevm.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

import {NullFetchVault} from "../src/NullFetchVault.sol";

/// @dev The ERC-20 metadata of the token cUSDCMock wraps. Declared here because the vault never
///      touches the underlying: it holds the confidential token only.
interface IERC20Metadata {
    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
}

/// @dev The wrapper surface cUSDCMock adds on top of ERC-7984.
interface IERC7984Wrapper {
    function rate() external view returns (uint256);
    function underlying() external view returns (address);
}

/// @notice A smoke test against the real BNB Smart Chain testnet, not the in-memory stack.
/// @dev    What this can and cannot check. A fork of chain 97 carries the real protocol contracts,
///         which are not the cleartext ones, so `encryptUint64`, `decrypt` and `plaintextOf` have
///         nothing to work with here and no encrypted path is exercised. What a fork does prove is
///         everything the unit suite has to take on trust: that the addresses `ZamaBscConfig`
///         compiles into the vault are the ones the protocol registry publishes and are live code on
///         chain, that the vault deploys and runs there, and that cUSDCMock is still the token the first survey
///         measured. Every expected value below was read from the registry at
///         https://raw.githubusercontent.com/zama-ai/protocol-registry/main/testnet.json and from the
///         chain itself during that survey; this test is what keeps that record honest.
///
///         Skips unless `BNB_SMART_CHAIN_TESTNET_RPC_URL` is set. The default RPC URL the forge
///         helper library carries for this chain now answers "Unauthorized: You must authenticate
///         your request with an API key", so there is no default worth falling back to.
contract NullFetchVaultForkTest is TestFhevm {
    // The Zama stack on chain 97, as the registry publishes it and as `ZamaConfig` hardcodes it.
    address internal constant ACL = 0x9Adac873Ae2f737AF011f0778305Cff0B220ac36;
    address internal constant FHEVM_EXECUTOR = 0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08;
    address internal constant KMS_VERIFIER = 0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB;
    uint256 internal constant ZAMA_TESTNET_PROTOCOL_ID = 10001;

    // The confidential stablecoin the vault is built for, and the ERC-20 it wraps.
    address internal constant CUSDC = 0xbD875FBC6048461f703691793049Da082CeF9e78;
    address internal constant USDC = 0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC;
    uint256 internal constant CUSDC_DEPLOYMENT_BLOCK = 143_691_546;

    bool internal forked;

    function setUp() public override {
        super.setUp();

        string memory rpcUrl = vm.envOr("BNB_SMART_CHAIN_TESTNET_RPC_URL", string(""));
        if (bytes(rpcUrl).length == 0) return;

        StdFhevmChains.FhevmChain memory chain = getFhevmChain(FHEVM_TESTNET_GROUP, "bnb_smart_chain_testnet");
        chain.rpcUrl = rpcUrl;
        fhevm.createSelectFork(chain);
        forked = true;
    }

    /// @dev Skipping is the honest outcome with no RPC URL: a pass would say the chain was checked.
    modifier onChain() {
        if (!forked) vm.skip(true, "set BNB_SMART_CHAIN_TESTNET_RPC_URL to run the fork smoke test");
        _;
    }

    // ------------------------------------------------------------- the fork

    function test_theForkIsBnbSmartChainTestnet() public onChain {
        assertTrue(fhevm.isForked(), "not on a fork");
        assertEq(block.chainid, 97, "wrong chain");
        assertGt(block.number, CUSDC_DEPLOYMENT_BLOCK, "forked before cUSDCMock existed");
    }

    // -------------------------------------------------------- the Zama stack

    function test_theVaultCompilesInTheAddressesTheRegistryPublishes() public onChain {
        NullFetchVault vault = new NullFetchVault(IERC7984(CUSDC));

        FhevmProtocolConfig memory config = getFhevmCoprocessorConfigOf(address(vault));
        assertEq(config.acl, ACL, "ACL");
        assertEq(config.executor, FHEVM_EXECUTOR, "FHEVM executor");
        assertEq(config.kmsVerifier, KMS_VERIFIER, "KMS verifier");
        assertEq(vault.confidentialProtocolId(), ZAMA_TESTNET_PROTOCOL_ID, "protocol id");
    }

    function test_theZamaStackIsLiveCodeOnChain() public onChain {
        assertGt(ACL.code.length, 0, "ACL has no code");
        assertGt(FHEVM_EXECUTOR.code.length, 0, "FHEVM executor has no code");
        assertGt(KMS_VERIFIER.code.length, 0, "KMS verifier has no code");
    }

    // -------------------------------------------------------------- the token

    function test_cUsdcIsStillTheTokenPhase0Measured() public onChain {
        assertGt(CUSDC.code.length, 0, "cUSDCMock has no code");
        assertEq(IERC7984(CUSDC).name(), "Confidential USDC (Mock)", "name");
        assertEq(IERC7984(CUSDC).symbol(), "cUSDCMock", "symbol");
        assertEq(IERC7984(CUSDC).decimals(), 6, "decimals");
        assertEq(IERC7984Wrapper(CUSDC).rate(), 1, "rate");
        assertEq(IERC7984Wrapper(CUSDC).underlying(), USDC, "underlying");
    }

    /// @dev The rate is 1 only because both sides carry six decimals. A wrapper whose underlying
    ///     moved to eighteen would still report a rate of 1 and silently change what a unit means.
    function test_theUnderlyingIsStillTheUsdcMockPhase0Measured() public onChain {
        assertGt(USDC.code.length, 0, "USDCMock has no code");
        assertEq(IERC20Metadata(USDC).name(), "USD Coin (Mock)", "name");
        assertEq(IERC20Metadata(USDC).symbol(), "USDCMock", "symbol");
        assertEq(IERC20Metadata(USDC).decimals(), 6, "decimals");
    }

    // --------------------------------------------------------------- the vault

    /// The reentrancy guard keeps its flag in transient storage, so the vault only works on a chain
    /// with EIP-1153. `withdraw` runs the guard before it reverts on an empty row, so the revert
    /// reason being this contract's own error, rather than an invalid opcode, is the proof.
    function test_transientStorageWorksOnChain() public onChain {
        NullFetchVault vault = new NullFetchVault(IERC7984(CUSDC));

        vm.expectRevert(abi.encodeWithSelector(NullFetchVault.NothingToWithdraw.selector, address(this)));
        vault.withdraw();
    }

    /// @dev Registration touches no encrypted value, so it is the one write that means the same
    ///      thing on a real fork as it does on the cleartext stack.
    function test_theVaultDeploysAndRegistersAnApiOnChain() public onChain {
        NullFetchVault vault = new NullFetchVault(IERC7984(CUSDC));
        assertEq(address(vault.token()), CUSDC, "token");

        address seller = makeAddr("seller");
        address settler = makeAddr("settler");

        vm.prank(seller);
        uint256 apiId = vault.registerApi("Demo RPC", "https://demo.invalid/rpc", 1_000, settler);

        NullFetchVault.Api memory api = vault.getApi(apiId);
        assertEq(apiId, 1, "apiId");
        assertEq(api.owner, seller, "owner");
        assertEq(api.settler, settler, "settler");
        assertEq(api.pricePerCall, 1_000, "pricePerCall");
        assertTrue(api.active, "active");
    }
}

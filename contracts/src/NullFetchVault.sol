// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

/// @title  NullFetchVault
/// @notice Confidential prepaid access for APIs and agents. Buyers hold one encrypted balance in a
///         confidential stablecoin, approve each app with its own capped set-aside, and sellers settle
///         metered usage on chain in encrypted batches that the contract clamps to the set-aside.
/// @dev    One contract. No proxy, no upgrades, and no owner powers over funds or decryption rights.
contract NullFetchVault is ZamaBscConfig {
    // ---------------------------------------------------------------------
    // Types
    // ---------------------------------------------------------------------

    /// @notice A seller's API. Registration is permissionless, so nothing here is verified on chain.
    /// @param owner        Receives revenue. Set to the registering account and never changed.
    /// @param settler      The gate's hot key: settles, and decrypts its own sessions' set-asides and spending.
    /// @param pricePerCall Public, in the token's base units. The only public money value in this contract.
    /// @param active       False stops new sessions. It never blocks settlement, close or withdrawal.
    /// @param name         Free text, shown by clients as unverified.
    /// @param endpoint     Free text, shown by clients as unverified. Clients must check the scheme
    ///                     before rendering it as a link, and must never render it as HTML.
    struct Api {
        address owner;
        address settler;
        uint64 pricePerCall;
        bool active;
        string name;
        string endpoint;
    }

    /// @notice One app's approval against one API.
    /// @param setAside min(cap, the buyer's balance at open). Moved out of the balance at open.
    /// @param spent    Cumulative, and only ever rises. Always <= setAside (I2).
    struct Session {
        address buyer;
        uint256 apiId;
        address sessionKey;
        uint64 pricePerCall;
        uint64 expiresAt;
        uint64 revokedAt;
        bool closed;
        euint64 setAside;
        euint64 spent;
    }

    // ---------------------------------------------------------------------
    // Constants and immutables
    // ---------------------------------------------------------------------

    /// @notice How long after a session ends the seller may still settle it.
    /// @dev    Two hours, not minutes: the settler depends on the Zama relayer, which rate-limits, so a
    ///         short window would let a buyer revoke in bulk and escape paying for calls already served.
    uint64 public constant GRACE = 2 hours;

    /// @notice Shortest session a buyer may open. At least GRACE, so a session is never born unsettleable.
    uint64 public constant MIN_DURATION = 2 hours;

    /// @notice Longest session a buyer may open.
    uint64 public constant MAX_DURATION = 30 days;

    /// @notice Open sessions one buyer may hold against one API.
    /// @dev    Bounds how much settlement a single buyer can force into one GRACE window.
    uint16 public constant MAX_LIVE_SESSIONS = 32;

    /// @notice Longest `name` and `endpoint` a registration may carry, to bound calldata and storage.
    uint256 public constant MAX_TEXT_BYTES = 256;

    /// @notice The confidential token this vault holds, an ERC-7984 (cUSDC on BSC testnet).
    IERC7984 public immutable token;

    // ---------------------------------------------------------------------
    // Storage
    // ---------------------------------------------------------------------

    /// @notice Number of registered APIs. IDs run from 1, so 0 means "none".
    uint256 public apiCount;

    /// @notice Number of opened sessions. IDs run from 1, so 0 means "none".
    uint256 public sessionCount;

    mapping(uint256 apiId => Api) private _apis;
    mapping(uint256 sessionId => Session) private _sessions;

    /// @dev Buyer's free balance, and API owner's revenue across all their APIs.
    mapping(address account => euint64) private _balanceOf;
    mapping(address account => euint64) private _revenueOf;

    /// @dev keccak256(buyer, apiId, sessionKey) => sessionId. Scoped per buyer and API on purpose: a
    ///      global registry would let anyone lock an app's address for MAX_DURATION by opening a
    ///      zero-cap session on it, which costs only gas and which this contract cannot refuse,
    ///      because the cap is encrypted and refusing it would mean branching on an encrypted value.
    mapping(bytes32 keyScope => uint256 sessionId) private _liveSessionOfKey;

    /// @dev keccak256(buyer, apiId) => number of open sessions.
    mapping(bytes32 buyerApi => uint16 openSessions) private _liveSessionCount;

    // ---------------------------------------------------------------------
    // Events. None of these ever carries an amount.
    // ---------------------------------------------------------------------

    event ApiRegistered(
        uint256 indexed apiId,
        address indexed owner,
        address indexed settler,
        uint64 pricePerCall,
        string name,
        string endpoint
    );
    event ApiUpdated(uint256 indexed apiId, address indexed settler, uint64 pricePerCall, bool active);

    // ---------------------------------------------------------------------
    // Errors
    // ---------------------------------------------------------------------

    error ZeroAddress();
    error ZeroPrice();
    error TextTooLong();
    error EmptyName();
    error UnknownApi(uint256 apiId);
    error UnknownSession(uint256 sessionId);
    error NotApiOwner(uint256 apiId, address caller);
    error SessionClosed(uint256 sessionId);

    // ---------------------------------------------------------------------
    // Constructor
    // ---------------------------------------------------------------------

    /// @param token_ The ERC-7984 confidential token this vault holds.
    constructor(IERC7984 token_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    // ---------------------------------------------------------------------
    // API registry
    // ---------------------------------------------------------------------

    /// @notice Register an API. Permissionless: anyone may register any name and endpoint, so clients
    ///         must present both as unverified and must not treat a listing as an endorsement.
    /// @param name_        Display name. Not verified.
    /// @param endpoint_    Base URL of the seller's gate. Not verified.
    /// @param pricePerCall Price of one call in the token's base units. Public by design.
    /// @param settler      Account allowed to settle this API's sessions and decrypt their numbers.
    /// @return apiId The new API's identifier, starting at 1.
    function registerApi(string calldata name_, string calldata endpoint_, uint64 pricePerCall, address settler)
        external
        returns (uint256 apiId)
    {
        if (settler == address(0)) revert ZeroAddress();
        if (pricePerCall == 0) revert ZeroPrice();
        if (bytes(name_).length == 0) revert EmptyName();
        if (bytes(name_).length > MAX_TEXT_BYTES || bytes(endpoint_).length > MAX_TEXT_BYTES) revert TextTooLong();

        apiId = ++apiCount;
        _apis[apiId] = Api({
            owner: msg.sender,
            settler: settler,
            pricePerCall: pricePerCall,
            active: true,
            name: name_,
            endpoint: endpoint_
        });

        emit ApiRegistered(apiId, msg.sender, settler, pricePerCall, name_, endpoint_);
    }

    /// @notice Change an API's settler, price or active flag.
    /// @dev    A new price applies to new sessions only; open sessions keep the price they snapshotted.
    ///         Rotating the settler does not move decryption rights on handles already granted, because
    ///         ACL grants cannot be taken back. Call {refreshAcl} per session to grant the new settler.
    ///         `active == false` stops new sessions and must never block settlement, close or withdrawal.
    function updateApi(uint256 apiId, address settler, uint64 pricePerCall, bool active) external {
        Api storage api = _requireApi(apiId);
        if (api.owner != msg.sender) revert NotApiOwner(apiId, msg.sender);
        if (settler == address(0)) revert ZeroAddress();
        if (pricePerCall == 0) revert ZeroPrice();

        api.settler = settler;
        api.pricePerCall = pricePerCall;
        api.active = active;

        emit ApiUpdated(apiId, settler, pricePerCall, active);
    }

    /// @notice Re-grant one session's set-aside and spending to its API's current settler.
    /// @dev    Bound to the owner of *that session's own* API. Registration is permissionless, so
    ///         "the caller owns some API" is not a check: without this binding anyone could re-grant
    ///         another seller's session to their own settler and decrypt a different buyer's set-aside,
    ///         and ACL grants cannot be taken back. Grants go only to that API's settler, never to the
    ///         caller, so this function can never widen decryption rights beyond the table in
    ///         docs/02_architecture.md.
    function refreshAcl(uint256 sessionId) external {
        Session storage session = _requireSession(sessionId);
        if (session.closed) revert SessionClosed(sessionId);

        Api storage api = _apis[session.apiId];
        if (api.owner != msg.sender) revert NotApiOwner(session.apiId, msg.sender);

        // Store what allow() returns: it gives back a fresh trivially-encrypted zero when its input
        // handle was never written.
        session.setAside = FHE.allow(session.setAside, api.settler);
        session.spent = FHE.allow(session.spent, api.settler);
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    /// @notice Public metadata for one API. Reverts for an unknown ID.
    function getApi(uint256 apiId) external view returns (Api memory) {
        if (apiId == 0 || apiId > apiCount) revert UnknownApi(apiId);
        return _apis[apiId];
    }

    /// @notice The session a buyer currently has open on one key for one API, or 0 for none.
    function liveSessionOfKey(address buyer, uint256 apiId, address sessionKey) external view returns (uint256) {
        return _liveSessionOfKey[_keyScope(buyer, apiId, sessionKey)];
    }

    /// @notice How many sessions a buyer currently has open against one API.
    function liveSessionCount(address buyer, uint256 apiId) external view returns (uint16) {
        return _liveSessionCount[_buyerApi(buyer, apiId)];
    }

    // ---------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------

    function _requireApi(uint256 apiId) private view returns (Api storage api) {
        if (apiId == 0 || apiId > apiCount) revert UnknownApi(apiId);
        api = _apis[apiId];
    }

    function _requireSession(uint256 sessionId) private view returns (Session storage session) {
        if (sessionId == 0 || sessionId > sessionCount) revert UnknownSession(sessionId);
        session = _sessions[sessionId];
    }

    function _keyScope(address buyer, uint256 apiId, address sessionKey) private pure returns (bytes32) {
        return keccak256(abi.encode(buyer, apiId, sessionKey));
    }

    function _buyerApi(address buyer, uint256 apiId) private pure returns (bytes32) {
        return keccak256(abi.encode(buyer, apiId));
    }
}

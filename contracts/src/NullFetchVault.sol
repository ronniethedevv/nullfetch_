// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984Receiver} from "@openzeppelin/confidential-contracts/interfaces/IERC7984Receiver.sol";
import {FHESafeMath} from "@openzeppelin/confidential-contracts/utils/FHESafeMath.sol";

/// @title  NullFetchVault
/// @notice Confidential prepaid access for APIs and agents. Buyers hold one encrypted balance in a
///         confidential stablecoin, approve each app with its own capped set-aside, and sellers settle
///         metered usage on chain in encrypted batches that the contract clamps to the set-aside.
/// @dev    One contract. No proxy, no upgrades, and no owner powers over funds or decryption rights.
contract NullFetchVault is ZamaBscConfig, IERC7984Receiver {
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
    event Deposited(address indexed buyer);
    event SessionOpened(
        uint256 indexed sessionId,
        address indexed buyer,
        uint256 indexed apiId,
        address sessionKey,
        uint64 pricePerCall,
        uint64 expiresAt
    );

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
    error NotToken(address caller);
    error NotAllowedOnAmount();
    error ApiInactive(uint256 apiId);
    error BadExpiry(uint64 expiresAt);
    error TooManySessions(address buyer, uint256 apiId);
    error KeyInUse(address sessionKey, uint256 sessionId);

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
    // Deposit
    // ---------------------------------------------------------------------

    /// @notice Receives a confidential transfer made with `confidentialTransferAndCall` and credits it.
    /// @dev    The preferred deposit path: one transaction, no operator approval.
    ///
    ///         Three guards, each closing a real hole:
    ///
    ///         - `msg.sender == address(token)`. Anyone can call this function directly. Without the
    ///           check a caller passes any handle this vault is allowed on, including another buyer's
    ///           balance, and the add below succeeds, because what makes an FHE operation succeed is
    ///           *this contract's* ACL rights, not the caller's. They would then withdraw real tokens.
    ///         - `FHE.isSenderAllowed(amount)`. The same attack, stopped a second way.
    ///         - Credit `from`, never `operator` and never anything decoded from `data`.
    ///           `confidentialTransferFromAndCall` lets an operator push a third party's tokens in, and
    ///           `from` is whose balance actually moved.
    ///
    ///         The returned `ebool` must be initialized and true on every success path. An
    ///         uninitialized return passes `ERC7984Utils.checkOnTransferReceived` and is then read as
    ///         false, which refunds the sender *after* this function has credited the balance.
    ///         It needs two grants: `allowThis`, because `checkOnTransferReceived` requires the
    ///         receiver to be allowed on it, and a transient grant to the token, because the token
    ///         then runs `FHE.select` on it in its own context.
    ///
    ///         No grant is needed on `amount`: the token's `_update` already called
    ///         `FHE.allow(transferred, to)` for this vault.
    function onConfidentialTransferReceived(address, address from, euint64 amount, bytes calldata)
        external
        returns (ebool)
    {
        if (msg.sender != address(token)) revert NotToken(msg.sender);
        if (!FHE.isSenderAllowed(amount)) revert NotAllowedOnAmount();

        _credit(from, amount);

        ebool ok = FHE.asEbool(true);
        ok = FHE.allowThis(ok);
        ok = FHE.allowTransient(ok, msg.sender);
        return ok;
    }

    /// @notice Deposits by pulling tokens the buyer has approved this vault to move.
    /// @dev    The fallback path, for wallets and tokens that do not use the callback. The buyer calls
    ///         `token.setOperator(vault, until)` first. Credits what the transfer actually moved, never
    ///         the requested amount: an ERC-7984 transfer the sender cannot pay moves an encrypted zero
    ///         instead of reverting, so crediting the request would be crediting money that never arrived.
    ///         The token needs a transient grant on the amount, because it runs the arithmetic itself.
    function deposit(externalEuint64 encryptedAmount, bytes calldata inputProof) external {
        euint64 amount = FHE.fromExternal(encryptedAmount, inputProof);
        FHE.allowTransient(amount, address(token));
        euint64 transferred = token.confidentialTransferFrom(msg.sender, address(this), amount);
        _credit(msg.sender, transferred);
    }

    // ---------------------------------------------------------------------
    // Sessions
    // ---------------------------------------------------------------------

    /// @notice Approves one app, agent or teammate against one API with its own capped budget.
    /// @param  apiId        The API to approve against. Must be active.
    /// @param  sessionKey   The address that will sign this session's requests. One non-closed
    ///                      session per (buyer, API, key) (I11).
    /// @param  encryptedCap The budget ceiling, encrypted for this contract and this caller.
    /// @param  inputProof   The input proof for `encryptedCap`.
    /// @param  expiresAt    Unix seconds. Between MIN_DURATION and MAX_DURATION from now.
    /// @return sessionId    The new session's id. Ids start at 1, so 0 can mean "none".
    ///
    /// @dev    `setAside` is `min(cap, balance)` rather than `cap`, because a cap above the balance
    ///         cannot be honoured and refusing it would mean branching on an encrypted value. The
    ///         buyer's balance falls by exactly the set-aside, so the money is committed at open and
    ///         the sum over open sessions is bounded by what was deposited (I1, I3).
    ///
    ///         Every guard below reads public state only. The cap is encrypted, so the contract
    ///         cannot and does not refuse a cap for its value: a zero cap opens a session that can
    ///         never be charged, which is the buyer's own business.
    function openSession(
        uint256 apiId,
        address sessionKey,
        externalEuint64 encryptedCap,
        bytes calldata inputProof,
        uint64 expiresAt
    ) external returns (uint256 sessionId) {
        Api storage api = _requireApi(apiId);
        if (!api.active) revert ApiInactive(apiId);
        if (sessionKey == address(0)) revert ZeroAddress();

        // MIN_DURATION is >= GRACE, so a session is never born with a settlement window too short to
        // use, and never born already expired.
        if (expiresAt < block.timestamp + MIN_DURATION || expiresAt > block.timestamp + MAX_DURATION) {
            revert BadExpiry(expiresAt);
        }

        bytes32 keyScope = _keyScope(msg.sender, apiId, sessionKey);
        if (_liveSessionOfKey[keyScope] != 0) revert KeyInUse(sessionKey, _liveSessionOfKey[keyScope]);

        bytes32 buyerApi = _buyerApi(msg.sender, apiId);
        if (_liveSessionCount[buyerApi] >= MAX_LIVE_SESSIONS) revert TooManySessions(msg.sender, apiId);

        (euint64 setAside, euint64 spent) = _reserve(msg.sender, api.settler, encryptedCap, inputProof);

        sessionId = ++sessionCount;
        // Written field by field rather than as a struct literal, which does not fit on the stack.
        // The id comes from a counter that only rises, so `revokedAt` and `closed` start clear.
        Session storage session = _sessions[sessionId];
        session.buyer = msg.sender;
        session.apiId = apiId;
        session.sessionKey = sessionKey;
        // Snapshot, so a later price change cannot alter a session already open.
        session.pricePerCall = api.pricePerCall;
        session.expiresAt = expiresAt;
        session.setAside = setAside;
        session.spent = spent;

        _liveSessionOfKey[keyScope] = sessionId;
        _liveSessionCount[buyerApi] += 1;

        emit SessionOpened(sessionId, msg.sender, apiId, sessionKey, api.pricePerCall, expiresAt);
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

    /// @notice A session's public metadata and its two handles, for user decryption.
    function getSession(uint256 sessionId) external view returns (Session memory) {
        if (sessionId == 0 || sessionId > sessionCount) revert UnknownSession(sessionId);
        return _sessions[sessionId];
    }

    /// @notice When a session ends: its expiry, or the moment it was revoked, whichever is earlier.
    /// @dev    Settlement is allowed until this plus GRACE, and close only strictly after that.
    function sessionEnd(uint256 sessionId) external view returns (uint64) {
        Session storage session = _sessions[sessionId];
        if (sessionId == 0 || sessionId > sessionCount) revert UnknownSession(sessionId);
        return _end(session);
    }

    /// @notice Handle for an account's free balance, for user decryption.
    /// @dev    Only the account itself and this contract are allowed on it. Returning the handle to
    ///         anyone reveals nothing: a handle carries no information about its value.
    function confidentialBalanceOf(address account) external view returns (euint64) {
        return _balanceOf[account];
    }

    /// @notice Handle for an API owner's revenue across all their APIs, for user decryption.
    function confidentialRevenueOf(address account) external view returns (euint64) {
        return _revenueOf[account];
    }

    // ---------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------

    /// @dev Adds `amount` to `account`'s free balance and re-grants exactly the rights the
    ///      "who can decrypt" table allows: this contract, and the account itself.
    ///
    ///      Never store a handle this contract did not produce, and never derive one the way another
    ///      contract derives the same value. `amount` arrives from the token, which granted itself
    ///      persistent access to it in `_update`. Storing it as the balance would leave the token
    ///      allowed on a buyer's balance, which the table does not permit, and would let anyone else
    ///      on that handle's allow list call the token's own `requestDiscloseEncryptedAmount` and
    ///      make the balance publicly decryptable.
    ///
    ///      Deriving it is not enough on its own. A handle is a deterministic function of its
    ///      operation and its operands, and the allow list belongs to the handle rather than to the
    ///      contract that wrote it, so two contracts that compute the same thing from the same
    ///      operands share one handle and one allow list. On a first deposit the token computes
    ///      add(itsOwnBalanceOfThisVault, transferred), and both operands are identical to those of
    ///      add(asEuint64(0), amount) here, so that form reproduces the exact handle the token
    ///      granted itself on. The scalar add below yields a handle no other contract derives from
    ///      the same inputs, and because every later balance is derived from the previous one the two
    ///      chains never meet again.
    function _credit(address account, euint64 amount) private {
        euint64 current = _balanceOf[account];
        // Whether a handle was ever written is public metadata, not an encrypted value, so reading it
        // here is not a branch on a secret. An unwritten handle cannot be passed to an FHE operation.
        euint64 updated = FHE.isInitialized(current) ? FHE.add(current, amount) : FHE.add(amount, uint64(0));

        updated = FHE.allowThis(updated);
        updated = FHE.allow(updated, account);
        _balanceOf[account] = updated;

        emit Deposited(account);
    }

    function _requireApi(uint256 apiId) private view returns (Api storage api) {
        if (apiId == 0 || apiId > apiCount) revert UnknownApi(apiId);
        api = _apis[apiId];
    }

    function _requireSession(uint256 sessionId) private view returns (Session storage session) {
        if (sessionId == 0 || sessionId > sessionCount) revert UnknownSession(sessionId);
        session = _sessions[sessionId];
    }

    /// @dev Moves `min(cap, balance)` out of the buyer's balance and returns the session's two
    ///      handles, granted exactly as the "who can decrypt" table allows. Split out of
    ///      `openSession` because the two frames together do not fit on the stack.
    function _reserve(address buyer, address settler, externalEuint64 encryptedCap, bytes calldata inputProof)
        private
        returns (euint64 setAside, euint64 spent)
    {
        // fromExternal checks that the proof binds this contract and this caller, which is what makes
        // an encrypted input safe to use without an isSenderAllowed check.
        euint64 cap = FHE.fromExternal(encryptedCap, inputProof);

        euint64 balance = _balanceOf[buyer];
        // Whether a handle was ever written is public metadata, not an encrypted value.
        if (!FHE.isInitialized(balance)) balance = FHE.asEuint64(0);

        setAside = FHE.min(cap, balance);
        // setAside <= balance by construction, so this subtraction is exact. It still saturates,
        // because a bare FHE.sub on an encrypted pair wraps and is a review failure here.
        euint64 remaining = FHESafeMath.saturatingSub(balance, setAside);

        // `spent` starts at the globally shared trivially-encrypted zero. That is safe only because
        // every session starts at zero and that is public, so the handle carries no secret and the
        // grants on it decide nothing. A balance may never be derived this way, see `_credit`.
        spent = FHE.asEuint64(0);

        remaining = FHE.allowThis(remaining);
        remaining = FHE.allow(remaining, buyer);
        _balanceOf[buyer] = remaining;

        setAside = FHE.allowThis(setAside);
        setAside = FHE.allow(setAside, buyer);
        setAside = FHE.allow(setAside, settler);

        spent = FHE.allowThis(spent);
        spent = FHE.allow(spent, buyer);
        spent = FHE.allow(spent, settler);
    }

    function _end(Session storage session) private view returns (uint64) {
        uint64 revokedAt = session.revokedAt;
        if (revokedAt != 0 && revokedAt < session.expiresAt) return revokedAt;
        return session.expiresAt;
    }

    function _keyScope(address buyer, uint256 apiId, address sessionKey) private pure returns (bytes32) {
        return keccak256(abi.encode(buyer, apiId, sessionKey));
    }

    function _buyerApi(address buyer, uint256 apiId) private pure returns (bytes32) {
        return keccak256(abi.encode(buyer, apiId));
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984Receiver} from "@openzeppelin/confidential-contracts/interfaces/IERC7984Receiver.sol";
import {FHESafeMath} from "@openzeppelin/confidential-contracts/utils/FHESafeMath.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// @title  NullFetchVault
/// @notice Confidential prepaid access for APIs and agents. Buyers hold one encrypted balance in a
///         confidential stablecoin, approve each app with its own capped set-aside, and sellers settle
///         metered usage on chain in encrypted batches that the contract clamps to the set-aside.
/// @dev    One contract. No proxy, no upgrades, and no owner powers over funds or decryption rights.
///
///         Every state-changing entry point is `nonReentrant`. The confidential token is the only
///         address this contract calls out to, and it is a third-party wrapper that may override
///         `_update`, so it is treated as untrusted. Two of its re-entries were real: paying out a
///         row grants the token a transient ACL right on that exact handle, which the deposit hook
///         would then accept back and credit to anyone the token named; and `closeSession` is
///         permissionless, so a refund written mid-payout was overwritten when the payout returned.
///         The guard uses transient storage (EIP-1153), which the fork smoke test checks is live on
///         chain 97. The rule is every entry point, not the ones that looked reachable, because
///         which ones those are changes with every edit.
contract NullFetchVault is ZamaBscConfig, ReentrancyGuardTransient, IERC7984Receiver {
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
    /// @param day        The UTC day `dayCeiling` belongs to, as days since 1970. Public, and says no
    ///                   more than the `Settled` events already do.
    /// @param setAside   min(cap, the buyer's balance at open). Moved out of the balance at open.
    /// @param spent      Cumulative, and only ever rises. Always <= dayCeiling <= setAside (I2).
    /// @param dailyLimit The most that may be charged in one UTC day. min(what the buyer asked for,
    ///                   setAside), so a buyer who wants no limit asks for the whole cap, and nobody
    ///                   watching can tell the two apart.
    /// @param dayCeiling What `spent` may reach by the end of `day`. Worked out again by the first
    ///                   settlement of each new day.
    struct Session {
        address buyer;
        uint256 apiId;
        address sessionKey;
        uint64 pricePerCall;
        uint64 expiresAt;
        uint64 revokedAt;
        bool closed;
        uint32 day;
        euint64 setAside;
        euint64 spent;
        euint64 dailyLimit;
        euint64 dayCeiling;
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

    /// @notice Most sessions one `settle` call may carry.
    /// @dev    Measured against the deployed HCU limits: one session costs about 1,303,000 HCU and 210,000 of depth, so a
    ///         batch of 12 runs at 15,631,000 against the 20,000,000 per-transaction cap and
    ///         2,515,000 against the 5,000,000 depth cap. The per-transaction cap binds first, which
    ///         is why a tree-sum of the charges would not buy a larger batch. 12 leaves about a fifth
    ///         of the transaction budget spare, because a batch that reverts on HCU costs the settler
    ///         a round trip through a rate-limited relayer, while one extra batch costs only gas.
    ///
    ///         The gate reads this rather than carrying its own copy, so one number governs both
    ///         sides. A larger batch is not unsafe, it simply runs out of HCU and reverts; failing
    ///         here is cheaper and says why. Splitting a batch is always possible, so this cannot
    ///         block a settler, and settlement is idempotent, so a split batch charges exactly once.
    uint256 public constant MAX_BATCH = 12;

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

    /// @dev Per-API batch counter, so a settler can reconcile its submissions against the chain.
    mapping(uint256 apiId => uint256) private _batchCount;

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
    event Settled(uint256 indexed apiId, uint256 indexed batchId, uint256[] sessionIds);
    event SessionRevoked(uint256 indexed sessionId);
    event SessionClosed(uint256 indexed sessionId);
    event Refunded(uint256 indexed sessionId, address indexed buyer);
    event Withdrawn(address indexed account);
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
    error SessionAlreadyClosed(uint256 sessionId);
    error NotToken(address caller);
    error NotAllowedOnAmount();
    error ApiInactive(uint256 apiId);
    error BadExpiry(uint64 expiresAt);
    error TooManySessions(address buyer, uint256 apiId);
    error KeyInUse(address sessionKey, uint256 sessionId);
    error NotSettler(uint256 apiId, address caller);
    error EmptyBatch();
    error LengthMismatch(uint256 sessionIds, uint256 cumulative);
    error BatchTooLarge(uint256 size);
    error BatchNotSorted(uint256 index, uint256 sessionId);
    error NotBuyer(uint256 sessionId, address caller);
    error AlreadyRevoked(uint256 sessionId);
    error StillSettleable(uint256 sessionId, uint64 until);
    error NothingToWithdraw(address account);
    error NothingToRefund(address owner);

    /// @notice An encrypted input arrived with no proof. See `_reserve` for why that is refused.
    error MissingInputProof();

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
        nonReentrant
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
    function updateApi(uint256 apiId, address settler, uint64 pricePerCall, bool active) external nonReentrant {
        Api storage api = _requireApi(apiId);
        if (api.owner != msg.sender) revert NotApiOwner(apiId, msg.sender);
        if (settler == address(0)) revert ZeroAddress();
        if (pricePerCall == 0) revert ZeroPrice();

        api.settler = settler;
        api.pricePerCall = pricePerCall;
        api.active = active;

        emit ApiUpdated(apiId, settler, pricePerCall, active);
    }

    /// @notice Re-grant one session's encrypted numbers to its API's current settler.
    /// @dev    Bound to the owner of *that session's own* API. Registration is permissionless, so
    ///         "the caller owns some API" is not a check: without this binding anyone could re-grant
    ///         another seller's session to their own settler and decrypt a different buyer's set-aside,
    ///         and ACL grants cannot be taken back. Grants go only to that API's settler, never to the
    ///         caller, so this function can never widen decryption rights beyond the table in
    ///         docs/confidentiality.md.
    function refreshAcl(uint256 sessionId) external nonReentrant {
        Session storage session = _requireSession(sessionId);
        if (session.closed) revert SessionAlreadyClosed(sessionId);

        Api storage api = _apis[session.apiId];
        if (api.owner != msg.sender) revert NotApiOwner(session.apiId, msg.sender);

        // Store what allow() returns: it gives back a fresh trivially-encrypted zero when its input
        // handle was never written.
        session.setAside = FHE.allow(session.setAside, api.settler);
        session.spent = FHE.allow(session.spent, api.settler);
        session.dailyLimit = FHE.allow(session.dailyLimit, api.settler);
        session.dayCeiling = FHE.allow(session.dayCeiling, api.settler);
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
        nonReentrant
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
    function deposit(externalEuint64 encryptedAmount, bytes calldata inputProof) external nonReentrant {
        // The same guard `openSession` and `settle` carry, and for the same reason. `FHE.fromExternal`
        // does not verify an empty proof: `bytes32(0)` comes back as the globally shared trivial zero
        // with no check at all, and any other handle comes back whole if the caller merely holds a
        // grant on it. Without this line a never-funded account could deposit that shared zero and
        // land on another never-funded account's balance row, and a settler could hand the token a
        // transient grant on one of its buyers' set-asides.
        if (inputProof.length == 0) revert MissingInputProof();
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
    /// @param  encryptedDailyLimit The most that may be charged in one UTC day, encrypted under the
    ///                      same proof. For no daily limit, encrypt the cap a second time; passing
    ///                      the same handle twice works too, but tells everyone there is no limit.
    /// @param  inputProof   The one input proof for both.
    /// @param  expiresAt    Unix seconds. Between MIN_DURATION and MAX_DURATION from now.
    /// @return sessionId    The new session's id. Ids start at 1, so 0 can mean "none".
    ///
    /// @dev    `setAside` is `min(cap, balance)` rather than `cap`, because a cap above the balance
    ///         cannot be honoured and refusing it would mean branching on an encrypted value. The
    ///         buyer's balance falls by exactly the set-aside, so the money is committed at open and
    ///         the sum over open sessions is bounded by what was deposited (I1, I3).
    ///
    ///         The daily limit bounds what an app can use and what a seller can take in one day,
    ///         whatever either of them claims. The whole set-aside is still committed at open.
    ///
    ///         Every guard below reads public state only. The cap is encrypted, so the contract
    ///         cannot and does not refuse a cap for its value: a zero cap opens a session that can
    ///         never be charged, which is the buyer's own business. So does a zero daily limit.
    function openSession(
        uint256 apiId,
        address sessionKey,
        externalEuint64 encryptedCap,
        externalEuint64 encryptedDailyLimit,
        bytes calldata inputProof,
        uint64 expiresAt
    ) external nonReentrant returns (uint256 sessionId) {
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
        session.day = _today();
        _reserve(session, api.settler, encryptedCap, encryptedDailyLimit, inputProof);

        _liveSessionOfKey[keyScope] = sessionId;
        _liveSessionCount[buyerApi] += 1;

        emit SessionOpened(sessionId, msg.sender, apiId, sessionKey, api.pricePerCall, expiresAt);
    }

    /// @notice Ends a session early. Only the buyer, and only once.
    /// @dev    A second revoke would write a later `revokedAt`, and `end` is the earlier of the
    ///         expiry and the revocation, so a later one could only ever move `end` forward and hand
    ///         the seller more time to settle. Revoking does not refund: the seller still has GRACE
    ///         to settle what the session already used, and `closeSession` returns the rest after it.
    function revokeSession(uint256 sessionId) external nonReentrant {
        Session storage session = _requireSession(sessionId);
        if (session.buyer != msg.sender) revert NotBuyer(sessionId, msg.sender);
        if (session.closed) revert SessionAlreadyClosed(sessionId);
        if (session.revokedAt != 0) revert AlreadyRevoked(sessionId);

        session.revokedAt = uint64(block.timestamp);
        emit SessionRevoked(sessionId);
    }

    /// @notice Returns what a finished session did not spend and frees its slot. Callable by anyone.
    /// @dev    Open to anyone on purpose: the refund goes to the session's own buyer whoever calls,
    ///         so a keeper, the seller or the buyer can all tidy up, and a buyer who has lost their
    ///         session key is not stuck with the slot taken.
    ///
    ///         Strictly after `end + GRACE`, while `settle` runs up to and including it, so the two
    ///         windows are never both open in the same block. Without that a settlement and a close
    ///         could land in one block and the buyer could be refunded a set-aside the seller was
    ///         still charging against.
    ///
    ///         Idempotent by the `closed` flag, because a second close would refund twice and mint
    ///         balance out of nothing.
    function closeSession(uint256 sessionId) external nonReentrant {
        Session storage session = _requireSession(sessionId);
        if (session.closed) revert SessionAlreadyClosed(sessionId);

        uint64 settleableUntil = uint64(uint256(_end(session)) + GRACE);
        if (block.timestamp <= settleableUntil) revert StillSettleable(sessionId, settleableUntil);

        session.closed = true;

        // Saturating, because an underflow here would credit roughly 2^64 and drain the vault.
        _addToBalance(session.buyer, FHESafeMath.saturatingSub(session.setAside, session.spent));

        delete _liveSessionOfKey[_keyScope(session.buyer, session.apiId, session.sessionKey)];
        bytes32 buyerApi = _buyerApi(session.buyer, session.apiId);
        uint16 live = _liveSessionCount[buyerApi];
        if (live != 0) _liveSessionCount[buyerApi] = live - 1;

        emit SessionClosed(sessionId);
    }

    // ---------------------------------------------------------------------
    // Settlement
    // ---------------------------------------------------------------------

    /// @notice Charges a batch of this API's sessions for the usage its gate has metered.
    /// @param  apiId      The API whose sessions are being settled. Only its settler may call.
    /// @param  sessionIds The sessions to charge, strictly increasing.
    /// @param  cumulative For each session, the total metered since it opened, encrypted for this
    ///                    contract and this caller. Not a delta.
    /// @param  inputProof The one input proof covering every value in `cumulative`.
    /// @return batchId    This API's batch number, for the settler to reconcile against.
    ///
    /// @dev    Settlement is idempotent. `charge` is the difference between the total reported and
    ///         what the chain has already recorded, clamped to what is left of the set-aside, so
    ///         resubmitting a batch charges zero. The common failure over Nym, with a rate-limited
    ///         relayer and a public RPC, is not a revert but never learning the outcome: with deltas
    ///         an honest gate that retries would charge the buyer twice. A total below what is
    ///         already settled saturates to zero rather than wrapping.
    ///
    ///         Usage counts on the UTC day it is settled, not the day it was served, because the
    ///         chain only knows the first. A gate that never lets a session past the ceiling it can
    ///         see is always payable in full, also when midnight falls in between: the next day's
    ///         ceiling is worked out from what has been spent by then, so it is never lower.
    ///
    ///         Three things make the loop safe. Strictly increasing ids dedupe the batch, because a
    ///         repeated id with a stale remaining would push `spent` past `setAside` (I2). `spent` is
    ///         re-read from storage inside the loop, never carried from before it. And a session that
    ///         is closed, past its settlement window, or not of this API is skipped rather than
    ///         reverted on, so one ineligible session does not cost the other buyers their batch.
    ///         All three conditions are public state, so skipping does not branch on a secret.
    function settle(
        uint256 apiId,
        uint256[] calldata sessionIds,
        externalEuint64[] calldata cumulative,
        bytes calldata inputProof
    ) external nonReentrant returns (uint256 batchId) {
        Api storage api = _requireApi(apiId);
        if (msg.sender != api.settler) revert NotSettler(apiId, msg.sender);

        if (sessionIds.length == 0) revert EmptyBatch();
        if (sessionIds.length != cumulative.length) revert LengthMismatch(sessionIds.length, cumulative.length);
        if (sessionIds.length > MAX_BATCH) revert BatchTooLarge(sessionIds.length);
        // See `_reserve`: an empty proof turns `fromExternal` into a bare handle check that a
        // transient grant passes, so a settler could charge a session with a handle it was lent
        // rather than a metered total it encrypted.
        if (inputProof.length == 0) revert MissingInputProof();

        euint64 revenue = _revenueOf[api.owner];
        // Tracks whether this owner's revenue chain has a handle of its own yet. Plaintext metadata,
        // not an encrypted value.
        bool hasRevenue = FHE.isInitialized(revenue);
        // Which positions of the batch were charged, so the event can name those ids and not whatever
        // the caller passed. Registration is permissionless, so without this anyone could emit a
        // `Settled` naming another seller's sessions for the price of the gas: every one of them
        // would be skipped here, and the event would still have published their ids. One array and no
        // counter, because `settle` has no stack left for a second local.
        bool[] memory charged = new bool[](sessionIds.length);

        uint256 previousId = 0;
        for (uint256 i = 0; i < sessionIds.length; i++) {
            if (sessionIds[i] <= previousId) revert BatchNotSorted(i, sessionIds[i]);
            previousId = sessionIds[i];

            Session storage session = _sessions[sessionIds[i]];
            // An unknown id lands on a zero struct, whose apiId is 0, and `_requireApi` has already
            // rejected apiId 0, so this one test also skips ids that name no session.
            if (session.apiId != apiId || session.closed) continue;
            if (block.timestamp > uint256(_end(session)) + GRACE) continue;

            euint64 charge = _charge(session, api.settler, cumulative[i], inputProof);

            // A first credit must not be derived as add(trivially encrypted zero, charge). A handle
            // is a deterministic function of its operation and operands, and the allow list belongs
            // to the handle, so that form is the very handle a session's own `spent` derives from the
            // same charge, and the two would share one allow list: the API owner would gain the
            // buyer's spending, and the settler the owner's revenue. The scalar add gives this chain
            // a handle no other accumulator derives, and every later credit descends from it.
            revenue = hasRevenue ? FHE.add(revenue, charge) : FHE.add(charge, uint64(0));
            hasRevenue = true;
            charged[i] = true;
        }

        // Nothing eligible means nothing to write. Storing a trivially encrypted zero over an unset
        // revenue would hand this owner's row the globally shared zero handle for no gain.
        if (_any(charged)) {
            revenue = FHE.allowThis(revenue);
            revenue = FHE.allow(revenue, api.owner);
            _revenueOf[api.owner] = revenue;
        }

        batchId = ++_batchCount[apiId];
        emit Settled(apiId, batchId, _chargedIds(sessionIds, charged));
    }

    /// @notice Gives a buyer some of their money back, from the API owner's own revenue.
    /// @param  sessionId       The session being made good. Open or closed. Names the buyer.
    /// @param  encryptedAmount How much, encrypted for this contract and this caller.
    /// @param  inputProof      The input proof for `encryptedAmount`.
    ///
    /// @dev    Voluntary. Nothing here judges who is right, and nobody but the owner can start one.
    ///
    ///         Moves min(amount, revenue) to the buyer's free balance and leaves the session's `spent`
    ///         alone. `spent` is the figure the next cumulative total is compared with, so lowering
    ///         it would let the very next settlement charge the refund back.
    function refund(uint256 sessionId, externalEuint64 encryptedAmount, bytes calldata inputProof)
        external
        nonReentrant
    {
        Session storage session = _requireSession(sessionId);
        if (_apis[session.apiId].owner != msg.sender) revert NotApiOwner(session.apiId, msg.sender);
        // See `_reserve`.
        if (inputProof.length == 0) revert MissingInputProof();

        euint64 revenue = _revenueOf[msg.sender];
        if (!FHE.isInitialized(revenue)) revert NothingToRefund(msg.sender);

        euint64 amount = FHE.min(FHE.fromExternal(encryptedAmount, inputProof), revenue);
        revenue = FHESafeMath.saturatingSub(revenue, amount);
        revenue = FHE.allowThis(revenue);
        revenue = FHE.allow(revenue, msg.sender);
        _revenueOf[msg.sender] = revenue;

        _addToBalance(session.buyer, amount);
        emit Refunded(sessionId, session.buyer);
    }

    // ---------------------------------------------------------------------
    // Withdrawals
    // ---------------------------------------------------------------------

    /// @notice Sends a buyer their free balance as cUSDC.
    /// @dev    I7. Takes no arguments, reads no role, and never looks at `active` or at any session,
    ///         so nothing this contract exposes can stand between a buyer and their own balance. The
    ///         set-aside of an open session is not in the free balance: `closeSession` returns it, and
    ///         anyone may call that once the window is over.
    function withdraw() external nonReentrant {
        _withdrawFrom(_balanceOf);
    }

    /// @notice Sends an API owner their revenue as cUSDC.
    /// @dev    I7, on the same terms as `withdraw`.
    function withdrawRevenue() external nonReentrant {
        _withdrawFrom(_revenueOf);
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

    /// @notice A session's public metadata and its four handles, for user decryption.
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

    /// @notice How many batches have been settled against one API.
    function batchCount(uint256 apiId) external view returns (uint256) {
        return _batchCount[apiId];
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
        _addToBalance(account, amount);
        emit Deposited(account);
    }

    /// @dev Adds to a balance and re-grants it. Shared by deposits and by the refund a close makes,
    ///      so both derive the handle the same way and grant exactly the same rights.
    function _addToBalance(address account, euint64 amount) private {
        euint64 current = _balanceOf[account];
        // Whether a handle was ever written is public metadata, not an encrypted value, so reading it
        // here is not a branch on a secret. An unwritten handle cannot be passed to an FHE operation.
        euint64 updated = FHE.isInitialized(current) ? FHE.add(current, amount) : FHE.add(amount, uint64(0));

        updated = FHE.allowThis(updated);
        updated = FHE.allow(updated, account);
        _balanceOf[account] = updated;
    }

    function _requireApi(uint256 apiId) private view returns (Api storage api) {
        if (apiId == 0 || apiId > apiCount) revert UnknownApi(apiId);
        api = _apis[apiId];
    }

    function _requireSession(uint256 sessionId) private view returns (Session storage session) {
        if (sessionId == 0 || sessionId > sessionCount) revert UnknownSession(sessionId);
        session = _sessions[sessionId];
    }

    /// @dev Moves `min(cap, balance)` out of the buyer's balance and writes the session's encrypted
    ///      numbers, granted exactly as the "who can decrypt" table allows. Split out of
    ///      `openSession` because the two frames together do not fit on the stack.
    function _reserve(
        Session storage session,
        address settler,
        externalEuint64 encryptedCap,
        externalEuint64 encryptedDailyLimit,
        bytes calldata inputProof
    ) private {
        // fromExternal checks that the proof binds this contract and this caller, which is what makes
        // an encrypted input safe to use without an isSenderAllowed check. That holds only for a
        // non-empty proof: with an empty one it falls through to an ACL check that a transient grant
        // satisfies, and hands back `bytes32(0)` as the shared trivial zero with no check at all. So
        // an empty proof is refused here rather than treated as an encrypted input.
        if (inputProof.length == 0) revert MissingInputProof();
        euint64 cap = FHE.fromExternal(encryptedCap, inputProof);

        address buyer = session.buyer;
        euint64 balance = _balanceOf[buyer];
        // Whether a handle was ever written is public metadata, not an encrypted value.
        if (!FHE.isInitialized(balance)) balance = FHE.asEuint64(0);

        euint64 setAside = FHE.min(cap, balance);
        // setAside <= balance by construction, so this subtraction is exact. It still saturates,
        // because a bare FHE.sub on an encrypted pair wraps and is a review failure here.
        euint64 remaining = FHESafeMath.saturatingSub(balance, setAside);

        remaining = FHE.allowThis(remaining);
        remaining = FHE.allow(remaining, buyer);
        _balanceOf[buyer] = remaining;

        session.setAside = _grant(setAside, buyer, settler);

        // `spent` starts at a zero of this session's own. The obvious `FHE.asEuint64(0)` is the one
        // handle every trivially-encrypted zero on the chain shares, so every session's `spent` was
        // that handle and every buyer and settler in the deployment was granted on it: the "who can
        // decrypt" table was false for every session that had not been settled yet, and the handle
        // itself told a watcher whether a session had ever been charged. The value here is still
        // zero, but `min` roots the handle in this session's own `setAside`, which no other session
        // and no other contract can reproduce. Not the scalar `FHE.add(x, uint64(0))` that the
        // revenue chain uses: a batch that settles one session against an unset revenue row would
        // derive that same handle and bring back the leak the revenue fix closed.
        session.spent = _grant(FHE.min(setAside, FHE.asEuint64(0)), buyer, settler);

        // Held to the set-aside, so that adding it to `spent` later cannot wrap. See `_charge`.
        euint64 dailyLimit =
            _grant(FHE.min(FHE.fromExternal(encryptedDailyLimit, inputProof), setAside), buyer, settler);
        session.dailyLimit = dailyLimit;
        // Nothing is spent yet, so the first day may reach exactly the limit.
        session.dayCeiling = dailyLimit;
    }

    /// @dev The grants a session's encrypted numbers carry: this contract, the buyer, and the
    ///      settler of that session's API. Nobody else, ever.
    function _grant(euint64 value, address buyer, address settler) private returns (euint64) {
        value = FHE.allowThis(value);
        value = FHE.allow(value, buyer);
        return FHE.allow(value, settler);
    }

    /// @dev Pays out everything one ledger holds for the caller. Shared by both withdrawals, so a
    ///      buyer and a seller are paid on identical terms.
    ///
    ///      Subtracts what the token says it moved, not the whole figure. Under I1 the two are equal,
    ///      so this costs one subtraction; if the vault were ever short, zeroing the row would
    ///      destroy the difference in exactly the case where the holder most needs it, and an
    ///      ERC-7984 transfer the sender cannot cover moves an encrypted zero rather than reverting.
    ///
    ///      The row is cleared before the transfer and written back after, so a call back into
    ///      either withdrawal would find an unset row. That is not what makes this safe: the
    ///      `nonReentrant` guard on every entry point is, because the row being unset here says
    ///      nothing about `closeSession`, which credits a refund the frame below then overwrote,
    ///      or about the deposit hook, which held a transient grant on this very handle. A
    ///      user-defined value type takes no `delete`, so the row is unset by wrapping a zero
    ///      word, which is what an unset handle is.
    function _withdrawFrom(mapping(address account => euint64) storage ledger) private {
        euint64 held = ledger[msg.sender];
        if (!FHE.isInitialized(held)) revert NothingToWithdraw(msg.sender);

        ledger[msg.sender] = euint64.wrap(bytes32(0));

        // The token needs permission on the handle for the length of its own call, and no longer.
        FHE.allowTransient(held, address(token));
        euint64 sent = token.confidentialTransfer(msg.sender, held);

        euint64 remaining = FHESafeMath.saturatingSub(held, sent);
        remaining = FHE.allowThis(remaining);
        remaining = FHE.allow(remaining, msg.sender);
        ledger[msg.sender] = remaining;

        emit Withdrawn(msg.sender);
    }

    /// @dev Whether any position was charged.
    function _any(bool[] memory flags) private pure returns (bool) {
        for (uint256 i = 0; i < flags.length; i++) {
            if (flags[i]) return true;
        }
        return false;
    }

    /// @dev The ids of `sessionIds` whose position is flagged. Two passes, because Solidity cannot
    ///      shorten a memory array without assembly and this contract uses none. At `MAX_BATCH` of 12
    ///      that is cheaper than an event nobody can trust.
    function _chargedIds(uint256[] calldata sessionIds, bool[] memory charged)
        private
        pure
        returns (uint256[] memory ids)
    {
        uint256 count;
        for (uint256 i = 0; i < sessionIds.length; i++) {
            if (charged[i]) count++;
        }

        ids = new uint256[](count);
        uint256 next;
        for (uint256 i = 0; i < sessionIds.length; i++) {
            if (charged[i]) {
                ids[next] = sessionIds[i];
                next++;
            }
        }
    }

    /// @dev Charges one session and returns what was taken, so the caller can fold it into revenue.
    ///      Split out of `settle` to keep its frame on the stack.
    function _charge(Session storage session, address settler, externalEuint64 reported, bytes calldata inputProof)
        private
        returns (euint64 charge)
    {
        euint64 total = FHE.fromExternal(reported, inputProof);

        // Read inside the loop, every time. A figure carried from before the loop would let a
        // repeated session id charge twice against the same headroom.
        euint64 spent = session.spent;
        euint64 ceiling = session.dayCeiling;

        // The day is public state, so this is not a branch on a secret.
        uint32 today = _today();
        if (session.day != today) {
            // `dailyLimit` and `spent` are both at most `setAside`, so the sum wraps only for a
            // set-aside past 2^63 base units, about nine trillion dollars, and wrapping would lower
            // the ceiling, never raise it.
            ceiling = _grant(FHE.min(FHE.add(spent, session.dailyLimit), session.setAside), session.buyer, settler);
            session.dayCeiling = ceiling;
            session.day = today;
        }

        // Clamped first, then subtracted. Saturating, so that a reported total below what is settled
        // gives nothing rather than wrapping to roughly 2^64.
        charge = FHESafeMath.saturatingSub(FHE.min(total, ceiling), spent);

        session.spent = _grant(FHE.add(spent, charge), session.buyer, settler);
    }

    /// @dev Days since 1970, in UTC.
    function _today() private view returns (uint32) {
        return uint32(block.timestamp / 1 days);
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

// @nullfetch/gate: verifies signed requests, reserves against an encrypted allowance, forwards and
// meters. Nothing here is keyed on a network address: many agents share a few Nym exit addresses.

export { AllowanceLedger } from "./allowance.js";
export { assertBatch, createChainSettler } from "./chain-settler.js";
export type { ChainSettlerOptions } from "./chain-settler.js";
export { createChainSessionSource } from "./chain.js";
export type { ChainSessionSourceOptions, Decryptor } from "./chain.js";
export { MIN_TRANSPORT_SECRET_BYTES, createZamaDecryptor } from "./decrypt.js";
export type { ZamaDecryptorOptions } from "./decrypt.js";
export { loadDeployment } from "./deployment.js";
export type { Deployment } from "./deployment.js";
export type { Reservation, Usage } from "./allowance.js";
export { GateRejection, GateStartupError, REJECTION_STATUS } from "./errors.js";
export { createGate } from "./gate.js";
export type { Gate, GateOptions, GateResult, GateSnapshotEntry, SessionSource } from "./gate.js";
export { BOOT_GUARD_SECONDS, NONCE_TTL_SECONDS, NonceSet } from "./nonces.js";
export type { NonceEntry } from "./nonces.js";
export { DEFAULT_POLL_INTERVAL_MS, startPolling } from "./poll.js";
export type { PollOptions } from "./poll.js";
export { blockReason, isSettleable, sessionEnd } from "./sessions.js";
export type { SessionBlock, SessionRecord } from "./sessions.js";
export {
  BACKOFF_CAP_MS,
  BACKOFF_START_MS,
  DEADLINE_MARGIN_SECONDS,
  DEFAULT_SETTLE_INTERVAL_MS,
  createSettlementLoop,
  retryAfterMs,
  selectBatch,
  shouldSettleNow,
} from "./settlement.js";
export type { BatchSender, SettlementBatch, SettlementLoop, SettlementOptions } from "./settlement.js";
export { EMPTY_STATE, STATE_VERSION, loadState, saveState } from "./state.js";
export type { PersistedState } from "./state.js";
export { VAULT_ABI } from "./vault-abi.js";
export { MAX_REQUEST_AGE_SECONDS, verifyRequest } from "./verify.js";
export type { IncomingRequest, VerifiedRequest, VerifyOptions } from "./verify.js";
export { MAX_BODY_BYTES, PayloadTooLarge, createRequestHandler, readRawBody, toIncomingRequest } from "./adapter.js";

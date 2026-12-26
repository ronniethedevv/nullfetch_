// @nullfetch/gate: verifies signed requests, reserves against an encrypted allowance, forwards and
// meters. Nothing here is keyed on a network address: many agents share a few Nym exit addresses.

export { AllowanceLedger } from "./allowance.ts";
export { assertBatch, createChainSettler } from "./chain-settler.ts";
export { createEncryptionThread } from "./encryption-thread.ts";
export type { EncryptedInput, EncryptionRequest, Encryptor } from "./encryption-thread.ts";
export type { ChainSettlerOptions } from "./chain-settler.ts";
export { createChainSessionSource } from "./chain.ts";
export type { ChainSessionSourceOptions, Decryptor } from "./chain.ts";
export { readClientAddress, truncateAddress } from "./client-address.ts";
export type { ClientAddressOptions } from "./client-address.ts";
export { loadGateConfig, loadSellerConfig, urlSetting } from "./config.ts";
export type { Env, GateConfig, SellerConfig, UpstreamConfig } from "./config.ts";
export { checkDescription } from "./description.ts";
export type { ApiDescription, DescribedCall } from "./description.ts";
export { MIN_TRANSPORT_SECRET_BYTES, createZamaDecryptor } from "./decrypt.ts";
export type { ZamaDecryptorOptions } from "./decrypt.ts";
export { loadDeployment } from "./deployment.ts";
export type { Deployment } from "./deployment.ts";
export type { Reservation, Usage } from "./allowance.ts";
export { GateRejection, GateStartupError, REJECTION_STATUS, oneLine } from "./errors.ts";
export { MAX_CHAIN_AGE_SECONDS, createGate } from "./gate.ts";
export type {
  Answered,
  ChainView,
  Gate,
  GateOptions,
  GateResult,
  GateSnapshotEntry,
  GateTerms,
  PricedCall,
  SessionSource,
} from "./gate.ts";
export { listingOriginError, listingOriginProblem } from "./listing-origin.ts";
export type { ListingOriginProblem } from "./listing-origin.ts";
export { BOOT_GUARD_SECONDS, NONCE_TTL_SECONDS, NonceSet } from "./nonces.ts";
export type { NonceEntry } from "./nonces.ts";
export { DEFAULT_POLL_INTERVAL_MS, startPolling } from "./poll.ts";
export type { PollOptions } from "./poll.ts";
export { RECEIPT_SECONDS, createReceiptBook } from "./receipts.ts";
export type { ReceiptBook, ReceiptBookOptions } from "./receipts.ts";
export { parseRoutes } from "./routes.ts";
export type { Route, RouteTable } from "./routes.ts";
export { startGate } from "./runner.ts";
export type { RunningGate } from "./runner.ts";
export {
  HEALTH_PATH,
  INFO_PATH,
  RECEIPT_PATH,
  WHOAMI_PATH,
  claimsSession,
  closeServer,
  createSellerHandler,
  pathOf,
  serveHealth,
  serveInfo,
  serveReceipt,
  serveWhoami,
  serveWithoutSession,
} from "./server.ts";
export type { RequestHandler, SellerIdentity } from "./server.ts";
export { blockReason, isSettleable, sessionEnd } from "./sessions.ts";
export type { SessionBlock, SessionRecord } from "./sessions.ts";
export {
  BACKOFF_CAP_MS,
  BACKOFF_START_MS,
  DEADLINE_MARGIN_SECONDS,
  DEFAULT_SETTLE_INTERVAL_MS,
  createSettlementLoop,
  selectBatch,
  shouldSettleNow,
} from "./settlement.ts";
export type { BatchSender, SettlementBatch, SettlementLoop, SettlementOptions } from "./settlement.ts";
export { EMPTY_STATE, STATE_VERSION, loadState, openStateFile, saveState } from "./state.ts";
export type { PersistedState, StateFile } from "./state.ts";
export type { Caller, ForwardMode } from "./upstream.ts";
export { VAULT_ABI } from "./vault-abi.ts";
export { MAX_REQUEST_AGE_SECONDS, verifyRequest } from "./verify.ts";
export type { IncomingRequest, VerifiedRequest, VerifyOptions } from "./verify.ts";
export { retryAfterMs } from "./wait.ts";
export { createX402Processor } from "./x402-chain.ts";
export { MAX_PAYMENTS_AT_ONCE, PAYMENT_HEADER, createX402Door } from "./x402.ts";
export type { PaymentProcessor, X402Door, X402Options } from "./x402.ts";
export {
  MAX_BODY_BYTES,
  PayloadTooLarge,
  createRequestHandler,
  readRawBody,
  sendError,
  sendJson,
  sendResult,
  toIncomingRequest,
} from "./adapter.ts";
export type { RequestHandlerOptions } from "./adapter.ts";

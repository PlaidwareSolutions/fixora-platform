/**
 * @fixora/api-client (FIX-HO-001): the typed API client generated from `contracts/api/openapi.yaml`.
 * Browser-safe: no Node built-in, no environment read, no logging. The generated files under
 * `src/generated/` are written by `pnpm contracts:generate` and never edited by hand.
 */
export { canOpenStreams, createApiClient } from './client.js';
export type {
  ApiClient,
  ApiClientOptions,
  ApiError,
  ApiResult,
  ApiSuccess,
  CallInput,
  ClientIdentity,
  CredentialSource,
  StreamInput,
  StreamOperationId,
  StreamingApiClient,
} from './client.js';
export type { StatusStream, StatusStreamEnd, StatusStreamEvent } from './stream.js';
export { mayBeCarriedOut, runCommand } from './command.js';
export type { CommandOutcome, RunCommandOptions } from './command.js';
export {
  CLIENT_STATES,
  classifyFailure,
  isOutcomeUnknown,
  isRetryable,
  supportReference,
} from './failure.js';
export type { ApiFailure, ClientState } from './failure.js';
export { createCorrelation, createIntent, isUuid, randomId } from './ids.js';
export type { Correlation, IdGenerator, Intent } from './ids.js';
export { photoCopy } from './photo-copy.js';
export { OPERATIONS } from './generated/operations.js';
export type { OperationDescriptor, OperationId } from './generated/operations.js';
export type * from './generated/types.js';

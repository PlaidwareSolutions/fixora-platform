/**
 * @fixora/platform-errors (FIX-PLAT-003).
 *
 * Stable application errors and the standard API error envelope, framework-neutral and
 * browser-safe. A requirement declares its codes with `defineError` in its own package, throws
 * `AppError`, and an HTTP handler (FIX-API-001) turns any thrown value into a status and body
 * with `toErrorResponse`. Workers classify failures with `toAppError(value).retryable`. Nothing
 * here selects an HTTP framework, logs, generates identifiers or reads configuration.
 */
export {
  ERROR_CATEGORIES,
  ERROR_STATUSES,
  isErrorCategory,
  isErrorCode,
  isErrorStatus,
} from './taxonomy.js';
export type { ErrorCategory, ErrorStatus } from './taxonomy.js';
export {
  ErrorDefinitionError,
  TAXONOMY_CODES,
  defineError,
  formatTaxonomyFinding,
} from './definition.js';
export type {
  ErrorDefinition,
  ErrorDefinitionInput,
  TaxonomyCode,
  TaxonomyFinding,
} from './definition.js';
export { createErrorCatalog } from './catalog.js';
export type { ErrorCatalog } from './catalog.js';
export { AppError } from './app-error.js';
export type { AppErrorOptions, ErrorBody } from './app-error.js';
export { INTERNAL_UNEXPECTED, isAppError, toAppError } from './normalize.js';
export { isErrorEnvelope, isErrorMeta, toErrorResponse } from './http.js';
export type { ErrorEnvelope, ErrorMeta, ErrorResponse } from './http.js';

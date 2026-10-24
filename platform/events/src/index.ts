/**
 * @fixora/platform-events - canonical event registry and schema validation (FIX-EVT-001).
 *
 * Server-only. `loadEventContracts` reads and checks the two registry levels (the documentation
 * catalog of every canonical identity and the schema-backed contracts registry), the envelope v1
 * schema and every registered payload schema and canonical example, and returns frozen contracts;
 * `createEventValidator` validates candidate events against them; `assertValidEvent` fails closed
 * with `EVENT_CONTRACT_VIOLATION`. No outbox, dispatch, consumer, logging or evaluator access is
 * exposed here.
 */
export {
  CATALOG_CLASSIFICATION,
  type CatalogEntry,
  CONSTANT_PATTERN,
  EVENT_TYPE_PATTERN,
  deriveEventType,
} from './catalog.js';
export {
  EVENT_CONTRACT_FINDING_CODES,
  EVENT_CONTRACT_VIOLATION,
  EVENT_ERRORS,
  type EventContractFinding,
  type EventContractFindingCode,
  EventContractsError,
  formatEventContractFinding,
} from './errors.js';
export {
  CATALOG_PATH,
  CONTRACTS_PATH,
  type EventContractPaths,
  eventContractPaths,
  loadEventContracts,
} from './load.js';
export { type PiiClassification, RETENTION_PLACEHOLDER, type RegistryEntry } from './registry.js';
export {
  EVENT_ISSUE_CODES,
  type EventContracts,
  type EventContractsSummary,
  type EventIssue,
  type EventIssueCode,
  type EventStatus,
  type EventValidationResult,
  type EventValidator,
  assertValidEvent,
  createEventValidator,
} from './validate.js';

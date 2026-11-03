/**
 * @fixora/platform-events (FIX-EVT-001).
 *
 * The canonical event contracts: load `contracts/events` (the machine-readable registry, the
 * envelope schema, every registered payload schema and example), validate a candidate event
 * against them, and fail closed on anything the registry does not know. Server-only: it reads
 * files and compiles schemas. It publishes nothing, stores nothing and wires nothing; the outbox,
 * dispatcher and consumer dedupe are FIX-EVT-002 to FIX-EVT-004. In-memory fixtures for producer
 * tests live on `@fixora/platform-events/testing`. The schema evaluator is private to the package.
 *
 * FIX-ID-001 added the actor vocabulary of ADR-0012: `ACTOR_TYPES`, the system-actor registry
 * mirror `SYSTEM_ACTORS` and `actorViolation`, which `validateEvent` and `recordAuditEvent` of
 * `@fixora/platform-audit` both apply.
 */
export {
  ACTOR_TYPES,
  ACTOR_VIOLATION_CODES,
  SYSTEM_ACTORS,
  SYSTEM_ACTOR_KINDS,
  actorViolation,
  systemActorId,
} from './actors.js';
export type {
  ActorViolation,
  SystemActorEntry,
  SystemActorKind,
  SystemActorRegistry,
} from './actors.js';
export { assembleEventContracts } from './assemble.js';
export type { ContractSources } from './assemble.js';
export {
  CONTRACT_FINDING_CODES,
  EVENT_CONTRACT_VIOLATION,
  EventContractsError,
  formatContractFinding,
} from './errors.js';
export type { ContractFinding, ContractFindingCode } from './errors.js';
export {
  CONTRACTS_DIRECTORY,
  REGISTRY_FILE,
  REGISTRY_SCHEMA_FILE,
  findRepositoryRoot,
  loadEventContracts,
} from './load.js';
export type { LoadOptions } from './load.js';
export { EVENT_TYPE_PATTERN, expectedEventType } from './registry.js';
export type { RegistryDocument, RegistryEntry } from './registry.js';
export type { SchemaIssue } from './schema.js';
export type {
  EventContracts,
  EventIdentity,
  EventTypeContracts,
  RegisteredContract,
  SchemaValidator,
} from './types.js';
export { EVENT_ISSUE_CODES, assertValidEvent, validateEvent } from './validate.js';
export type { EventValidationOptions } from './validate.js';
export type { EventIssue, EventIssueCode, EventValidationResult } from './validate.js';

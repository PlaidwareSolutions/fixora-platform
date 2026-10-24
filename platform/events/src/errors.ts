import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-EVT-001';

/**
 * A producer tried to emit an event that fails its contract: unregistered or PENDING type,
 * unsupported version, envelope, metadata or payload violation. An invalid event is a producer
 * defect, never a client error, so it is INTERNAL and not retryable. The occurrence carries issue
 * codes and JSON pointers only, never a value from the event.
 */
export const EVENT_CONTRACT_VIOLATION = defineError({
  code: 'EVENT_CONTRACT_VIOLATION',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'The event does not satisfy its registered contract.',
  owner: OWNER,
});

/** Every error definition this package owns, for a bootstrap's catalog composition. */
export const EVENT_ERRORS = Object.freeze([EVENT_CONTRACT_VIOLATION] as const);

/**
 * Stable finding codes of a contract-tree check (`loadEventContracts`, `pnpm events:validate`).
 * Result codes, not application error codes.
 */
export const EVENT_CONTRACT_FINDING_CODES = Object.freeze([
  /** A required input (catalog, registry, schema file, domains directory) cannot be read at all. */
  'EVT_INPUT_UNREADABLE',
  /** The documentation catalog breaks a level-1 rule (shape, naming, owner, uniqueness). */
  'EVT_CATALOG_INVALID',
  /** The contracts registry breaks its schema or a level-2 rule. */
  'EVT_REGISTRY_INVALID',
  /** A registered identity is not an entry of the documentation catalog (subset rule). */
  'EVT_REGISTRY_NOT_IN_CATALOG',
  /** A contract schema is missing, unsafe, not strict 2020-12 or does not compile. */
  'EVT_SCHEMA_INVALID',
  /** A schema or examples file under contracts/events belongs to no registry entry. */
  'EVT_SCHEMA_UNREGISTERED',
  /** Canonical examples are missing, malformed or fail validation. */
  'EVT_EXAMPLE_INVALID',
] as const);

export type EventContractFindingCode = (typeof EVENT_CONTRACT_FINDING_CODES)[number];

export interface EventContractFinding {
  readonly code: EventContractFindingCode;
  /** Repository-relative path (forward slashes), optionally with a `#` JSON pointer. */
  readonly path: string;
  /** What is wrong and what was expected. Never file contents beyond names and paths. */
  readonly message: string;
}

/** `CODE [path]: message`. */
export function formatEventContractFinding(finding: EventContractFinding): string {
  return `${finding.code} [${finding.path}]: ${finding.message}`;
}

/**
 * Thrown by `loadEventContracts` when any finding exists: a broken contract tree is never partly
 * usable. Carries every finding of the load.
 */
export class EventContractsError extends Error {
  override readonly name = 'EventContractsError';
  readonly findings: readonly EventContractFinding[];

  constructor(findings: readonly EventContractFinding[]) {
    const noun = findings.length === 1 ? 'finding' : 'findings';
    super(
      [
        `event contracts invalid (${String(findings.length)} ${noun})`,
        ...findings.map((finding) => `  ${formatEventContractFinding(finding)}`),
      ].join('\n'),
    );
    this.findings = Object.freeze(findings.map((finding) => Object.freeze({ ...finding })));
  }
}

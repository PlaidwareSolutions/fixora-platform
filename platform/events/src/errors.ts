import { type ErrorDefinition, defineError } from '@fixora/platform-errors';

/**
 * The one application error of this package (FIX-EVT-001). An event that fails its registered
 * contract is a producer defect: internal, not retryable, never a client's fault. Its `details`
 * carry issue codes and JSON pointers only, never the offending values (Catalog section 10).
 */
export const EVENT_CONTRACT_VIOLATION: ErrorDefinition = defineError({
  code: 'EVENT_CONTRACT_VIOLATION',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'An event did not satisfy its registered contract.',
  owner: 'FIX-EVT-001',
  description:
    'A producer built an event that fails the envelope schema, carries an actor that ADR-0012 refuses, names an unregistered or pending type or an unsupported version, carries metadata that disagrees with the registry, or whose payload fails its registered schema. Details carry issue codes and JSON pointers only.',
});

/** Finding codes for a contracts tree that cannot be loaded; result codes, not application errors. */
export const CONTRACT_FINDING_CODES = Object.freeze([
  /** A file under contracts/events could not be read. */
  'EVT_FILE_UNREADABLE',
  /** A file under contracts/events is not valid JSON. */
  'EVT_FILE_INVALID_JSON',
  /** registry.json does not satisfy registry.schema.json. */
  'EVT_REGISTRY_SHAPE',
  /** Two entries share a constant or an event type. */
  'EVT_REGISTRY_DUPLICATE',
  /** An event type does not equal fixora.<owner segment>.<constant in lower case>. */
  'EVT_REGISTRY_NAMING',
  /** A referenced path leaves contracts/events or is not a plain relative file path. */
  'EVT_PATH_ESCAPES',
  /** A schema file is not a compilable JSON Schema under the strict compiler. */
  'EVT_SCHEMA_INVALID',
  /** An examples file is not a non-empty array. */
  'EVT_EXAMPLES_INVALID',
  /** A canonical example fails validation; the message names the issue codes and pointers. */
  'EVT_EXAMPLE_INVALID',
] as const);

export type ContractFindingCode = (typeof CONTRACT_FINDING_CODES)[number];

export interface ContractFinding {
  readonly code: ContractFindingCode;
  /** The file within contracts/events, or the registry entry, the finding is about. */
  readonly path: string;
  /** What is wrong; never the contents of a file or an example beyond names and pointers. */
  readonly message: string;
}

/** `CODE [path]: message`. */
export function formatContractFinding(finding: ContractFinding): string {
  return `${finding.code} [${finding.path}]: ${finding.message}`;
}

/**
 * Thrown by `loadEventContracts` and `createFixtureEventContracts` with every finding at once. A
 * broken contracts tree is never partly usable.
 */
export class EventContractsError extends Error {
  override readonly name = 'EventContractsError';
  readonly findings: readonly ContractFinding[];

  constructor(findings: readonly ContractFinding[]) {
    const noun = findings.length === 1 ? 'finding' : 'findings';
    super(
      [
        `event contracts invalid (${String(findings.length)} ${noun})`,
        ...findings.map((finding) => `  ${formatContractFinding(finding)}`),
      ].join('\n'),
    );
    this.findings = Object.freeze(findings.map((finding) => Object.freeze({ ...finding })));
  }
}

/**
 * Finding codes of the OpenAPI contract pipeline (FIX-API-002, decision D4). They are result codes
 * of a validation, not application errors: a document that fails is a contract defect found before
 * merge, never a request's fault. A finding carries a JSON pointer into the document and a message
 * that names keys, codes and names, never the body of a schema or an example.
 */
export const CONTRACT_FINDING_CODES = Object.freeze([
  /** `contracts/api/openapi.yaml` or a generated artefact cannot be read. */
  'OAS_FILE_UNREADABLE',
  /** The YAML does not parse, or the document is not an object with `openapi` 3.1, `info` and `paths`. */
  'OAS_SYNTAX',
  /** A path item, operation, response, request body, component or key outside the structural subset the pipeline reads. */
  'OAS_SHAPE',
  /** A path outside `/api/v1`, `/health` and `/webhooks`, or a segment outside the router's grammar. */
  'OAS_PATH',
  /** An operation id that is missing, outside the grammar, or declared twice. */
  'OAS_OPERATION_ID',
  /** An operation without an explicit `security`, or one naming an undeclared scheme. */
  'OAS_SECURITY',
  /** An error response whose status is not permitted or whose body is not the standard error envelope. */
  'OAS_ERROR_RESPONSE',
  /** A `$ref` that is not a local reference to an existing component. */
  'OAS_REF',
  /** A request or response schema whose name does not follow the DTO naming rule. */
  'OAS_DTO_NAME',
  /** A generated artefact under `contracts/generated/api` differs from what the generator writes now, or is missing. */
  'OAS_GENERATED_STALE',
  /** The document breaks the last accepted contract (a removal, a rename, a type change, a new requirement). */
  'OAS_BREAKING',
  /** The last accepted contract could not be read from the baseline reference. */
  'OAS_BASELINE_UNREADABLE',
] as const);

export type ContractFindingCode = (typeof CONTRACT_FINDING_CODES)[number];

export interface ContractFinding {
  readonly code: ContractFindingCode;
  /** A JSON pointer into the document (`/paths/~1api~1v1/get`), a file path, or `/` for the whole. */
  readonly pointer: string;
  /** What is wrong; names keys, codes and component names, never a value or a schema body. */
  readonly message: string;
}

/** `CODE [pointer]: message`. */
export function formatContractFinding(finding: ContractFinding): string {
  return `${finding.code} [${finding.pointer}]: ${finding.message}`;
}

/** Thrown by the loader with every finding at once: a broken contract is never partly usable. */
export class ApiContractError extends Error {
  override readonly name = 'ApiContractError';
  readonly findings: readonly ContractFinding[];

  constructor(findings: readonly ContractFinding[]) {
    const noun = findings.length === 1 ? 'finding' : 'findings';
    super(
      [
        `API contract invalid (${String(findings.length)} ${noun})`,
        ...findings.map((finding) => `  ${formatContractFinding(finding)}`),
      ].join('\n'),
    );
    this.findings = Object.freeze(findings.map((finding) => Object.freeze({ ...finding })));
  }
}

/** JSON pointer escaping (RFC 6901): `~` then `/`. */
export function pointer(...segments: readonly (string | number)[]): string {
  return segments
    .map((segment) => String(segment).replace(/~/g, '~0').replace(/\//g, '~1'))
    .map((segment) => `/${segment}`)
    .join('');
}

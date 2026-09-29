import { isRecord } from '@fixora/shared-types';

import {
  ERROR_CATEGORIES,
  ERROR_STATUSES,
  type ErrorCategory,
  type ErrorStatus,
  isErrorCategory,
  isErrorCode,
  isErrorStatus,
} from './taxonomy.js';

/**
 * Stable codes for a definition that cannot be accepted (FIX-PLAT-003). These are programming
 * errors surfaced at module load or catalog composition, never API errors: an application error
 * code is defined once, checked here, and then behaves identically for every occurrence.
 */
export const TAXONOMY_CODES = Object.freeze([
  /** The code is not a string of the documented shape, or the input is not an object. */
  'TAXONOMY_CODE_INVALID',
  /** The category is not one of the twelve. */
  'TAXONOMY_CATEGORY_UNKNOWN',
  /** The status is not one of the error statuses of the API specification. */
  'TAXONOMY_STATUS_UNSUPPORTED',
  /** `retryable` is not a boolean. */
  'TAXONOMY_RETRYABLE_INVALID',
  /** The client-facing message is missing or blank. */
  'TAXONOMY_MESSAGE_EMPTY',
  /** No owning requirement is named. */
  'TAXONOMY_OWNER_MISSING',
  /** Two distinct definitions in one catalog carry the same code. */
  'TAXONOMY_DUPLICATE_CODE',
] as const);

export type TaxonomyCode = (typeof TAXONOMY_CODES)[number];

export interface TaxonomyFinding {
  readonly code: TaxonomyCode;
  /** The application error code being defined or composed; `*` when it is not usable. */
  readonly errorCode: string;
  /** What is wrong and what was expected. */
  readonly message: string;
  /** The owning requirement named by the definition, when it is usable. */
  readonly owner: string | undefined;
}

/** `CODE [errorCode]: message (owner FIX-XXX-nnn)`. */
export function formatTaxonomyFinding(finding: TaxonomyFinding): string {
  const owner = finding.owner === undefined ? '' : ` (owner ${finding.owner})`;
  return `${finding.code} [${finding.errorCode}]: ${finding.message}${owner}`;
}

function formatFindings(findings: readonly TaxonomyFinding[]): string {
  const noun = findings.length === 1 ? 'finding' : 'findings';
  return [
    `error definition invalid (${String(findings.length)} ${noun})`,
    ...findings.map((finding) => `  ${formatTaxonomyFinding(finding)}`),
  ].join('\n');
}

/**
 * Thrown by `defineError` and `createErrorCatalog`. Carries every finding of one call so a
 * developer sees everything wrong with a definition at once, not just the first problem.
 */
export class ErrorDefinitionError extends Error {
  override readonly name = 'ErrorDefinitionError';
  readonly findings: readonly TaxonomyFinding[];

  constructor(findings: readonly TaxonomyFinding[]) {
    super(formatFindings(findings));
    this.findings = Object.freeze(findings.map((finding) => Object.freeze({ ...finding })));
  }
}

/** What a requirement declares to introduce a stable application error. */
export interface ErrorDefinitionInput {
  /** Stable machine-readable identifier; the contract clients act on. */
  readonly code: string;
  /** One of the twelve categories, declared explicitly; never inferred from the code (S-3). */
  readonly category: ErrorCategory;
  /** The HTTP status every occurrence carries. */
  readonly status: ErrorStatus;
  /** Whether a client or job may retry the same operation unchanged. */
  readonly retryable: boolean;
  /** Client-facing presentation text, fixed for every occurrence (S-5). Carries no behaviour. */
  readonly message: string;
  /** Requirement ID that introduces the code. Not part of the wire contract. */
  readonly owner: string;
  /** What the code means, for documentation. Not part of the wire contract. */
  readonly description?: string;
}

/** A validated, frozen definition. Every occurrence of the code maps to these values. */
export interface ErrorDefinition {
  readonly code: string;
  readonly category: ErrorCategory;
  readonly status: ErrorStatus;
  readonly retryable: boolean;
  readonly message: string;
  readonly owner: string;
  readonly description: string | undefined;
}

function isNonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Every problem with a would-be definition, checked at runtime so a JavaScript caller or a
 * hand-built object gets the same answer as the type system gives a TypeScript caller. Empty when
 * the value is a valid definition.
 */
export function definitionFindings(input: unknown): TaxonomyFinding[] {
  if (!isRecord(input)) {
    return [
      {
        code: 'TAXONOMY_CODE_INVALID',
        errorCode: '*',
        message:
          'a definition is an object with code, category, status, retryable, message and owner',
        owner: undefined,
      },
    ];
  }
  const errorCode = isErrorCode(input.code) ? input.code : '*';
  const owner = isNonBlank(input.owner) ? input.owner : undefined;
  const findings: TaxonomyFinding[] = [];
  const finding = (code: TaxonomyCode, message: string): void => {
    findings.push({ code, errorCode, message, owner });
  };

  if (errorCode === '*') {
    finding(
      'TAXONOMY_CODE_INVALID',
      'code must be uppercase letters and digits in underscore-separated segments, starting with a letter',
    );
  }
  if (!isErrorCategory(input.category)) {
    finding('TAXONOMY_CATEGORY_UNKNOWN', `category must be one of ${ERROR_CATEGORIES.join(', ')}`);
  }
  if (!isErrorStatus(input.status)) {
    finding(
      'TAXONOMY_STATUS_UNSUPPORTED',
      `status must be one of ${ERROR_STATUSES.map(String).join(', ')}`,
    );
  }
  if (typeof input.retryable !== 'boolean') {
    finding('TAXONOMY_RETRYABLE_INVALID', 'retryable must be true or false');
  }
  if (!isNonBlank(input.message)) {
    finding('TAXONOMY_MESSAGE_EMPTY', 'message must be non-empty client-facing text');
  }
  if (owner === undefined) {
    finding('TAXONOMY_OWNER_MISSING', 'owner must name the requirement that introduces the code');
  }
  return findings;
}

/**
 * Declares a stable application error. Category, status, retryability, message and owner are all
 * explicit; nothing is inferred from the code text. Throws one `ErrorDefinitionError` listing
 * every problem. The result is frozen: the code behaves the same for every occurrence.
 */
export function defineError(input: ErrorDefinitionInput): ErrorDefinition {
  const findings = definitionFindings(input);
  if (findings.length > 0) throw new ErrorDefinitionError(findings);
  const definition: ErrorDefinition = {
    code: input.code,
    category: input.category,
    status: input.status,
    retryable: input.retryable,
    message: input.message,
    owner: input.owner,
    description: input.description,
  };
  return Object.freeze(definition);
}

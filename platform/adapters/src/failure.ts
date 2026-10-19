export type ProviderFailureKind = 'unavailable' | 'rejected' | 'outcome-unknown' | 'faulty';
export type ProviderCauseCategory =
  | 'timeout'
  | 'aborted'
  | 'thrown-error'
  | 'thrown-non-error'
  | 'classifier-failed'
  | 'invalid-response'
  | 'none';
export type ProviderFailureState =
  | { readonly kind: 'outcome-unknown'; readonly notApplied?: never }
  | { readonly kind: Exclude<ProviderFailureKind, 'outcome-unknown'>; readonly notApplied?: true };

const brands = new WeakSet<object>();
const kinds: readonly unknown[] = ['unavailable', 'rejected', 'outcome-unknown', 'faulty'];
const categories: readonly unknown[] = [
  'timeout',
  'aborted',
  'thrown-error',
  'thrown-non-error',
  'classifier-failed',
  'invalid-response',
  'none',
];

/** Labels must ALSO be static capability-owned constants; syntax cannot prove provenance. */
export function assertProviderLabel(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.length > 64 ||
    !/^[a-z][a-z0-9]*(?:[-.][a-z0-9]+)*$/.test(value)
  ) {
    throw new TypeError(
      'provider labels must be static lower-kebab or dotted tokens, at most 64 characters',
    );
  }
}

/** Copies only the two allowed fields. Safe access/thenable failures are programming errors. */
export function copyFailureState(value: unknown): ProviderFailureState {
  try {
    return readFailureState(value);
  } catch {
    throw new TypeError('invalid provider failure state');
  }
}

function readFailureState(value: unknown): ProviderFailureState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('invalid provider failure state');
  }
  const state = value as Record<string, unknown>;
  const then = state.then;
  const kind = state.kind;
  const notApplied = state.notApplied;
  if (
    then !== undefined ||
    !kinds.includes(kind) ||
    (notApplied !== undefined && notApplied !== true) ||
    (kind === 'outcome-unknown' && notApplied !== undefined)
  ) {
    throw new TypeError('invalid provider failure state');
  }
  const validated = kind as ProviderFailureKind;
  return validated === 'outcome-unknown'
    ? { kind: validated }
    : notApplied === true
      ? { kind: validated, notApplied: true }
      : { kind: validated };
}

/** Sanitized, immutable failure. No raw cause, vendor message, response or identifier is retained. */
export class ProviderFailure extends Error {
  readonly provider: string;
  readonly operation: string;
  readonly kind: ProviderFailureKind;
  readonly retryable: boolean;
  readonly notApplied: boolean;
  readonly causeCategory: ProviderCauseCategory;

  constructor(
    init: {
      readonly provider: string;
      readonly operation: string;
      readonly causeCategory?: ProviderCauseCategory;
    } & ProviderFailureState,
  ) {
    let state: ProviderFailureState;
    let provider: string;
    let operation: string;
    let causeCategory: ProviderCauseCategory;
    try {
      state = copyFailureState(init);
      provider = init.provider;
      operation = init.operation;
      assertProviderLabel(provider);
      assertProviderLabel(operation);
      causeCategory = init.causeCategory ?? 'none';
      if (!categories.includes(causeCategory)) throw new TypeError();
    } catch {
      throw new TypeError('invalid provider failure arguments');
    }
    super(`provider "${provider}" operation "${operation}" failed: ${state.kind}`);
    this.name = 'ProviderFailure';
    this.provider = provider;
    this.operation = operation;
    this.kind = state.kind;
    this.retryable = state.kind === 'unavailable';
    this.notApplied = state.notApplied === true;
    this.causeCategory = causeCategory;
    brands.add(this);
    Object.freeze(this);
  }
}

export function isProviderFailure(value: unknown): value is ProviderFailure {
  return typeof value === 'object' && value !== null && brands.has(value);
}

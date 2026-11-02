import type { RetentionOperation } from './operation.js';
import { DATA_CLASSIFICATIONS, type RetentionRegistry } from './registry.js';
import { isRetentionWindow } from './window.js';

/**
 * Why a registry or its bindings are refused (decision D2): codes only. A finding names the class by
 * its id, or by its position when the id itself is invalid, never by any other value.
 */
export const RETENTION_FINDING_CODES = Object.freeze([
  /** The id is not lower-case kebab-case of at most 64 characters. */
  'RETENTION_CLASS_ID_INVALID',
  /** Two classes share an id. */
  'RETENTION_CLASS_DUPLICATE',
  /** The status is neither `active` nor `deferred`. */
  'RETENTION_STATUS_INVALID',
  /** The owner or the table is blank. */
  'RETENTION_OWNER_MISSING',
  /** The classification is not one of Data Architecture section 9. */
  'RETENTION_CLASSIFICATION_INVALID',
  /** An active class without its deciding source and quoted words. */
  'RETENTION_SOURCE_MISSING',
  /** An active class without the export name of its operation. */
  'RETENTION_OPERATION_MISSING',
  /** An active class whose window is not a whole positive number of days or years. */
  'RETENTION_WINDOW_INVALID',
  /** A deferred class without its reason or its blocking decision. */
  'RETENTION_DEFERRED_REASON_MISSING',
  /** An active class that the deployable binds to no operation. */
  'RETENTION_OPERATION_UNBOUND',
  /** A binding for a deferred class or for no class at all. */
  'RETENTION_BINDING_UNKNOWN',
  /** The per-run batch limit is below the number of active classes, so a class could get no batch. */
  'RETENTION_BATCH_LIMIT_BELOW_CLASSES',
] as const);

export type RetentionFindingCode = (typeof RETENTION_FINDING_CODES)[number];

export interface RetentionFinding {
  readonly code: RetentionFindingCode;
  /** The class id; absent when the id itself is invalid. */
  readonly classId?: string;
  /** The class's position in the registry; absent for a binding of no class. */
  readonly index?: number;
}

/** Kebab-case and within the audit resource type (`[a-z][a-z0-9_-]*`, at most 64 characters). */
export const RETENTION_CLASS_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const MAX_RETENTION_CLASS_ID_LENGTH = 64;
const OPERATION_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

const text = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

export function isRetentionClassId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_RETENTION_CLASS_ID_LENGTH &&
    RETENTION_CLASS_ID_PATTERN.test(value)
  );
}

const finding = (code: RetentionFindingCode, classId: unknown, index?: number): RetentionFinding =>
  Object.freeze({
    code,
    ...(isRetentionClassId(classId) ? { classId } : {}),
    ...(index === undefined ? {} : { index }),
  });

/**
 * Every finding of a registry, in registry order, or none when it is valid. The worker refuses to
 * start on any finding and the contract suite holds the real registry to none. A `TypeError` when
 * `registry` is not an array.
 */
export function validateRetentionRegistry(
  registry: RetentionRegistry,
): readonly RetentionFinding[] {
  if (!Array.isArray(registry)) {
    throw new TypeError(
      'validateRetentionRegistry: registry must be an array of retention classes',
    );
  }
  const findings: RetentionFinding[] = [];
  const seen = new Set<string>();
  registry.forEach((candidate: unknown, index) => {
    const entry = (typeof candidate === 'object' && candidate !== null ? candidate : {}) as Record<
      string,
      unknown
    >;
    const id = entry.id;
    if (!isRetentionClassId(id)) {
      findings.push(finding('RETENTION_CLASS_ID_INVALID', undefined, index));
    } else if (seen.has(id)) {
      findings.push(finding('RETENTION_CLASS_DUPLICATE', id, index));
    } else {
      seen.add(id);
    }
    if (!text(entry.owner) || !text(entry.table)) {
      findings.push(finding('RETENTION_OWNER_MISSING', id, index));
    }
    if (!(DATA_CLASSIFICATIONS as readonly unknown[]).includes(entry.classification)) {
      findings.push(finding('RETENTION_CLASSIFICATION_INVALID', id, index));
    }
    if (entry.status === 'active') {
      if (!text(entry.source) || !text(entry.sourceText)) {
        findings.push(finding('RETENTION_SOURCE_MISSING', id, index));
      }
      if (typeof entry.operation !== 'string' || !OPERATION_NAME.test(entry.operation)) {
        findings.push(finding('RETENTION_OPERATION_MISSING', id, index));
      }
      if (!isRetentionWindow(entry.window)) {
        findings.push(finding('RETENTION_WINDOW_INVALID', id, index));
      }
    } else if (entry.status === 'deferred') {
      if (!text(entry.reason) || !text(entry.blockedBy)) {
        findings.push(finding('RETENTION_DEFERRED_REASON_MISSING', id, index));
      }
    } else {
      findings.push(finding('RETENTION_STATUS_INVALID', id, index));
    }
  });
  return Object.freeze(findings);
}

/** The operations a deployable binds, by class id. */
export type RetentionBindings = Readonly<Record<string, RetentionOperation>>;

const isOperation = (value: unknown): value is RetentionOperation =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Record<string, unknown>).expire === 'function' &&
  typeof (value as Record<string, unknown>).oldestOverdue === 'function';

/**
 * The findings of a deployable's bindings against a registry: every active class needs exactly one
 * operation (`RETENTION_OPERATION_UNBOUND`, also for a value that is not an operation), and nothing
 * is bound for a deferred or unknown class (`RETENTION_BINDING_UNKNOWN`), so a deferred class is
 * never run. Bindings in key order after the registry's classes.
 */
export function validateRetentionBindings(
  registry: RetentionRegistry,
  bindings: RetentionBindings,
): readonly RetentionFinding[] {
  const list: unknown = registry;
  if (!Array.isArray(list)) {
    throw new TypeError(
      'validateRetentionBindings: registry must be an array of retention classes',
    );
  }
  const candidate: unknown = bindings;
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) {
    throw new TypeError('validateRetentionBindings: bindings must be an object keyed by class id');
  }
  const findings: RetentionFinding[] = [];
  const active = new Map<string, number>();
  registry.forEach((entry, index) => {
    if (entry.status === 'active' && isRetentionClassId(entry.id)) active.set(entry.id, index);
  });
  for (const [id, index] of active) {
    if (!Object.hasOwn(bindings, id) || !isOperation(bindings[id])) {
      findings.push(finding('RETENTION_OPERATION_UNBOUND', id, index));
    }
  }
  for (const id of Object.keys(bindings).sort()) {
    if (!active.has(id)) {
      const index = registry.findIndex((entry) => entry.id === id);
      findings.push(finding('RETENTION_BINDING_UNKNOWN', id, index === -1 ? undefined : index));
    }
  }
  return Object.freeze(findings);
}

/**
 * The finding of a per-run batch limit below the number of active classes (decision D9): every
 * class must get at least one batch per run, so a backlog in one never starves another. No value is
 * named, only the code.
 */
export function validateRetentionBudget(
  registry: RetentionRegistry,
  maxBatchesPerRun: number,
): readonly RetentionFinding[] {
  const active = registry.filter((entry) => entry.status === 'active').length;
  return Object.freeze(
    Number.isSafeInteger(maxBatchesPerRun) && maxBatchesPerRun >= active
      ? []
      : [finding('RETENTION_BATCH_LIMIT_BELOW_CLASSES', undefined)],
  );
}

/** `CODE [class id]`, `CODE [#index]` or `CODE`: never a value. */
export function formatRetentionFinding(entry: RetentionFinding): string {
  if (entry.classId !== undefined) return `${entry.code} [${entry.classId}]`;
  if (entry.index !== undefined) return `${entry.code} [#${String(entry.index)}]`;
  return entry.code;
}

/**
 * Thrown when the expiry job is created over an invalid registry, bindings or batch budget; carries
 * every finding at once, like a `ConfigError`, so the worker prints them all and refuses to start.
 */
export class RetentionRegistryError extends Error {
  override readonly name = 'RetentionRegistryError';
  readonly findings: readonly RetentionFinding[];

  constructor(findings: readonly RetentionFinding[]) {
    const noun = findings.length === 1 ? 'finding' : 'findings';
    super(
      [
        `retention registry invalid (${String(findings.length)} ${noun})`,
        ...findings.map((entry) => `  ${formatRetentionFinding(entry)}`),
      ].join('\n'),
    );
    this.findings = Object.freeze(findings.map((entry) => Object.freeze({ ...entry })));
  }
}

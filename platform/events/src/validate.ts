/**
 * Event validation (FIX-EVT-001; Canonical Event Catalog section 25): a candidate event is valid
 * only when it is an envelope v1 instance of a REGISTERED `(event_type, event_version)` whose
 * metadata names its owner and schema and whose payload satisfies the registered payload schema.
 * Unregistered, PENDING and unknown-version events are invalid; a version is never reinterpreted
 * as another one. Issues carry a code, a JSON pointer and the failing keyword, never a value.
 */
import type { ValidateFunction } from 'ajv/dist/2020.js';

import type { EventEnvelope } from '@fixora/event-types';
import { AppError } from '@fixora/platform-errors';

import type { CatalogEntry } from './catalog.js';
import { EVENT_CONTRACT_VIOLATION } from './errors.js';
import type { RegistryEntry } from './registry.js';
import { isAsyncValidator, mapSchemaErrors, runValidator } from './schema.js';

/** Stable issue codes of `validateEvent`, in evaluation order. Result codes, not error codes. */
export const EVENT_ISSUE_CODES = Object.freeze([
  /** Not envelope v1: missing, mistyped, malformed or extra field, or not JSON data at all. */
  'EVENT_ENVELOPE_INVALID',
  /** `event_type` is not in the documentation catalog. */
  'EVENT_TYPE_UNREGISTERED',
  /** `event_type` is cataloged but has no registered payload contract (PENDING). */
  'EVENT_TYPE_PENDING',
  /** The type is registered, this `event_version` is not. */
  'EVENT_VERSION_UNSUPPORTED',
  /** `metadata.producer` is not the registry owner, or `metadata.schema` is not `<type>.v<version>`. */
  'EVENT_METADATA_MISMATCH',
  /** The payload fails the registered payload schema. */
  'EVENT_PAYLOAD_INVALID',
] as const);

export type EventIssueCode = (typeof EVENT_ISSUE_CODES)[number];

export interface EventIssue {
  readonly code: EventIssueCode;
  /** JSON pointer into the candidate event. */
  readonly path: string;
  /** The failing JSON Schema keyword, or `json`, `registry` or `const` for the checks made in code. */
  readonly keyword: string;
}

export type EventValidationResult =
  | { readonly ok: true; readonly event: EventEnvelope }
  | { readonly ok: false; readonly issues: readonly EventIssue[] };

/** REGISTERED: in the contracts registry. PENDING: cataloged only. UNREGISTERED: in neither. */
export type EventStatus = 'REGISTERED' | 'PENDING' | 'UNREGISTERED';

export interface EventContractsSummary {
  /** Identities in the documentation catalog. */
  readonly cataloged: number;
  /** Identities in the contracts registry. */
  readonly registered: number;
  /** Cataloged identities without a payload contract. */
  readonly pending: number;
}

/** A loaded, checked and frozen contract tree. The compiled validators stay private to it. */
export interface EventContracts {
  readonly catalog: readonly CatalogEntry[];
  readonly registered: readonly RegistryEntry[];
  readonly summary: EventContractsSummary;
  /** The derived registration status of one `(event_type, version)` identity. */
  statusOf(eventType: string, version: number): EventStatus;
}

export interface EventValidator {
  /** Pure and synchronous; never throws, whatever `candidate` is. */
  validateEvent(candidate: unknown): EventValidationResult;
}

interface ContractInternals {
  readonly envelope: ValidateFunction;
  /** Keyed by `<event_type>@<version>`. */
  readonly payloads: ReadonlyMap<string, ValidateFunction>;
  readonly registeredByKey: ReadonlyMap<string, RegistryEntry>;
  readonly registeredTypes: ReadonlySet<string>;
  readonly catalogTypes: ReadonlySet<string>;
}

const INTERNALS = new WeakMap<EventContracts, ContractInternals>();

const identityKey = (eventType: string, version: number): string =>
  `${eventType}@${String(version)}`;

export interface SealInput {
  readonly catalog: readonly CatalogEntry[];
  readonly registered: readonly {
    readonly entry: RegistryEntry;
    readonly payload: ValidateFunction;
  }[];
  readonly envelope: ValidateFunction;
}

/**
 * Freezes a checked tree into `EventContracts` and keeps its compiled validators in a private
 * table, so no caller can reach the evaluator, add a schema or swap a validator. Internal: only
 * the loader and the testing entry call it, after every rule passed. An asynchronous validator is
 * refused: `validateEvent` is synchronous.
 */
export function sealEventContracts(input: SealInput): EventContracts {
  if (
    isAsyncValidator(input.envelope) ||
    input.registered.some((item) => isAsyncValidator(item.payload))
  ) {
    throw new TypeError('sealEventContracts accepts synchronous validators only');
  }
  const catalog = Object.freeze([...input.catalog]);
  const registered = Object.freeze(input.registered.map((item) => item.entry));
  const catalogKeys = new Set(catalog.map((entry) => identityKey(entry.event_type, entry.version)));
  const registeredByKey = new Map(
    registered.map((entry) => [identityKey(entry.event_type, entry.version), entry] as const),
  );
  const internals: ContractInternals = {
    envelope: input.envelope,
    payloads: new Map(
      input.registered.map(
        (item) => [identityKey(item.entry.event_type, item.entry.version), item.payload] as const,
      ),
    ),
    registeredByKey,
    registeredTypes: new Set(registered.map((entry) => entry.event_type)),
    catalogTypes: new Set(catalog.map((entry) => entry.event_type)),
  };
  const contracts: EventContracts = Object.freeze({
    catalog,
    registered,
    summary: Object.freeze({
      cataloged: catalog.length,
      registered: registered.length,
      pending: catalog.filter(
        (entry) => !registeredByKey.has(identityKey(entry.event_type, entry.version)),
      ).length,
    }),
    statusOf(eventType: string, version: number): EventStatus {
      const key = identityKey(eventType, version);
      if (registeredByKey.has(key)) return 'REGISTERED';
      return catalogKeys.has(key) ? 'PENDING' : 'UNREGISTERED';
    },
  });
  INTERNALS.set(contracts, internals);
  return contracts;
}

const MAX_DEPTH = 64;

class NotJsonData extends Error {}

function escapePointer(segment: string): string {
  return segment.replaceAll('~', '~0').replaceAll('/', '~1');
}

/**
 * Copies `input` into fresh plain JSON data without invoking any getter, so a proxy, an accessor
 * or a hostile prototype cannot change what is validated or what is returned. Anything that is not
 * JSON data (functions, symbols, `undefined`, non-finite numbers, class instances, cycles, excessive
 * depth) fails with the pointer where it was found. `__proto__` keys stay own data properties.
 */
function copyJsonData(input: unknown): { ok: true; value: unknown } | { ok: false; path: string } {
  let at = '';
  const active = new Set<object>();
  const copy = (value: unknown, path: string, depth: number): unknown => {
    at = path;
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') {
      if (Number.isFinite(value)) return value;
      throw new NotJsonData();
    }
    if (typeof value !== 'object' || depth > MAX_DEPTH || active.has(value)) {
      throw new NotJsonData();
    }
    active.add(value);
    let out: unknown;
    if (Array.isArray(value)) {
      const items: unknown[] = [];
      const length = (Object.getOwnPropertyDescriptor(value, 'length')?.value ?? 0) as number;
      for (let index = 0; index < length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        const itemPath = `${path}/${String(index)}`;
        if (descriptor === undefined || !('value' in descriptor)) {
          at = itemPath;
          throw new NotJsonData();
        }
        items.push(copy(descriptor.value, itemPath, depth + 1));
      }
      out = items;
    } else {
      const prototype: unknown = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) throw new NotJsonData();
      const record: Record<string, unknown> = {};
      for (const key of Reflect.ownKeys(value)) {
        if (typeof key === 'symbol') throw new NotJsonData();
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (descriptor?.enumerable !== true) continue;
        const keyPath = `${path}/${escapePointer(key)}`;
        if (!('value' in descriptor) || descriptor.value === undefined) {
          at = keyPath;
          throw new NotJsonData();
        }
        Object.defineProperty(record, key, {
          value: copy(descriptor.value, keyPath, depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      out = record;
    }
    active.delete(value);
    return out;
  };
  try {
    return { ok: true, value: copy(input, '', 0) };
  } catch {
    return { ok: false, path: at };
  }
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

const fail = (issues: readonly EventIssue[]): EventValidationResult => ({
  ok: false,
  issues: Object.freeze(issues.map((issue) => Object.freeze({ ...issue }))),
});

/** Builds the validator of a loaded contract tree. */
export function createEventValidator(contracts: EventContracts): EventValidator {
  const internals = INTERNALS.get(contracts);
  if (internals === undefined) {
    throw new TypeError('createEventValidator needs contracts from loadEventContracts');
  }
  const validateEvent = (candidate: unknown): EventValidationResult => {
    const copied = copyJsonData(candidate);
    if (!copied.ok) {
      return fail([{ code: 'EVENT_ENVELOPE_INVALID', path: copied.path, keyword: 'json' }]);
    }
    if (!runValidator(internals.envelope, copied.value)) {
      const mapped = mapSchemaErrors(internals.envelope.errors);
      return fail(
        (mapped.length > 0 ? mapped : [{ path: '', keyword: 'schema' }]).map((issue) => ({
          code: 'EVENT_ENVELOPE_INVALID',
          ...issue,
        })),
      );
    }
    const event = copied.value as EventEnvelope;
    if (!internals.registeredTypes.has(event.event_type)) {
      const code = internals.catalogTypes.has(event.event_type)
        ? 'EVENT_TYPE_PENDING'
        : 'EVENT_TYPE_UNREGISTERED';
      return fail([{ code, path: '/event_type', keyword: 'registry' }]);
    }
    const key = identityKey(event.event_type, event.event_version);
    const entry = internals.registeredByKey.get(key);
    const payload = internals.payloads.get(key);
    if (entry === undefined || payload === undefined) {
      return fail([
        { code: 'EVENT_VERSION_UNSUPPORTED', path: '/event_version', keyword: 'registry' },
      ]);
    }
    const issues: EventIssue[] = [];
    if (event.metadata.producer !== entry.owner) {
      issues.push({
        code: 'EVENT_METADATA_MISMATCH',
        path: '/metadata/producer',
        keyword: 'const',
      });
    }
    if (event.metadata.schema !== `${entry.event_type}.v${String(entry.version)}`) {
      issues.push({ code: 'EVENT_METADATA_MISMATCH', path: '/metadata/schema', keyword: 'const' });
    }
    if (!runValidator(payload, event.payload)) {
      const mapped = mapSchemaErrors(payload.errors, '/payload');
      for (const issue of mapped.length > 0 ? mapped : [{ path: '/payload', keyword: 'schema' }]) {
        issues.push({ code: 'EVENT_PAYLOAD_INVALID', ...issue });
      }
    }
    if (issues.length > 0) return fail(issues);
    return { ok: true, event: deepFreeze(event) };
  };
  return Object.freeze({ validateEvent });
}

/**
 * Returns the validated event, or throws `EVENT_CONTRACT_VIOLATION`. The issues (codes, pointers
 * and keywords only) are kept on `cause` for the server-side log path; the public error body is
 * the definition's fixed message.
 */
export function assertValidEvent(validator: EventValidator, candidate: unknown): EventEnvelope {
  const result = validator.validateEvent(candidate);
  if (result.ok) return result.event;
  throw new AppError(EVENT_CONTRACT_VIOLATION, {
    cause: Object.freeze({ issues: result.issues }),
  });
}

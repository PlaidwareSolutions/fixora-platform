import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import { POLICY_CONTEXT_INVALID } from '../errors/risk-errors.js';
import { isUuid } from './identifiers.js';

/**
 * The policy-context schema of a declared policy (ADR-0010 PE-25; FIX-RISK-002 decision D14): a
 * closed subset of JSON Schema, checked here without a schema library (the domain may import none,
 * and `ajv` stays behind `@fixora/platform-events`). Each declared policy commits one under
 * `contracts/schemas/policy-context/<policy-name>.schema.json`; `EvaluatePolicy` rejects a context
 * that does not match it before the source is asked.
 *
 * The allowed shape: an object schema `{ type: 'object', additionalProperties: false, properties,
 * required }` whose every property is one of
 *
 * - an identifier: `{ type: 'string', format: 'uuid' }`;
 * - an enumerated value: `{ type: 'string', enum: [...] }` or `{ type: 'string', const }`;
 * - a number: `{ type: 'number' | 'integer' }` with optional `minimum`, `maximum`,
 *   `exclusiveMinimum` and `exclusiveMaximum`;
 * - a boolean: `{ type: 'boolean' }`;
 * - a date: `{ type: 'string', format: 'date' | 'date-time' }`;
 * - a list: `{ type: 'array', items }` whose `items` is one of the kinds above or a nested object,
 *   with optional `minItems`, `maxItems` and `uniqueItems`;
 * - a nested object of the same shape.
 *
 * The annotations `title` and `description` are allowed anywhere, and `$schema` and `$id` at the
 * root; any other keyword is refused, as is any other string (free text). A property name made of
 * a personal-data token, compared case-insensitively after splitting camel, snake and kebab case,
 * is refused: exactly PE-25's list `name`, `email`, `phone` and `address` (free text is refused by
 * the kinds). This decides no privacy classification; widening the subset is a reviewed change to
 * D14 with fixtures, still bounded by PE-25.
 */

/** PE-25's personal-data tokens; a property name holding one is refused. */
export const PERSONAL_DATA_TOKENS = Object.freeze(['name', 'email', 'phone', 'address'] as const);

/** Why a context is refused; the closed set of `POLICY_CONTEXT_INVALID` `details.violation`. */
export const POLICY_CONTEXT_VIOLATIONS = Object.freeze([
  'not-object',
  'unknown-property',
  'missing-property',
  'wrong-type',
  'not-in-enum',
  'malformed-identifier',
  'malformed-date',
  'out-of-bounds',
] as const);

export type PolicyContextViolation = (typeof POLICY_CONTEXT_VIOLATIONS)[number];

type PropertySchema =
  | { readonly kind: 'identifier' }
  | { readonly kind: 'enum'; readonly values: readonly string[] }
  | {
      readonly kind: 'number';
      readonly integer: boolean;
      readonly minimum?: number;
      readonly maximum?: number;
      readonly exclusiveMinimum?: number;
      readonly exclusiveMaximum?: number;
    }
  | { readonly kind: 'boolean' }
  | { readonly kind: 'date'; readonly withTime: boolean }
  | {
      readonly kind: 'array';
      readonly items: PropertySchema;
      readonly minItems?: number;
      readonly maxItems?: number;
      readonly uniqueItems: boolean;
    }
  | ObjectSchema;

interface ObjectSchema {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, PropertySchema>;
  readonly required: ReadonlySet<string>;
}

/** A schema that passed `readPolicyContextSchema`: the committed JSON and its checked reading. */
export interface PolicyContextSchema {
  /** The schema as committed, deeply frozen. */
  readonly json: Readonly<Record<string, unknown>>;
}

const readings = new WeakMap<PolicyContextSchema, ObjectSchema>();

const ANNOTATIONS = ['title', 'description'];
const ROOT_ANNOTATIONS = ['$schema', '$id', ...ANNOTATIONS];
const PROPERTY_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const MAX_DEPTH = 6;
const MAX_ENUM = 256;

function tokensOf(name: string): readonly string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_-]+/)
    .filter((token) => token !== '')
    .map((token) => token.toLowerCase());
}

/** True when the property name holds a PE-25 personal-data token (`firstName`, `home_address`). */
export function isPersonalDataName(name: string): boolean {
  const tokens = tokensOf(name);
  return PERSONAL_DATA_TOKENS.some((token) => tokens.includes(token));
}

class SchemaReader {
  readonly faults: string[] = [];

  fault(at: string, rule: string): void {
    this.faults.push(`${at === '' ? '(root)' : at}: ${rule}`);
  }

  keys(value: Record<string, unknown>, at: string, allowed: readonly string[]): boolean {
    const extra = Object.keys(value).filter((key) => !allowed.includes(key));
    for (const key of extra) this.fault(at, `keyword "${key}" is outside the allowed subset`);
    return extra.length === 0;
  }

  annotations(value: Record<string, unknown>, at: string): void {
    for (const key of ANNOTATIONS) {
      if (key in value && typeof value[key] !== 'string') this.fault(at, `${key} must be text`);
    }
  }

  bound(value: Record<string, unknown>, key: string, at: string): number | undefined {
    const bound: unknown = value[key];
    if (bound === undefined) return undefined;
    if (typeof bound !== 'number' || !Number.isFinite(bound)) {
      this.fault(at, `${key} must be a finite number`);
      return undefined;
    }
    return bound;
  }

  count(value: Record<string, unknown>, key: string, at: string): number | undefined {
    const bound: unknown = value[key];
    if (bound === undefined) return undefined;
    if (typeof bound !== 'number' || !Number.isSafeInteger(bound) || bound < 0) {
      this.fault(at, `${key} must be a non-negative integer`);
      return undefined;
    }
    return bound;
  }

  object(value: Record<string, unknown>, at: string, depth: number, root: boolean) {
    if (depth > MAX_DEPTH) {
      this.fault(at, `nests deeper than ${String(MAX_DEPTH)} objects`);
      return undefined;
    }
    const allowed = [
      'type',
      'additionalProperties',
      'properties',
      'required',
      ...(root ? ROOT_ANNOTATIONS : ANNOTATIONS),
    ];
    this.keys(value, at, allowed);
    this.annotations(value, at);
    if (root) {
      for (const key of ['$schema', '$id']) {
        if (key in value && typeof value[key] !== 'string') this.fault(at, `${key} must be text`);
      }
    }
    if (value.additionalProperties !== false) {
      this.fault(at, 'an object schema must set additionalProperties: false');
    }
    const properties: unknown = value.properties;
    const required: unknown = value.required;
    if (!isRecord(properties) || Array.isArray(properties)) {
      this.fault(at, 'an object schema must have a properties object');
      return undefined;
    }
    if (
      !Array.isArray(required) ||
      !required.every((item): item is string => typeof item === 'string') ||
      new Set(required).size !== required.length
    ) {
      this.fault(at, 'an object schema must have a required list of distinct names');
      return undefined;
    }
    const read = new Map<string, PropertySchema>();
    for (const [name, property] of Object.entries(properties)) {
      const path = `${at}/properties/${name}`;
      if (!PROPERTY_NAME.test(name)) {
        this.fault(path, 'a property name must be a letter then letters, digits, _ or -');
        continue;
      }
      if (isPersonalDataName(name)) {
        this.fault(path, 'a property name may not hold a personal-data token (ADR-0010 PE-25)');
        continue;
      }
      const schema = this.property(property, path, depth);
      if (schema !== undefined) read.set(name, schema);
    }
    for (const name of required) {
      if (!(name in properties)) this.fault(at, `required names "${name}", which is no property`);
    }
    return Object.freeze({
      kind: 'object' as const,
      properties: read,
      required: new Set(required),
    });
  }

  property(value: unknown, at: string, depth: number): PropertySchema | undefined {
    if (!isRecord(value) || Array.isArray(value)) {
      this.fault(at, 'must be a schema object');
      return undefined;
    }
    this.annotations(value, at);
    switch (value.type) {
      case 'object':
        return this.object(value, at, depth + 1, false);
      case 'boolean':
        return this.keys(value, at, ['type', ...ANNOTATIONS])
          ? Object.freeze({ kind: 'boolean' as const })
          : undefined;
      case 'number':
      case 'integer': {
        const ok = this.keys(value, at, [
          'type',
          'minimum',
          'maximum',
          'exclusiveMinimum',
          'exclusiveMaximum',
          ...ANNOTATIONS,
        ]);
        const bounds: Record<string, number> = {};
        for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']) {
          const bound = this.bound(value, key, at);
          if (bound !== undefined) bounds[key] = bound;
        }
        return ok
          ? Object.freeze({ kind: 'number' as const, integer: value.type === 'integer', ...bounds })
          : undefined;
      }
      case 'string':
        return this.string(value, at);
      case 'array': {
        const ok = this.keys(value, at, [
          'type',
          'items',
          'minItems',
          'maxItems',
          'uniqueItems',
          ...ANNOTATIONS,
        ]);
        if (isRecord(value.items) && value.items.type === 'array') {
          this.fault(at, 'items may not be a list');
          return undefined;
        }
        const items = this.property(value.items, `${at}/items`, depth);
        const minItems = this.count(value, 'minItems', at);
        const maxItems = this.count(value, 'maxItems', at);
        if (value.uniqueItems !== undefined && typeof value.uniqueItems !== 'boolean') {
          this.fault(at, 'uniqueItems must be a boolean');
        }
        if (!ok || items === undefined) return undefined;
        return Object.freeze({
          kind: 'array' as const,
          items,
          ...(minItems === undefined ? {} : { minItems }),
          ...(maxItems === undefined ? {} : { maxItems }),
          uniqueItems: value.uniqueItems === true,
        });
      }
      default: {
        this.fault(at, 'type must be one of object, boolean, number, integer, string or array');
        return undefined;
      }
    }
  }

  string(value: Record<string, unknown>, at: string): PropertySchema | undefined {
    if ('format' in value) {
      if (!this.keys(value, at, ['type', 'format', ...ANNOTATIONS])) return undefined;
      if (value.format === 'uuid') return Object.freeze({ kind: 'identifier' as const });
      if (value.format === 'date' || value.format === 'date-time') {
        return Object.freeze({ kind: 'date' as const, withTime: value.format === 'date-time' });
      }
      this.fault(at, 'a string format must be uuid, date or date-time');
      return undefined;
    }
    if ('enum' in value || 'const' in value) {
      if (!this.keys(value, at, ['type', 'enum', 'const', ...ANNOTATIONS])) return undefined;
      if ('enum' in value && 'const' in value) {
        this.fault(at, 'use enum or const, not both');
        return undefined;
      }
      const values: unknown = 'const' in value ? [value.const] : value.enum;
      if (
        !Array.isArray(values) ||
        values.length === 0 ||
        values.length > MAX_ENUM ||
        !values.every((item) => typeof item === 'string' && item !== '') ||
        new Set(values).size !== values.length
      ) {
        this.fault(at, `an enumeration must list 1 to ${String(MAX_ENUM)} distinct texts`);
        return undefined;
      }
      return Object.freeze({
        kind: 'enum' as const,
        values: Object.freeze([...(values as string[])]),
      });
    }
    this.fault(
      at,
      'a string must be an identifier (format uuid), a date (format date or date-time) or enumerated (enum or const); free text is refused (ADR-0010 PE-25)',
    );
    return undefined;
  }
}

function deepFrozen(value: unknown): unknown {
  if (Array.isArray(value)) return Object.freeze(value.map(deepFrozen));
  if (isRecord(value)) {
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) copy[key] = deepFrozen(item);
    return Object.freeze(copy);
  }
  return value;
}

/**
 * Every way `json` departs from the allowed shape, as `<JSON pointer>: <rule>` lines (schema text
 * is committed code, never a caller's value); an empty list when it has the allowed shape. The
 * PE-25 contract test reports these for every committed schema.
 */
export function policyContextSchemaFaults(json: unknown): readonly string[] {
  const reader = new SchemaReader();
  if (!isRecord(json) || Array.isArray(json) || json.type !== 'object') {
    reader.fault('', 'a policy-context schema must be an object schema (type: object)');
  } else {
    reader.object(json, '', 0, true);
  }
  return Object.freeze([...reader.faults]);
}

/**
 * Reads a committed policy-context schema, or throws a `TypeError` listing its faults: the D7
 * intake calls it at startup, so a deployable whose declared schema leaves the subset never starts.
 */
export function readPolicyContextSchema(json: unknown): PolicyContextSchema {
  const reader = new SchemaReader();
  let reading: ObjectSchema | undefined;
  if (isRecord(json) && !Array.isArray(json) && json.type === 'object') {
    reading = reader.object(json, '', 0, true);
  } else {
    reader.fault('', 'a policy-context schema must be an object schema (type: object)');
  }
  if (reader.faults.length > 0 || reading === undefined) {
    throw new TypeError(
      `readPolicyContextSchema: the schema leaves the ADR-0010 PE-25 subset: ${reader.faults.join('; ')}`,
    );
  }
  const schema: PolicyContextSchema = Object.freeze({
    json: deepFrozen(json) as Readonly<Record<string, unknown>>,
  });
  readings.set(schema, reading);
  return schema;
}

/** True for a schema `readPolicyContextSchema` returned. */
export function isPolicyContextSchema(value: unknown): value is PolicyContextSchema {
  return isRecord(value) && readings.has(value as unknown as PolicyContextSchema);
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/i;

function isCalendarDate(year: string, month: string, day: string): boolean {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return (
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day)
  );
}

function isDate(value: string, withTime: boolean): boolean {
  const match = (withTime ? DATE_TIME : DATE).exec(value);
  if (match === null) return false;
  const [, year = '', month = '', day = '', hour = '0', minute = '0', second = '0'] = match;
  if (!isCalendarDate(year, month, day)) return false;
  return Number(hour) <= 23 && Number(minute) <= 59 && Number(second) <= 59;
}

/** A JSON text with object keys sorted, so equal items compare equal whatever their key order. */
function canonicalText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalText).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalText(value[key])}`)
      .join(',')}}`;
  }
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? JSON.stringify(value)
    : 'null';
}

function violation(kind: PolicyContextViolation): AppError {
  return new AppError(POLICY_CONTEXT_INVALID, { details: { violation: kind } });
}

function checkScalar(schema: PropertySchema, value: unknown): PolicyContextViolation | undefined {
  switch (schema.kind) {
    case 'identifier':
      if (typeof value !== 'string') return 'wrong-type';
      return isUuid(value) ? undefined : 'malformed-identifier';
    case 'enum':
      if (typeof value !== 'string') return 'wrong-type';
      return schema.values.includes(value) ? undefined : 'not-in-enum';
    case 'boolean':
      return typeof value === 'boolean' ? undefined : 'wrong-type';
    case 'date':
      if (typeof value !== 'string') return 'wrong-type';
      return isDate(value, schema.withTime) ? undefined : 'malformed-date';
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'wrong-type';
      if (schema.integer && !Number.isSafeInteger(value)) return 'wrong-type';
      const outside =
        (schema.minimum !== undefined && value < schema.minimum) ||
        (schema.maximum !== undefined && value > schema.maximum) ||
        (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) ||
        (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum);
      return outside ? 'out-of-bounds' : undefined;
    }
    case 'array': {
      if (!Array.isArray(value)) return 'wrong-type';
      if (
        (schema.minItems !== undefined && value.length < schema.minItems) ||
        (schema.maxItems !== undefined && value.length > schema.maxItems)
      ) {
        return 'out-of-bounds';
      }
      for (const item of value as unknown[]) {
        const found = checkValue(schema.items, item);
        if (found !== undefined) return found;
      }
      if (schema.uniqueItems) {
        const seen = new Set((value as unknown[]).map(canonicalText));
        if (seen.size !== value.length) return 'out-of-bounds';
      }
      return undefined;
    }
    case 'object':
      return checkObject(schema, value);
  }
}

function checkValue(schema: PropertySchema, value: unknown): PolicyContextViolation | undefined {
  if (schema.kind === 'object' && (!isRecord(value) || Array.isArray(value))) return 'wrong-type';
  return checkScalar(schema, value);
}

function checkObject(schema: ObjectSchema, value: unknown): PolicyContextViolation | undefined {
  if (!isRecord(value) || Array.isArray(value)) return 'not-object';
  const names = Object.keys(value);
  if (names.some((name) => !schema.properties.has(name))) return 'unknown-property';
  for (const name of schema.required) {
    if (!Object.hasOwn(value, name) || value[name] === undefined) return 'missing-property';
  }
  for (const [name, property] of schema.properties) {
    // Own properties only: `in` would see Object.prototype members (`constructor`, `toString`).
    if (!Object.hasOwn(value, name)) continue;
    const found = checkValue(property, value[name]);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * Checks an evaluation context against a read schema and returns nothing, or throws
 * `POLICY_CONTEXT_INVALID` with `details.violation` from the closed set, naming no property and no
 * value. The first violation in a fixed order is reported: the context is not an object, an
 * unknown property, a missing required property, then each present property in the schema's
 * declaration order. A schema that `readPolicyContextSchema` did not return is a `TypeError`.
 */
export function checkPolicyContext(schema: PolicyContextSchema, context: unknown): void {
  const reading = isRecord(schema) ? readings.get(schema) : undefined;
  if (reading === undefined) {
    throw new TypeError('checkPolicyContext: schema must come from readPolicyContextSchema');
  }
  const found = checkObject(reading, context);
  if (found !== undefined) throw violation(found);
}

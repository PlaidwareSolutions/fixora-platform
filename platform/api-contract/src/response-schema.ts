import { isRecord } from '@fixora/shared-types';

import { parseRef } from './rules.js';

/**
 * The response-schema checker of the contract tests (FIX-ID-002 decision D13): does a response body
 * an integration suite received match the schema the OpenAPI document declares for its operation
 * and status? An in-house checker of exactly the JSON Schema keywords the Fixora contract uses, so
 * no validator dependency enters the API's tests (ajv stays inside `platform/events`, FIX-EVT-001
 * D2). It **refuses** any keyword it does not implement, so no schema is ever checked more weakly
 * than it is written; a document that starts using a new keyword fails here until the checker
 * implements it.
 *
 * Implemented assertions: `type` (a name or a list of names; `integer` is a whole number), `enum`,
 * `const`, `required`, `properties`, `additionalProperties` (`false`, `true` or a schema), `items`,
 * `$ref` (local `#/components/schemas/...`), `format` (`uuid`, `date-time`, `uri`), `pattern`,
 * `minimum`, `maximum`, `minLength`, `maxLength`, `minItems`, `maxItems`, `uniqueItems`. Annotations that assert
 * nothing are accepted: `description`, `title`, `examples`, `deprecated`.
 */

const ANNOTATIONS: ReadonlySet<string> = new Set([
  'description',
  'title',
  'examples',
  'deprecated',
]);
const ASSERTIONS: ReadonlySet<string> = new Set([
  'type',
  'enum',
  'const',
  'required',
  'properties',
  'additionalProperties',
  'items',
  '$ref',
  'format',
  'pattern',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'uniqueItems',
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** RFC 3339 `date-time`: a full date, `T`, a time with optional fraction, and an offset or `Z`. */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const FORMATS: Readonly<Record<string, (value: string) => boolean>> = Object.freeze({
  uuid: (value) => UUID.test(value),
  'date-time': (value) => DATE_TIME.test(value) && !Number.isNaN(Date.parse(value)),
  // FIX-FUL-007 review m4: an absolute URI (the brief's signed read links), parsed as the URL standard does
  uri: (value) => URL.canParse(value),
});

/** A mismatch between a body and its declared schema, naming the JSON pointer at fault. */
export class ResponseSchemaMismatch extends Error {
  constructor(
    readonly pointer: string,
    reason: string,
  ) {
    super(`response ${pointer === '' ? '(root)' : pointer}: ${reason}`);
    this.name = 'ResponseSchemaMismatch';
  }
}

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function matchesType(value: unknown, name: string): boolean {
  const actual = typeOf(value);
  if (name === 'number') return actual === 'number' || actual === 'integer';
  return actual === name;
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function pointer(base: string, key: string | number): string {
  return `${base}/${String(key).replace(/~/g, '~0').replace(/\//g, '~1')}`;
}

interface Context {
  readonly document: Record<string, unknown>;
}

function resolveSchemaRef(context: Context, ref: string): unknown {
  const parsed = parseRef(ref);
  const components = isRecord(context.document.components) ? context.document.components : {};
  const kind = parsed === undefined ? undefined : components[parsed.kind];
  if (parsed?.kind !== 'schemas' || !isRecord(kind)) {
    throw new TypeError(`assertResponseMatchesSchema: unsupported reference ${ref}`);
  }
  const schema = kind[parsed.name];
  if (schema === undefined) {
    throw new TypeError(`assertResponseMatchesSchema: unresolved reference ${ref}`);
  }
  return schema;
}

function check(context: Context, schema: unknown, value: unknown, at: string): void {
  if (schema === true) return;
  if (!isRecord(schema)) {
    throw new TypeError(
      `assertResponseMatchesSchema: the schema at ${at || '(root)'} is not a mapping`,
    );
  }
  for (const key of Object.keys(schema)) {
    if (!ASSERTIONS.has(key) && !ANNOTATIONS.has(key)) {
      throw new TypeError(
        `assertResponseMatchesSchema: the keyword "${key}" at ${at || '(root)'} is not implemented, so it is refused rather than ignored`,
      );
    }
  }
  if (typeof schema.$ref === 'string') {
    check(context, resolveSchemaRef(context, schema.$ref), value, at);
  }
  if (schema.type !== undefined) {
    const names = Array.isArray(schema.type) ? (schema.type as unknown[]) : [schema.type];
    if (!names.some((name) => typeof name === 'string' && matchesType(value, name))) {
      throw new ResponseSchemaMismatch(
        at,
        `expected type ${names.join(' or ')}, got ${typeOf(value)}`,
      );
    }
  }
  if (schema.const !== undefined && !same(schema.const, value)) {
    throw new ResponseSchemaMismatch(at, 'does not equal the declared const');
  }
  if (
    Array.isArray(schema.enum) &&
    !(schema.enum as unknown[]).some((entry) => same(entry, value))
  ) {
    throw new ResponseSchemaMismatch(at, 'is not one of the declared enum values');
  }
  if (typeof value === 'string') checkString(schema, value, at);
  if (typeof value === 'number') checkNumber(schema, value, at);
  if (Array.isArray(value)) checkArray(context, schema, value, at);
  else if (isRecord(value)) checkObject(context, schema, value, at);
}

function checkString(schema: Record<string, unknown>, value: string, at: string): void {
  if (typeof schema.format === 'string') {
    const format = FORMATS[schema.format];
    if (format === undefined) {
      throw new TypeError(
        `assertResponseMatchesSchema: the format "${schema.format}" at ${at || '(root)'} is not implemented`,
      );
    }
    if (!format(value)) throw new ResponseSchemaMismatch(at, `is not a ${schema.format}`);
  }
  if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern, 'u').test(value)) {
    throw new ResponseSchemaMismatch(at, 'does not match the declared pattern');
  }
  // JSON Schema counts code points, not UTF-16 units
  const length = Array.from(value).length;
  if (typeof schema.minLength === 'number' && length < schema.minLength) {
    throw new ResponseSchemaMismatch(at, `is shorter than ${String(schema.minLength)}`);
  }
  if (typeof schema.maxLength === 'number' && length > schema.maxLength) {
    throw new ResponseSchemaMismatch(at, `is longer than ${String(schema.maxLength)}`);
  }
}

function checkNumber(schema: Record<string, unknown>, value: number, at: string): void {
  if (typeof schema.minimum === 'number' && value < schema.minimum) {
    throw new ResponseSchemaMismatch(at, `is below the minimum ${String(schema.minimum)}`);
  }
  if (typeof schema.maximum === 'number' && value > schema.maximum) {
    throw new ResponseSchemaMismatch(at, `is above the maximum ${String(schema.maximum)}`);
  }
}

function checkArray(
  context: Context,
  schema: Record<string, unknown>,
  value: readonly unknown[],
  at: string,
): void {
  if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
    throw new ResponseSchemaMismatch(at, `has fewer than ${String(schema.minItems)} items`);
  }
  if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
    throw new ResponseSchemaMismatch(at, `has more than ${String(schema.maxItems)} items`);
  }
  // FIX-FUL-007 review m5: items compared as their JSON (the contract's items are scalars or plain data)
  if (
    schema.uniqueItems === true &&
    new Set(value.map((item) => JSON.stringify(item))).size !== value.length
  ) {
    throw new ResponseSchemaMismatch(at, 'repeats an item');
  }
  if (schema.items !== undefined) {
    value.forEach((item, index) => {
      check(context, schema.items, item, pointer(at, index));
    });
  }
}

function checkObject(
  context: Context,
  schema: Record<string, unknown>,
  value: Record<string, unknown>,
  at: string,
): void {
  if (Array.isArray(schema.required)) {
    for (const name of schema.required as unknown[]) {
      if (typeof name === 'string' && !(name in value)) {
        throw new ResponseSchemaMismatch(pointer(at, name), 'is required and missing');
      }
    }
  }
  const properties = isRecord(schema.properties) ? schema.properties : {};
  for (const [name, property] of Object.entries(value)) {
    const declared = properties[name];
    if (declared !== undefined) {
      check(context, declared, property, pointer(at, name));
    } else if (schema.additionalProperties === false) {
      throw new ResponseSchemaMismatch(pointer(at, name), 'is not a declared property');
    } else if (isRecord(schema.additionalProperties)) {
      check(context, schema.additionalProperties, property, pointer(at, name));
    }
  }
}

/** The JSON schema of an operation's response for a status, `$ref` responses followed. */
function responseSchema(
  document: Record<string, unknown>,
  operationId: string,
  status: number,
): unknown {
  const paths = isRecord(document.paths) ? document.paths : {};
  for (const item of Object.values(paths)) {
    if (!isRecord(item)) continue;
    for (const operation of Object.values(item)) {
      if (!isRecord(operation) || operation.operationId !== operationId) continue;
      const responses = isRecord(operation.responses) ? operation.responses : {};
      let response: unknown = responses[String(status)];
      if (response === undefined) {
        throw new ResponseSchemaMismatch(
          '',
          `operation ${operationId} declares no ${String(status)} response`,
        );
      }
      if (isRecord(response) && typeof response.$ref === 'string') {
        const ref = parseRef(response.$ref);
        const components = isRecord(document.components) ? document.components : {};
        const kind = ref === undefined ? undefined : components[ref.kind];
        response = ref !== undefined && isRecord(kind) ? kind[ref.name] : undefined;
      }
      const content = isRecord(response) && isRecord(response.content) ? response.content : {};
      const media = content['application/json'];
      if (!isRecord(media) || media.schema === undefined) {
        throw new TypeError(
          `assertResponseMatchesSchema: ${operationId} ${String(status)} has no application/json schema`,
        );
      }
      return media.schema;
    }
  }
  throw new TypeError(`assertResponseMatchesSchema: the contract has no operation ${operationId}`);
}

/**
 * Throws a `ResponseSchemaMismatch` naming the JSON pointer at fault when `body` (the parsed JSON
 * of a response, envelope included) does not match the schema `contract` declares for
 * `operationId` and `status`, or when the operation declares no such status. Throws a `TypeError`
 * when the operation, its JSON schema or a reference is missing, or when the schema uses a keyword
 * or a format the checker does not implement. `contract` is the parsed document, or the loaded
 * contract (`loadApiContract`) whose `document` it reads.
 */
export function assertResponseMatchesSchema(
  contract: unknown,
  operationId: string,
  status: number,
  body: unknown,
): void {
  const document =
    isRecord(contract) && isRecord(contract.document) && 'operations' in contract
      ? contract.document
      : contract;
  if (!isRecord(document)) {
    throw new TypeError(
      'assertResponseMatchesSchema: contract must be the parsed OpenAPI document',
    );
  }
  check({ document }, responseSchema(document, operationId, status), body, '');
}

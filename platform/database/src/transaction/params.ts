import { SecretValue } from '@fixora/platform-config';

/**
 * Query parameters (FIX-DATA-003 approved decision S-8 as amended). A parameter is always bound,
 * never interpolated. The public value set is closed and free of Node-only types so that a domain
 * built on the browser-safe library preset can type-import it: scalars, `Date`, binary as
 * `Uint8Array`, `null`, arrays of those (a PostgreSQL array), and JSON through the one explicit
 * mechanism below. Arbitrary objects are refused, a `SecretValue` is refused anywhere, and
 * `undefined` is refused (use `null`). Every refusal is a `TypeError` whose message names the
 * position and the kind of value, never the value.
 */

/** A JSON-compatible value: what `jsonParam` accepts. Structurally the `JsonValue` of shared-types. */
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/**
 * A JSON parameter, produced only by `jsonParam`: the value already serialised, bound as text and
 * read by PostgreSQL as `json` or `jsonb` wherever the statement's context requires it (a `jsonb`
 * column, or an explicit `$1::jsonb` cast where the context does not fix the type). The class is
 * exported as a type only; its private field makes the type nominal, so nothing else satisfies it.
 */
class JsonParamValue {
  readonly #text: string;

  constructor(text: string) {
    this.#text = text;
  }

  /** The serialised JSON text; internal, read by the parameter preparation only. */
  get text(): string {
    return this.#text;
  }
}

export type { JsonParamValue as JsonParam };

export type QueryParam =
  | string
  | number
  | bigint
  | boolean
  | null
  | Date
  | Uint8Array
  | JsonParamValue
  | readonly QueryParam[];

function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function kindOf(value: unknown): string {
  if (value === null) return 'null';
  if (value instanceof SecretValue) return 'a SecretValue';
  if (Array.isArray(value)) return 'an array';
  if (value instanceof Date) return 'a Date';
  if (typeof value === 'object') return isPlainObject(value) ? 'an object' : 'a non-plain object';
  return typeof value === 'number' && !Number.isFinite(value)
    ? 'a non-finite number'
    : typeof value;
}

/**
 * Checks `value` is JSON-compatible: finite numbers, strings, booleans, `null`, arrays and plain
 * objects of those, with no `undefined`, `bigint`, symbol, function, `Date`, class instance,
 * `SecretValue` or cycle. Throws a `TypeError` naming the path and kind, never the value.
 */
function assertJsonValue(value: unknown, path: string, seen: Set<object>): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return;
    throw new TypeError(`jsonParam: ${path} is a non-finite number, which is not a JSON value`);
  }
  if (value instanceof SecretValue) {
    throw new TypeError(
      `jsonParam: ${path} is a SecretValue; a secret is never a JSON parameter, reveal it deliberately`,
    );
  }
  if (typeof value !== 'object') {
    throw new TypeError(`jsonParam: ${path} is ${kindOf(value)}, which is not a JSON value`);
  }
  if (seen.has(value)) throw new TypeError(`jsonParam: ${path} closes a cycle`);
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item: unknown, index) => {
      assertJsonValue(item, `${path}[${String(index)}]`, seen);
    });
  } else {
    if (!isPlainObject(value)) {
      throw new TypeError(`jsonParam: ${path} is ${kindOf(value)}, which is not a JSON value`);
    }
    for (const [key, item] of Object.entries(value)) {
      assertJsonValue(item, `${path}.${key}`, seen);
    }
  }
  seen.delete(value);
}

/**
 * The one explicit JSON parameter mechanism: validates that `value` is JSON-compatible and
 * serialises it once, here, so no caller ever casts. `jsonParam(null)` is the JSON `null`.
 */
export function jsonParam(value: JsonValue): JsonParamValue {
  assertJsonValue(value, '$', new Set());
  return new JsonParamValue(JSON.stringify(value));
}

export function isJsonParam(value: unknown): value is JsonParamValue {
  return value instanceof JsonParamValue;
}

function prepareOne(value: unknown, path: string): unknown {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
    case 'number':
    case 'bigint':
    case 'boolean':
      return value;
    case 'object':
      break;
    default:
      throw new TypeError(
        `query: parameter ${path} is ${kindOf(value)}; use null for an absent value`,
      );
  }
  if (value instanceof SecretValue) {
    throw new TypeError(
      `query: parameter ${path} is a SecretValue; a secret is never a query parameter, reveal it deliberately`,
    );
  }
  if (isJsonParam(value)) return value.text;
  if (value instanceof Date || value instanceof Uint8Array) return value;
  if (Array.isArray(value)) {
    return value.map((item: unknown, index) => prepareOne(item, `${path}[${String(index)}]`));
  }
  throw new TypeError(
    `query: parameter ${path} is ${kindOf(value)}; objects are not query parameters, use jsonParam() for JSON`,
  );
}

/**
 * Validates and converts the public parameters into what the driver seam accepts: `JsonParam`
 * becomes its text, arrays are converted element by element, everything else passes unchanged.
 */
export function prepareParams(params: unknown): readonly unknown[] | undefined {
  if (params === undefined) return undefined;
  if (!Array.isArray(params)) throw new TypeError('query: params must be an array of parameters');
  return params.map((value: unknown, index) => prepareOne(value, `$${String(index + 1)}`));
}

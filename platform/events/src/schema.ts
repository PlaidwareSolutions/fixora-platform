/**
 * The JSON Schema evaluator (FIX-EVT-001, founder decision D4): Ajv 8.20.0, JSON Schema 2020-12,
 * strict. This is the only module of the workspace that imports Ajv. Schemas reach it only from
 * reviewed repository files read by the loader; `preflightSchema` rejects any non-local reference
 * and any unexpected identifier before compilation, and no loader, `$data` or shared schema store
 * is ever configured, so nothing is fetched and no caller can add a schema at validation time.
 */
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';

import { isRecord } from '@fixora/shared-types';

/** The draft every contract file declares. */
export const JSON_SCHEMA_DRAFT = 'https://json-schema.org/draft/2020-12/schema';

/** RFC 9562 textual UUID: 8-4-4-4-12 hexadecimal digits, either case (JSON Schema `uuid`). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** RFC 3339 `date-time`: full date, `T`, full time with optional fraction and a required offset. */
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/**
 * RFC 3339 section 5.6 `date-time` with a valid calendar date. A leap second (`:60`) is accepted
 * only at 23:59 UTC, after applying the offset, as RFC 3339 section 5.7 allows.
 */
export function isDateTime(value: string): boolean {
  const match = DATE_TIME.exec(value);
  if (match === null) return false;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const sign = match[7];
  const offsetHour = Number(match[8] ?? '0');
  const offsetMinute = Number(match[9] ?? '0');
  if (month < 1 || month > 12 || day < 1) return false;
  const days = month === 2 && isLeapYear(year) ? 29 : (DAYS_IN_MONTH[month - 1] ?? 0);
  if (day > days) return false;
  if (hour > 23 || minute > 59 || second > 60 || offsetHour > 23 || offsetMinute > 59) {
    return false;
  }
  if (second === 60) {
    const direction = sign === '-' ? 1 : -1;
    const utcMinutes =
      (((hour * 60 + minute + direction * (offsetHour * 60 + offsetMinute)) % 1440) + 1440) % 1440;
    if (utcMinutes !== 23 * 60 + 59) return false;
  }
  return true;
}

/**
 * The one Ajv configuration (plan section 1.13.5). `strict` makes unknown keywords, unknown
 * formats, ambiguous types and ignored keywords compilation errors; `allowUnionTypes` is the only
 * relaxation, for the two nullable envelope fields. Exactly two formats exist.
 */
export function createSchemaEvaluator(): Ajv2020 {
  const ajv = new Ajv2020({
    strict: true,
    allowUnionTypes: true,
    allErrors: true,
    validateSchema: true,
    validateFormats: true,
    $data: false,
    addUsedSchema: false,
  });
  ajv.addFormat('uuid', { type: 'string', validate: isUuid });
  ajv.addFormat('date-time', { type: 'string', validate: isDateTime });
  return ajv;
}

/** One problem found before compilation; `pointer` is a JSON pointer into the schema. */
export interface SchemaProblem {
  readonly pointer: string;
  readonly message: string;
}

const REFERENCE_KEYWORDS = new Set(['$ref', '$dynamicRef', '$recursiveRef']);

function escapePointer(segment: string): string {
  return segment.replaceAll('~', '~0').replaceAll('/', '~1');
}

/**
 * Safety and shape checks a schema must pass before it reaches Ajv: a JSON object declaring the
 * 2020-12 draft, `$id` exactly `expectedId`, no other `$id` anywhere, no `$async` anywhere (an
 * asynchronous validator returns a promise, which a synchronous caller would read as success), and
 * every reference a same-document JSON pointer (`#...`), so remote and cross-file references never
 * reach Ajv.
 */
export function preflightSchema(schema: unknown, expectedId: string): SchemaProblem[] {
  if (!isRecord(schema)) {
    return [{ pointer: '', message: 'a schema must be a JSON object' }];
  }
  const problems: SchemaProblem[] = [];
  if (schema.$schema !== JSON_SCHEMA_DRAFT) {
    problems.push({ pointer: '/$schema', message: `$schema must be "${JSON_SCHEMA_DRAFT}"` });
  }
  if (schema.$id !== expectedId) {
    problems.push({ pointer: '/$id', message: `$id must be "${expectedId}"` });
  }
  const walk = (node: unknown, pointer: string): void => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => {
        walk(item, `${pointer}/${String(index)}`);
      });
      return;
    }
    if (!isRecord(node)) return;
    for (const [key, value] of Object.entries(node)) {
      const here = `${pointer}/${escapePointer(key)}`;
      if (REFERENCE_KEYWORDS.has(key) && (typeof value !== 'string' || !value.startsWith('#'))) {
        problems.push({
          pointer: here,
          message: `${key} must be a same-document reference ("#..."); remote and cross-file references are not allowed`,
        });
      }
      if (key === '$id' && pointer !== '') {
        problems.push({ pointer: here, message: 'only the root of a schema may declare $id' });
      }
      if (key === '$async') {
        problems.push({
          pointer: here,
          message: 'asynchronous schemas ($async) are not allowed; event validation is synchronous',
        });
      }
      walk(value, here);
    }
  };
  walk(schema, '');
  return problems;
}

/** True when Ajv compiled `validate` as asynchronous (it would return a promise). */
export function isAsyncValidator(validate: ValidateFunction): boolean {
  return (validate as { $async?: unknown }).$async !== undefined;
}

/**
 * Compiles a schema that passed `preflightSchema`. Returns the validator, or the evaluator's
 * reason when the schema fails the 2020-12 meta-schema or strict mode, or compiles to an
 * asynchronous validator.
 */
export function compileSchema(
  ajv: Ajv2020,
  schema: Record<string, unknown>,
): { ok: true; validate: ValidateFunction } | { ok: false; reason: string } {
  let validate: ValidateFunction;
  try {
    validate = ajv.compile(schema);
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : 'schema does not compile',
    };
  }
  if (isAsyncValidator(validate)) {
    return { ok: false, reason: 'asynchronous validators are not allowed' };
  }
  return { ok: true, validate };
}

/**
 * Runs a compiled validator synchronously. Only a literal `true` is success; anything else (for
 * example a promise from an asynchronous validator) is failure, and a promise's outcome is
 * consumed so it can never surface as an unhandled rejection.
 */
export function runValidator(validate: ValidateFunction, data: unknown): boolean {
  const result: unknown = validate(data);
  if (result === true) return true;
  if (result instanceof Promise) result.catch(() => undefined);
  return false;
}

/** One value-free validation issue: where (JSON pointer) and which schema keyword failed. */
export interface SchemaIssue {
  readonly path: string;
  readonly keyword: string;
}

/**
 * Maps Ajv errors to `{ path, keyword }` under `prefix`. Ajv's `params`, `data`, `schema` and
 * `message` are discarded so no value from the instance can leak. For `required` the pointer names
 * the missing property; that name comes from the schema, not from the instance.
 */
export function mapSchemaErrors(
  errors: readonly ErrorObject[] | null | undefined,
  prefix = '',
): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  const seen = new Set<string>();
  for (const error of errors ?? []) {
    let path = `${prefix}${error.instancePath}`;
    if (error.keyword === 'required') {
      const params: unknown = error.params;
      const missing = isRecord(params) ? params.missingProperty : undefined;
      if (typeof missing === 'string') path = `${path}/${escapePointer(missing)}`;
    }
    const key = `${path}\u0000${error.keyword}`;
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push({ path, keyword: error.keyword });
  }
  return issues;
}

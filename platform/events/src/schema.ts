import type { ErrorObject } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';

import type { SchemaValidator } from './types.js';

/**
 * The JSON Schema compiler of this package (FIX-EVT-001, owner decision D2): Ajv 8, JSON Schema
 * 2020-12, strict mode, every error reported, union types allowed for the nullable identifiers, and
 * exactly two formats registered here. Nothing is loaded by reference: a `$ref` to a URI the
 * compiler does not already hold is a compilation failure, never a fetch. The compiler is private
 * to this package; callers see only `SchemaValidator` functions.
 *
 * One strictness is relaxed for every schema, `strictRequired`: the registry schema's if/then rule
 * names properties the branch does not redeclare. The consequence is that a payload schema whose
 * `required` names an undeclared property compiles and then rejects every event; the mandatory
 * canonical examples catch that at load time.
 */

/** RFC 9562 textual form, either case. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;

function daysIn(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** RFC 3339 `date-time` with a valid calendar date, time of day and offset; the offset is required. */
export function isDateTime(value: string): boolean {
  const match = DATE_TIME.exec(value);
  if (!match) return false;
  const [, y, mo, d, h, mi, s, , oh, om] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > daysIn(year, month)) return false;
  if (Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return false;
  if (oh !== undefined && (Number(oh) > 23 || Number(om) > 59)) return false;
  return true;
}

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/** A compiled schema's errors as code-free locations: JSON pointer and keyword, never the data. */
export interface SchemaIssue {
  readonly path: string;
  readonly keyword: string;
}

export function schemaIssues(errors: readonly ErrorObject[] | null | undefined): SchemaIssue[] {
  return (errors ?? []).map((error) => ({ path: error.instancePath, keyword: error.keyword }));
}

export interface SchemaCompiler {
  /** Compiles a schema object into a validator; throws when the schema is not valid under strict mode. */
  compile(schema: object): SchemaValidator;
}

export function createSchemaCompiler(): SchemaCompiler {
  const ajv = new Ajv2020({
    strict: true,
    strictRequired: false,
    allErrors: true,
    allowUnionTypes: true,
    validateFormats: true,
    formats: { uuid: isUuid, 'date-time': isDateTime },
    // Every schema is compiled standalone; nothing is resolved from a loaded collection.
    addUsedSchema: false,
  });
  return {
    compile(schema) {
      const validate = ajv.compile(schema);
      return (value) => (validate(value) ? [] : Object.freeze(schemaIssues(validate.errors)));
    },
  };
}

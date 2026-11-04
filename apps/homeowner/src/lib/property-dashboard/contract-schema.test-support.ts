import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** The generated OpenAPI document and a small structural validator for the fixtures (FIX-HO-003 AC-02, AC-03). */
export interface Schema {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean;
  items?: Schema;
  minimum?: number;
  maximum?: number;
}
function need<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing schema node');
  return value;
}

export const doc = JSON.parse(
  readFileSync(
    resolve(import.meta.dirname, '../../../../../contracts/generated/api/openapi.json'),
    'utf8',
  ),
) as {
  paths: Record<string, Record<string, { operationId: string; security?: unknown[] }>>;
  components: { schemas: Record<string, Schema> };
};

function kind(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (Number.isInteger(value)) return 'integer';
  return typeof value;
}

export function validate(schema: Schema, value: unknown, path = '$'): string[] {
  if (schema.$ref !== undefined) {
    const name = need(schema.$ref.split('/').pop());
    return validate(need(doc.components.schemas[name]), value, path);
  }
  const errors: string[] = [];
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = kind(value);
    if (!types.includes(actual) && !(actual === 'integer' && types.includes('number'))) {
      return [`${path}: ${actual} is not ${types.join('|')}`];
    }
  }
  if (schema.enum !== undefined && !schema.enum.includes(value))
    errors.push(`${path}: not in enum`);
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum)
      errors.push(`${path}: below minimum`);
    if (schema.maximum !== undefined && value > schema.maximum)
      errors.push(`${path}: above maximum`);
  }
  const itemSchema = schema.items;
  if (Array.isArray(value) && itemSchema !== undefined) {
    value.forEach((item, i) => errors.push(...validate(itemSchema, item, `${path}[${String(i)}]`)));
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const name of schema.required ?? [])
      if (!(name in record)) errors.push(`${path}.${name}: missing`);
    for (const [name, child] of Object.entries(record)) {
      const sub = schema.properties?.[name];
      if (sub === undefined) {
        if (schema.additionalProperties === false) errors.push(`${path}.${name}: not allowed`);
      } else errors.push(...validate(sub, child, `${path}.${name}`));
    }
  }
  return errors;
}

export const schema = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });

/** The enumeration of a property of a component schema, following `$ref`s one level. */
export function enumOf(component: string, ...path: string[]): string[] {
  let node: Schema = need(doc.components.schemas[component]);
  for (const name of path) {
    node = need(need(node.properties)[name]);
  }
  return (node.enum ?? []) as string[];
}

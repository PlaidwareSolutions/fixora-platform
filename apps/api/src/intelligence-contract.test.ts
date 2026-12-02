import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadApiContract } from '@fixora/platform-api-contract';
import { isRecord } from '@fixora/shared-types';
import { describe, expect, test } from 'vitest';

/**
 * FIX-INT-002 (plan D-9; the requirement's rule): what the Intelligence staff routes publish is
 * aggregate and structured only. Every schema an Intelligence answer can reach is walked: no
 * property names media, free text, contact data, an address, a person or anything below a service
 * region, and every string is a uuid, an instant, a closed enum or a pattern-constrained code, so
 * no free-text field can be added without failing here.
 */
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const contract = loadApiContract({ repositoryRoot, baseline: false });
const document = contract.document as Record<string, unknown>;

const OPERATIONS = [
  ['get', '/api/v1/manage/analytics/catalog', '200'],
  ['get', '/api/v1/manage/analytics/metrics/{metricKey}', '200'],
  ['get', '/api/v1/manage/analytics/metrics/{metricKey}/geo-density', '200'],
  ['post', '/api/v1/manage/analytics/metrics/{metricKey}/versions', '201'],
  ['get', '/api/v1/manage/analytics/projections/{projectionKey}', '200'],
  ['post', '/api/v1/manage/analytics/projections/{projectionKey}/rebuild', '200'],
  ['get', '/api/v1/manage/analytics/model-evaluations/{evaluationId}', '200'],
] as const;

/**
 * Property names no Intelligence answer may carry (a fragment of the name is enough). `case`: a
 * diagnostic case id is a direct join key to one household's case (review M-1).
 */
const FORBIDDEN =
  /media|photo|image|video|audio|file|attachment|note|text|comment|description|message|email|phone|contact|address|street|postcode|postal|zip|latitude|longitude|coordinate|geo_point|community|subject|user_id|person|name|source_event|case/i;

function deref(schema: unknown): Record<string, unknown> {
  if (!isRecord(schema)) throw new TypeError('not a schema');
  const ref = schema.$ref;
  if (typeof ref !== 'string') return schema;
  const target = ref
    .replace(/^#\//, '')
    .split('/')
    .reduce<unknown>((node, key) => (isRecord(node) ? node[key] : undefined), document);
  return deref(target);
}

function typesOf(schema: Record<string, unknown>): string[] {
  const type = schema.type;
  return Array.isArray(type) ? type.map(String) : typeof type === 'string' ? [type] : [];
}

/**
 * Every finding of one schema tree: a forbidden property, an unconstrained string, an open object,
 * a node with no type and no composition (it would admit anything), or an array without items.
 */
function findings(schema: unknown, at: string, out: string[], seen: Set<unknown>): void {
  const node = deref(schema);
  if (seen.has(node)) return;
  seen.add(node);
  for (const branch of ['oneOf', 'anyOf', 'allOf'] as const) {
    const list = node[branch];
    if (Array.isArray(list)) {
      for (const [i, s] of list.entries()) {
        findings(s, `${at}/${branch}[${String(i)}]`, out, seen);
      }
    }
  }
  const types = typesOf(node);
  const composed = ['oneOf', 'anyOf', 'allOf'].some((branch) => Array.isArray(node[branch]));
  if (types.length === 0 && !composed) out.push(`${at}: an untyped node`);
  if (types.includes('array') && node.items === undefined)
    out.push(`${at}: an array without items`);
  if (types.includes('object') && node.additionalProperties !== false) {
    out.push(`${at}: an open object`);
  }
  if (isRecord(node.properties)) {
    for (const [key, value] of Object.entries(node.properties)) {
      if (FORBIDDEN.test(key)) out.push(`${at}.${key}: a forbidden property`);
      findings(value, `${at}.${key}`, out, new Set(seen));
    }
  }
  if (node.items !== undefined) findings(node.items, `${at}[]`, out, seen);
  if (types.includes('string')) {
    const constrained =
      node.format === 'uuid' ||
      node.format === 'date-time' ||
      Array.isArray(node.enum) ||
      typeof node.pattern === 'string';
    if (!constrained) out.push(`${at}: an unconstrained string`);
  }
}

function responseData(method: string, path: string, status: string): unknown {
  const paths = document.paths as Record<string, Record<string, unknown>>;
  const operation = deref(paths[path]?.[method]);
  const response = deref((operation.responses as Record<string, unknown>)[status]);
  const content = (response.content as Record<string, Record<string, unknown>>)['application/json'];
  const body = deref(content?.schema);
  return (body.properties as Record<string, unknown>).data;
}

describe('FIX-INT-002 the published Intelligence answers', () => {
  test.each(OPERATIONS)(
    '%s %s carries no free text, no person and nothing below a region',
    (method, path, status) => {
      const out: string[] = [];
      findings(responseData(method, path, status), 'data', out, new Set());
      expect(out).toEqual([]);
    },
  );

  test('the walk finds a free-text field and a person (the check is live)', () => {
    const out: string[] = [];
    findings(
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          notes: { type: 'string' },
          subject_user_id: { type: 'string', format: 'uuid' },
        },
      },
      'probe',
      out,
      new Set(),
    );
    expect(out).toEqual([
      'probe.notes: a forbidden property',
      'probe.notes: an unconstrained string',
      'probe.subject_user_id: a forbidden property',
    ]);
  });

  test('the walk finds an untyped node, an array without items and a case id (the check is live)', () => {
    const out: string[] = [];
    findings(
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          anything: {},
          codes: { type: 'array' },
          diagnostic_case_id: { type: 'string', format: 'uuid' },
        },
      },
      'probe',
      out,
      new Set(),
    );
    expect(out).toEqual([
      'probe.anything: an untyped node',
      'probe.codes: an array without items',
      'probe.diagnostic_case_id: a forbidden property',
    ]);
  });
});

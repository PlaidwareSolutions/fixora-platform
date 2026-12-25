import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadApiContract } from '@fixora/platform-api-contract';
import { isRecord } from '@fixora/shared-types';
import { describe, expect, test } from 'vitest';

/**
 * What the published contract tells a technician about a payout (FIX-TECH-013 D-2; OD-W6-20 option A
 * under FD-11): its status only. The company is paid, so no amount, share, fee, currency, identifier of
 * a payout or payment, provider or payee reference may be added to this answer. Every field is named
 * here: a new one fails until that decision is changed.
 */
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const { document } = loadApiContract({ repositoryRoot, baseline: false });

function at(value: unknown, ...path: readonly string[]): unknown {
  return path.reduce<unknown>((node, key) => (isRecord(node) ? node[key] : undefined), value);
}

/** Follows a local reference, so a field cannot hide behind one. */
function resolved(schema: unknown): Readonly<Record<string, unknown>> {
  const target = isRecord(schema) ? schema.$ref : undefined;
  if (typeof target === 'string') return resolved(at(document, ...target.split('/').slice(1)));
  if (!isRecord(schema)) throw new Error('the contract has no such schema');
  return schema;
}

/** Every field of the answer by its path; `(open)` marks a part that allows fields nobody named. */
function fieldsOf(schema: unknown, path = ''): string[] {
  const node = resolved(schema);
  if (node.type === 'array') return fieldsOf(node.items, `${path}[]`);
  if (node.type !== 'object') {
    const plain = typeof node.type === 'string' && !('allOf' in node || 'oneOf' in node);
    return [plain ? path : `${path} (open)`];
  }
  const properties = isRecord(node.properties) ? node.properties : {};
  const closed = node.additionalProperties === false && !('allOf' in node || 'oneOf' in node);
  return [
    ...(closed ? [] : [`${path} (open)`]),
    ...Object.entries(properties).flatMap(([name, inner]) =>
      fieldsOf(inner, path === '' ? name : `${path}.${name}`),
    ),
  ];
}

describe('GET /technician/contractors/{contractorId}/earnings', () => {
  test('the published answer names a job and the status of its payouts, and no amount', () => {
    const operation = at(
      document,
      'paths',
      '/api/v1/technician/contractors/{contractorId}/earnings',
      'get',
    );
    expect(at(operation, 'operationId')).toBe('getMyEarnings');
    const responses = at(operation, 'responses');
    const answers = Object.keys(isRecord(responses) ? responses : {});
    expect(answers.filter((status) => status.startsWith('2'))).toEqual(['200']);
    const body = resolved(at(responses, '200', 'content', 'application/json', 'schema'));
    expect(fieldsOf(at(body, 'properties', 'data')).sort()).toEqual([
      'as_of',
      'contractor_id',
      'has_more',
      'jobs[].completed_at',
      'jobs[].payouts[].status',
      'jobs[].payouts[].status_changed_at',
      'jobs[].work_order_id',
    ]);
  });
});

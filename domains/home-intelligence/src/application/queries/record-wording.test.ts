import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { findRepositoryRoot } from '@fixora/platform-events';
import { describe, expect, test } from 'vitest';

import { HOME_RECORD_ERRORS } from '../../domain/errors/home-errors.js';

/**
 * FIX-HOME-009 plan D-18 (OD-W7-13; FD-13 statements 2 to 4): nothing a client receives from the
 * server for these records carries warranty, coverage, insurance or advice wording. The texts a
 * client can receive are the error messages and the response fields (names and closed values), so
 * those are scanned; the contract's descriptions document the absence of such states for engineers
 * and are not shown to anyone. AC-2: no request or response field names insurance.
 */

const root = findRepositoryRoot(process.cwd());
if (root === undefined) throw new Error('the repository root was not found');
const document = JSON.parse(
  readFileSync(join(root, 'contracts/generated/api/openapi.json'), 'utf8'),
) as { components: { schemas: Record<string, unknown> } };

const SCHEMAS = [
  'RecordSubject',
  'RecordWarrantyRequest',
  'RecordMaintenanceRequest',
  'WarrantyResponse',
  'WarrantyListResponse',
  'MaintenanceRecordResponse',
  'MaintenanceRecordListResponse',
];

/** Every property name and every enum value of a schema, recursively (descriptions excluded). */
function vocabulary(node: unknown, into: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) vocabulary(item, into);
    return into;
  }
  if (typeof node !== 'object' || node === null) return into;
  const record = node as Record<string, unknown>;
  if (typeof record.properties === 'object' && record.properties !== null) {
    into.push(...Object.keys(record.properties));
  }
  if (Array.isArray(record.enum)) into.push(...record.enum.map(String));
  for (const [key, value] of Object.entries(record)) {
    if (key !== 'description') vocabulary(value, into);
  }
  return into;
}

const FORBIDDEN = /cover|claim|insur|expir|due|active|recommend|should|advi[cs]e|eligib/i;

describe('FIX-HOME-009 D-18: no counsel wording reaches a client', () => {
  test('the record error messages are neutral fixed text', () => {
    for (const definition of HOME_RECORD_ERRORS) {
      expect(definition.message, definition.code).not.toMatch(FORBIDDEN);
      expect(definition.message, definition.code).not.toMatch(/warrant|maint/i);
    }
  });

  test('no field name or closed value of the record schemas states coverage, expiry, a due date, insurance or advice', () => {
    const words: string[] = [];
    for (const name of SCHEMAS) {
      const schema = document.components.schemas[name];
      expect(schema, name).toBeDefined();
      vocabulary(schema, words);
    }
    expect(words.length).toBeGreaterThan(20);
    expect(words.filter((word) => FORBIDDEN.test(word))).toEqual([]);
  });
});

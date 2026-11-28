import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

const strip = (file: string): string =>
  readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

describe('FIX-ECO-001 public contract surface (AC-5, AC-6)', () => {
  test('the runtime exports are the closed vocabularies and nothing else', () => {
    expect(Object.keys(publicContract).sort()).toEqual([
      'CREDENTIAL_PURPOSES',
      'ENTITLEMENT_KEYS',
      'EXTERNAL_SUBJECT_TYPES',
      'INTEGRATION_STATES',
      'WEBHOOK_DELIVERY_STATES',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    expect(strip('./public.ts')).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('the source exports no credential reference, variable name, endpoint address or external id', () => {
    expect(strip('./public.ts')).not.toMatch(
      /CredentialReference|VariableName|Secret|Url\b|Endpoint\b|ExternalId\b/,
    );
  });

  test('no DTO is published ahead of FIX-ECO-002', () => {
    expect(strip('./public.ts')).not.toMatch(/Dto\b|dto\.js/);
  });

  test('the events entry exports nothing: events arrive with FIX-ECO-004', async () => {
    const events = await import('./events.js');
    expect(Object.keys(events)).toEqual([]);
  });
});

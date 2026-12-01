import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

const strip = (file: string): string =>
  readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

describe('FIX-OPS-001 public contract surface (AC-4)', () => {
  test('the runtime exports are the closed vocabularies and nothing else', () => {
    expect(Object.keys(publicContract).sort()).toEqual(['MANUAL_ACTION_STATES', 'OPS_CASE_STATES']);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    expect(strip('./public.ts')).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('the source exports no note text, address, contact or amount', () => {
    expect(strip('./public.ts')).not.toMatch(/Note|BodyText|Address|Email|Phone|Amount|Money/);
  });

  test('no DTO is published on the public facade (FIX-OPS-002 publishes them on the application entry)', () => {
    expect(strip('./public.ts')).not.toMatch(/Dto\b|dto\.js/);
  });

  test('the events entry exports only the consumed event types: published events arrive with FIX-OPS-004', async () => {
    const events = await import('./events.js');
    expect(Object.keys(events)).toEqual(['CONSUMED_EVENT_TYPES']);
    // G-OPS-001-1 (reporting half): the held report is the one consumer so far
    expect(events.CONSUMED_EVENT_TYPES).toEqual({
      ACCOUNT_ERASURE_REQUESTED: 'fixora.customer_identity.account_erasure_requested',
    });
  });

  test('the application entry exports the worker composition, the report names and (FIX-OPS-002) the API composition with its keys and errors, nothing else', async () => {
    const application = await import('./application.js');
    expect(Object.keys(application).sort()).toEqual([
      'ACCOUNT_ERASURE_HELD_ACTION',
      'ACCOUNT_ERASURE_HELD_REPORT',
      'CASE_KINDS',
      'ESCALATION_REASONS',
      'OPERATIONS_APPLICATION_ERRORS',
      'OPERATIONS_ERRORS',
      'OPERATIONS_HELD_REPORT_CONSUMER',
      'OPERATIONS_HELD_REPORT_INTENT_CLAIM',
      'OPERATIONS_PERMISSIONS',
      'OPERATIONS_RULE_ERRORS',
      'OPS_CASE_ASSIGN',
      'OPS_CASE_CLOSE',
      'OPS_CASE_CREATE',
      'OPS_CASE_ESCALATE',
      'OPS_CASE_NOTE_ADD',
      'OPS_CASE_READ',
      'OPS_CASE_RESOLVE',
      'OPS_QUEUE_READ',
      'QUEUE_PAGE_DEFAULT',
      'QUEUE_PAGE_LIMIT',
      'composeOperationsApplication',
      'createOperationsWorker',
    ]);
  });

  test('FIX-OPS-002 D-15: the DTOs are published through the application entry only, never the public facade', () => {
    expect(strip('./application.ts')).toMatch(/OpsCaseView/);
    expect(strip('./public.ts')).not.toMatch(/OpsCaseView|OpsNoteView|dto\.js/);
  });
});

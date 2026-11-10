import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

describe('FIX-DIAG-001 public contract surface (AC-8, D-20)', () => {
  test('the runtime exports are the closed vocabularies only', () => {
    expect(Object.keys(publicContract).sort()).toEqual([
      'ANALYSIS_OUTCOMES',
      'CASE_STATUSES',
      'MEDIA_DELETION_STATUSES',
      'MEDIA_OBJECT_CLASSES',
      'MEDIA_PROCESSING_STATUSES',
      'MEDIA_RETENTION_POLICIES',
      'REVIEW_STATUSES',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    const source = readFileSync(fileURLToPath(new URL('./public.ts', import.meta.url)), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('the events entry holds the seventeen event identities and nothing persistent (FIX-DIAG-004)', async () => {
    // FIX-DIAG-001 kept the entry empty "until FIX-DIAG-004 registers the events"; Part A did
    const events = await import('./events.js');
    expect(Object.keys(events).sort()).toEqual([
      'AI_ANALYSIS_COMPLETED',
      'AI_ANALYSIS_STARTED',
      'DIAGNOSIS_EVENTS',
      'DIAGNOSIS_MEDIA_DELETED',
      'DIAGNOSIS_MEDIA_DELETION_REQUESTED',
      'DIAGNOSIS_PRODUCER',
      'DIAGNOSTIC_CASE_AGGREGATE',
      'DIAGNOSTIC_CASE_CREATED',
      'DIAGNOSTIC_CASE_SAFETY_CLOSED',
      'DIAGNOSTIC_CASE_SUBMITTED',
      'DIAGNOSTIC_RESULT_READY',
      'ESTIMATE_CREATED',
      'HUMAN_REVIEW_COMPLETED',
      'HUMAN_REVIEW_REQUESTED',
      'MEDIA_PROCESSING_COMPLETED',
      'MEDIA_UPLOADED',
      'MEDIA_UPLOAD_AUTHORIZED',
      'MORE_EVIDENCE_REQUESTED',
      'PRELIMINARY_SCOPE_CREATED',
      'SAFETY_ESCALATED',
    ]);
    const source = readFileSync(fileURLToPath(new URL('./events.ts', import.meta.url)), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });
});

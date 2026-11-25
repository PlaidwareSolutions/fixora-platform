import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { isUnresolved } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import {
  SERVICE_JOBS_NOT_BUILT,
  SIGNOFF_REMINDER_AFTER,
  STALE_SCOPE_CHANGE_AFTER,
} from './deferred.js';

/**
 * FIX-SVC-004 D-11: none of the four jobs of specification section 16 is built in Wave 5. The
 * placeholders name the register rows they wait for and carry no number; the list of jobs not built
 * is exactly the manifest's `jobs`, so a job cannot be added to the manifest or dropped from it
 * without this decision moving with it.
 */
const manifest = readFileSync(
  fileURLToPath(new URL('../../../manifest.yaml', import.meta.url)),
  'utf8',
);
const manifestJobs = (/^ {2}jobs:\n((?: {4}- .+\n)+)/m.exec(manifest)?.[1] ?? '')
  .split('\n')
  .map((line) => line.replace(/^ {4}- /, '').trim())
  .filter((line) => line !== '');

describe('FIX-SVC-004 D-11: the jobs of section 16 wait for their decisions', () => {
  test('the two reminders read unresolved placeholders naming their register rows', () => {
    expect(isUnresolved(STALE_SCOPE_CHANGE_AFTER)).toBe(true);
    expect(isUnresolved(SIGNOFF_REMINDER_AFTER)).toBe(true);
    // the decision it waits for and nothing else: no number, no default
    expect(STALE_SCOPE_CHANGE_AFTER).toEqual({ kind: 'unresolved', decision: 'OD-W5-06' });
    expect(SIGNOFF_REMINDER_AFTER).toEqual({ kind: 'unresolved', decision: 'OD-W5-09' });
  });

  test("the jobs not built are exactly the manifest's, each with its reason", () => {
    expect(manifestJobs).toEqual([
      'CompletionEvidenceValidation',
      'StaleScopeChangeReminder',
      'CustomerSignoffReminder',
      'HomeIntelligenceProjection',
    ]);
    expect(Object.keys(SERVICE_JOBS_NOT_BUILT)).toEqual(manifestJobs);
    for (const reason of Object.values(SERVICE_JOBS_NOT_BUILT)) expect(reason).not.toBe('');
  });
});

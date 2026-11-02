import type { Transaction } from '@fixora/platform-database';
import { describe, expect, test, vi } from 'vitest';

import {
  ACQUIRE_LEASE_SQL,
  FINISH_RUN_SQL,
  acquireJobLease,
  finishJobRun,
  readJobRunState,
} from './run-state.js';

/** The run-state statements (FIX-DATA-007 D7): refusals before any statement, and the SQL's shape. */

const TOKEN = '6f0c0ad1-07b8-4d57-9a43-2a5e2b7c2f00';
const recording = () => {
  const query = vi.fn(() => Promise.resolve({ rows: [], rowCount: 0 }));
  return { tx: { query } as unknown as Transaction, query };
};

describe('run-state statements', () => {
  test('acquiring is conditional on a free or expired lease, on the database clock, and stamps the run', () => {
    expect(ACQUIRE_LEASE_SQL).toContain(
      'WHERE job_name = $1 AND (lease_expires_at IS NULL OR lease_expires_at <= now())',
    );
    expect(ACQUIRE_LEASE_SQL).toContain("last_outcome = 'running'");
  });

  test('finishing matches the token and moves last_succeeded_at only on succeeded', () => {
    expect(FINISH_RUN_SQL).toContain('WHERE job_name = $1 AND lease_token = $2');
    expect(FINISH_RUN_SQL).toContain(
      "last_succeeded_at = CASE WHEN $3::text = 'succeeded' THEN now() ELSE last_succeeded_at END",
    );
    expect(FINISH_RUN_SQL).toContain('lease_token = NULL, lease_expires_at = NULL');
  });

  test.each([
    ['a job name that is not kebab-case', { job: 'Bad Name' }, /job must be/],
    ['a token that is not a uuid', { token: 'x' }, /token must be a uuid/],
    ['a correlation that is not a uuid', { correlationId: 'x' }, /correlationId must be a uuid/],
    ['a lease of zero', { leaseMs: 0 }, /leaseMs/],
  ])('acquireJobLease refuses %s before any statement', async (_name, change, message) => {
    const { tx, query } = recording();
    await expect(
      acquireJobLease(tx, {
        job: 'probe-job',
        token: TOKEN,
        leaseMs: 1_000,
        correlationId: TOKEN,
        ...change,
      }),
    ).rejects.toThrow(message);
    expect(query).not.toHaveBeenCalled();
  });

  test('finishJobRun refuses an outcome outside the four end states and a non-JSON summary before any statement', async () => {
    const { tx, query } = recording();
    await expect(
      finishJobRun(tx, {
        job: 'probe-job',
        token: TOKEN,
        outcome: 'running' as never,
        summary: {},
      }),
    ).rejects.toThrow(/outcome/);
    await expect(
      finishJobRun(tx, {
        job: 'probe-job',
        token: TOKEN,
        outcome: 'succeeded',
        summary: { at: new Date() } as never,
      }),
    ).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });

  test('finishJobRun reports an unrecorded run when the token no longer holds the lease', async () => {
    const { tx } = recording();
    await expect(
      finishJobRun(tx, { job: 'probe-job', token: TOKEN, outcome: 'succeeded', summary: {} }),
    ).resolves.toEqual({ recorded: false });
  });

  test('readJobRunState is null before the first tick and refuses a bad name', async () => {
    const { tx } = recording();
    await expect(readJobRunState(tx, 'probe-job')).resolves.toBeNull();
    await expect(readJobRunState(tx, 'Bad')).rejects.toThrow(/job must be/);
  });
});

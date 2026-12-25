import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DISPUTE_FINDING, type DisputeCheck, disputeCheckText } from './dispute-check';

/** The words for a check of the disputes, held to the runbook's own table (FIX-OPSW-008). */
const CHECKED_AT = '2026-12-22T10:00:00.000Z';
const check = (finding: DisputeCheck['finding'], allows_payout = false): DisputeCheck => ({
  finding,
  allows_payout,
  checked_at: CHECKED_AT,
});
const FINDINGS = Object.keys(DISPUTE_FINDING) as DisputeCheck['finding'][];

describe('what a check of the disputes found', () => {
  it('has words for exactly the findings of the runbook', () => {
    const runbook = readFileSync(
      join(import.meta.dirname, '../../../../../docs/runbooks/payment-dispute-item.md'),
      'utf8',
    );
    const table = runbook.slice(runbook.indexOf('| `dispute_check` |'));
    const rows = [...table.slice(0, table.indexOf('\n\n')).matchAll(/^\| `([A-Z_]+)` \|/gm)];
    expect(rows.map((row) => row[1]).sort()).toEqual([...FINDINGS].sort());
  });

  it('only a win that still counts speaks of sending the payout, and by another person', () => {
    expect(disputeCheckText(check('ALL_WON', true)).next).toContain(
      'another staff member can ask to send the payout',
    );
    for (const finding of FINDINGS) {
      const { next } = disputeCheckText(check(finding));
      expect(next, finding).not.toContain('can ask to send');
    }
  });

  it('a win that a report took away says that it no longer counts, not that the report disagrees', () => {
    expect(disputeCheckText(check('ALL_WON'))).toEqual({
      found: expect.stringContaining(
        'a report has come in that this check does not cover',
      ) as string,
      next: expect.stringContaining('Check again') as string,
    });
  });
});

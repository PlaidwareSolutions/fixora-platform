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

  it('of a charge that staff recorded: a refund can follow by another person, never a payout, and only once it counts', () => {
    const back = (undecided: boolean) => ({
      undecided,
      amount: { amount_minor: 0, currency: 'USD' },
    });
    for (const finding of ['ALL_WON', 'OTHER', 'LOST'] as const) {
      const { next } = disputeCheckText(check(finding, finding === 'ALL_WON'), back(false), true);
      expect(next, finding).toContain('No payout follows from this charge');
      expect(next, finding).toContain('Another staff member can ask for the refund');
      const waits = disputeCheckText(check(finding), back(true), true).next;
      expect(waits, finding).toContain('It does not count yet');
      expect(waits, finding).not.toContain('refund');
    }
    for (const finding of ['OPEN', 'NOT_READ', 'UNKNOWN_DISPUTE', 'MISSING_DISPUTE'] as const) {
      expect(disputeCheckText(check(finding), back(true), true)).toEqual(DISPUTE_FINDING[finding]);
    }
  });

  it('of an ordinary charge with a report that Fixora could not record: a refund of what is left can follow, also when the provider shows no dispute (G-COM-005-34)', () => {
    const back = (undecided: boolean) => ({
      undecided,
      amount: { amount_minor: 0, currency: 'USD' },
    });
    for (const finding of ['ALL_WON', 'OTHER', 'LOST', 'MISSING_DISPUTE'] as const) {
      const { next } = disputeCheckText(check(finding), back(false));
      expect(next, finding).toContain('Another staff member can ask for a refund of what is left');
      expect(next, finding).not.toContain('No payout follows');
    }
    expect(disputeCheckText(check('LOST'), back(false)).next).toContain('Leave the payout');
    expect(disputeCheckText(check('MISSING_DISPUTE'), back(false)).found).toBe(
      'The provider shows no dispute of this charge.',
    );
    expect(disputeCheckText(check('MISSING_DISPUTE'), back(true)).next).toContain(
      'close the open items about it',
    );
    expect(disputeCheckText(check('MISSING_DISPUTE'), back(true)).next).toContain(
      'only if no report and no earlier check said that the bank took the money',
    );
    // the reported amount stays aside (G-COM-005-34 (b)): only the rest can go
    const aside = disputeCheckText(check('MISSING_DISPUTE'), back(true), false, true);
    expect(aside.found).toBe(DISPUTE_FINDING.MISSING_DISPUTE.found);
    expect(aside.next).toContain('the part of the charge that is in no dispute');
    expect(aside.next).toContain('neither who asked for this check');
    expect(aside.next).toContain('The disputed part still waits');
    expect(disputeCheckText(check('LOST'), back(true)).next).toContain('It does not count yet');
    expect(disputeCheckText(check('OPEN'), back(true))).toEqual(DISPUTE_FINDING.OPEN);
  });
});

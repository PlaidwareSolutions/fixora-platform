import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { STAFF_DISPATCH_ESCALATION_REASONS, STAFF_TAKEOVER_REASONS } from './staff-reasons.js';

/**
 * Founder round 34 item 4 (G-OPSW-006-1 option A): the owner's provisional lists for a person's
 * manual dispatch decisions, checked by the server. The integration tests prove the refusals; this
 * pins the lists and that both commands name them.
 */
describe('the Fulfillment staff reason lists (founder round 34 item 4)', () => {
  test('are the owner’s codes, frozen', () => {
    expect(STAFF_DISPATCH_ESCALATION_REASONS).toEqual([
      'NO_ELIGIBLE_TECHNICIAN',
      'TECHNICIAN_UNRESPONSIVE',
      'CUSTOMER_SCHEDULING_CONFLICT',
      'OUTSIDE_SERVICE_AREA',
      'SAFETY_CONCERN',
    ]);
    expect(STAFF_TAKEOVER_REASONS).toEqual([
      'ASSIGNED_TECHNICIAN_SUSPENDED',
      'TECHNICIAN_UNAVAILABLE',
      'TECHNICIAN_DECLINED_LATE',
      'CUSTOMER_REQUEST',
      'SCHEDULE_AT_RISK',
      'SAFETY_CONCERN',
    ]);
    expect(Object.isFrozen(STAFF_DISPATCH_ESCALATION_REASONS)).toBe(true);
    expect(Object.isFrozen(STAFF_TAKEOVER_REASONS)).toBe(true);
  });

  test('both commands check their list', () => {
    const source = (file: string): string =>
      readFileSync(new URL(`../../application/commands/${file}`, import.meta.url), 'utf8');
    expect(source('request-commands.ts')).toContain(
      "actor.type === 'user' && !STAFF_DISPATCH_ESCALATION_REASONS.includes(input.reasonCode)",
    );
    expect(source('takeover-commands.ts')).toContain(
      '!STAFF_TAKEOVER_REASONS.includes(input.reasonCode)',
    );
  });
});

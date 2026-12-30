import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  COMPLAINT_CATEGORIES,
  INCIDENT_REASONS,
  complaintCategory,
  incidentReason,
} from './risk-lists';

const RUNBOOK = readFileSync(
  new URL('../../../../docs/runbooks/risk-working-lists.md', import.meta.url),
  'utf8',
);
/** The codes of the body the runbook sends for one list. */
const listed = (field: string): unknown =>
  JSON.parse(new RegExp(`"${field}": (\\[[^\\]]*\\])`).exec(RUNBOOK)?.[1] ?? 'null');

describe('complaint categories and incident reasons', () => {
  it('are the lists the owner approved for test data, in their order', () => {
    expect(COMPLAINT_CATEGORIES.map((one) => one.code)).toEqual(listed('categoryCodes'));
    expect(INCIDENT_REASONS.map((one) => one.code)).toEqual(listed('reasonCodes'));
  });
  it('are shown in words, and so is a code of another list', () => {
    expect(complaintCategory('WORK_QUALITY')).toBe('The work was done poorly');
    expect(incidentReason('GAS_LEAK')).toBe('A gas smell or leak');
    expect(complaintCategory('OLD_CATEGORY')).toBe('Old category');
    expect(incidentReason('OLD_REASON')).toBe('Old reason');
  });
});

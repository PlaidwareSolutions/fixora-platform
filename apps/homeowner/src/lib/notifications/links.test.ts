import { describe, expect, it } from 'vitest';

import { REC } from './fixtures.test-support';
import { recordTarget } from './links';

describe('FIX-HO-017 D-5: the record a notice is about', () => {
  it('maps each catalogue record type to the screen that shows it', () => {
    expect(recordTarget({ type: 'DIAGNOSTIC_CASE', id: REC })).toEqual({
      kind: 'route',
      href: `/diagnose/status?case=${REC}`,
    });
    expect(recordTarget({ type: 'SERVICE_REQUEST', id: REC })).toEqual({
      kind: 'route',
      href: `/diagnose/request?request=${REC}`,
    });
    expect(recordTarget({ type: 'PRIVACY_EXPORT', id: REC })).toEqual({
      kind: 'route',
      href: '/account/privacy',
    });
    expect(recordTarget({ type: 'APPOINTMENT', id: REC })).toEqual({
      kind: 'appointment',
      id: REC,
    });
    expect(recordTarget({ type: 'WORK_ORDER', id: REC })).toEqual({ kind: 'work_order', id: REC });
  });

  it('a record type it does not know, or no record, shows no link', () => {
    expect(recordTarget({ type: 'PAYMENT', id: REC })).toEqual({ kind: 'none' });
    // FIX-CON-013 Part 3: a company's administrator can open this app with the same account
    expect(recordTarget({ type: 'ORGANIZATION', id: REC })).toEqual({ kind: 'none' });
    expect(recordTarget(null)).toEqual({ kind: 'none' });
  });
});

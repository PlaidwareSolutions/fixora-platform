import { describe, expect, it } from 'vitest';

import { readableCode, readableStatus, whenText } from './words';

describe('plain words for data', () => {
  it('writes a time as a person does, in UTC and with the zone', () => {
    expect(whenText('2026-11-28T12:00:00.000Z')).toBe('28 Nov 2026, 12:00 UTC');
    expect(whenText('2026-01-02T03:04:05.000Z', true)).toBe('2 Jan 2026, 03:04:05 UTC');
    // another offset is the same instant, never another day by mistake
    expect(whenText('2026-12-31T20:30:00-05:00')).toBe('1 Jan 2027, 01:30 UTC');
    expect(whenText('not a time')).toBe('Unknown');
  });

  it('reads a closed code as words and leaves everything else as it was sent', () => {
    expect(readableCode('NO_ELIGIBLE_TECHNICIAN')).toBe('No eligible technician');
    expect(readableCode('PLUMBING')).toBe('Plumbing');
    expect(readableCode('HVAC')).toBe('HVAC');
    expect(readableCode('operations.case.escalated')).toBe('operations.case.escalated');
    expect(readableCode('Mixed_Case')).toBe('Mixed_Case');
    expect(readableCode('')).toBe('');
    expect(readableStatus('OPEN')).toBe('Open');
    expect(readableStatus('as sent')).toBe('as sent');
  });
});

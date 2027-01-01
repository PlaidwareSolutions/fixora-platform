import { describe, expect, it } from 'vitest';

import { readableCode, readableStatus } from './words';

describe('plain words for data', () => {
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

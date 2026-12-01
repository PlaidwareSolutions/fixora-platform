import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { FORWARDED_OPERATION_IDS } from '../server/forwarded-operations';
import { WAITLIST_DEMAND } from './demand';

describe('waitlist demand (FIX-MGMT-002 D-8; OD-W8-11 (a), no minimum named)', () => {
  it('is not available until the owner names a minimum count', () => {
    expect(WAITLIST_DEMAND).toEqual({ available: false, waitsFor: 'OD-W8-11' });
  });

  it('is neither called nor forwarded', () => {
    expect(FORWARDED_OPERATION_IDS).not.toContain('getWaitlistDemand');
    const api = readFileSync(join(import.meta.dirname, 'geography-api.ts'), 'utf8');
    expect(api).not.toContain("'getWaitlistDemand'");
  });
});

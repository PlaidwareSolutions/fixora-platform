import { describe, expect, test } from 'vitest';

import { evidenceObjectKey } from './evidence-key.js';

const CONTRACTOR = '11111111-1111-4111-8111-111111111111';
const TECHNICIAN = '22222222-2222-4222-8222-222222222222';
const ASSET = '33333333-3333-4333-8333-333333333333';

describe('evidenceObjectKey (Data Architecture section 16)', () => {
  test('the three private prefixes', () => {
    expect(
      evidenceObjectKey(
        { contractorId: CONTRACTOR, technicianId: TECHNICIAN, kind: 'LICENSE' },
        ASSET,
      ),
    ).toBe(`technicians/${TECHNICIAN}/credentials/${ASSET}`);
    expect(
      evidenceObjectKey({ contractorId: CONTRACTOR, technicianId: null, kind: 'INSURANCE' }, ASSET),
    ).toBe(`contractors/${CONTRACTOR}/insurance/${ASSET}`);
    expect(
      evidenceObjectKey({ contractorId: CONTRACTOR, technicianId: null, kind: 'OTHER' }, ASSET),
    ).toBe(`contractors/${CONTRACTOR}/credentials/${ASSET}`);
  });

  test('a technician has no insurance prefix, and a malformed id is refused', () => {
    expect(() =>
      evidenceObjectKey(
        { contractorId: CONTRACTOR, technicianId: TECHNICIAN, kind: 'INSURANCE' },
        ASSET,
      ),
    ).toThrow(TypeError);
    expect(() =>
      evidenceObjectKey({ contractorId: '../x', technicianId: null, kind: 'OTHER' }, ASSET),
    ).toThrow(TypeError);
    expect(() =>
      evidenceObjectKey({ contractorId: CONTRACTOR, technicianId: null, kind: 'OTHER' }, 'a.pdf'),
    ).toThrow(TypeError);
  });
});

import { readPins } from '@fixora/test-utils/pins';
import { describe, expect, test } from 'vitest';

import { FORWARDED_OPERATION_IDS } from '../server/forwarded-operations';
import { POWER_OPERATIONS } from './power-actions';

describe('the power actions the shared confirmation states (FIX-MGMT-014 D-2)', () => {
  test("equal the server's pinned list, restricted to the operations this application forwards", () => {
    const server = new Set(
      readPins(new URL('../../../../api/src/pins/power-actions.txt', import.meta.url)),
    );
    const expected = FORWARDED_OPERATION_IDS.filter((id) => server.has(id)).sort();
    expect([...POWER_OPERATIONS].sort()).toEqual(expected);
  });
});

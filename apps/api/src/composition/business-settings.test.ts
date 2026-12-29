import type { Transaction } from '@fixora/platform-database';
import { expect, test } from 'vitest';

import { composeSettingStaffGrants } from './business-settings.js';

test('the decider is asked for business-setting.decide, the author for business-setting.draft', async () => {
  const asked: unknown[] = [];
  const port = composeSettingStaffGrants({
    lockActiveStaffGrant: (tx, userId, permission) => {
      asked.push([tx, userId, permission.key]);
      return Promise.resolve(permission.key === 'business-setting.decide');
    },
  });
  const tx = {} as Transaction;
  expect(await port.lockDeciderGrant(tx, 'decider')).toBe(true);
  expect(await port.drafterStillEligible(tx, 'author')).toBe(false);
  expect(asked).toEqual([
    [tx, 'decider', 'business-setting.decide'],
    [tx, 'author', 'business-setting.draft'],
  ]);
});

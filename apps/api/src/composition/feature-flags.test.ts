import type { PermissionDefinition } from '@fixora/platform-auth';
import type { Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import { composeFlagStaffGrants } from './feature-flags.js';

/**
 * FIX-PLAT-010 D-16 (re-review item 1): the composed `FlagStaffGrants` port asks Customer &
 * Identity about the right permission for each side of an approval, in the caller's transaction.
 */

describe('FIX-PLAT-010 composeFlagStaffGrants', () => {
  test('the approver check asks for feature-flag.decide, the proposer check for feature-flag.propose', async () => {
    const calls: [unknown, string, string][] = [];
    const port = composeFlagStaffGrants({
      lockActiveStaffGrant: (tx: Transaction, userId: string, permission: PermissionDefinition) => {
        calls.push([tx, userId, permission.key]);
        return Promise.resolve(permission.key === 'feature-flag.decide');
      },
    });
    const tx = {} as Transaction;
    await expect(port.lockApproverGrant(tx, 'approver-id')).resolves.toBe(true);
    await expect(port.proposerStillEligible(tx, 'proposer-id')).resolves.toBe(false);
    expect(calls).toEqual([
      [tx, 'approver-id', 'feature-flag.decide'],
      [tx, 'proposer-id', 'feature-flag.propose'],
    ]);
  });
});

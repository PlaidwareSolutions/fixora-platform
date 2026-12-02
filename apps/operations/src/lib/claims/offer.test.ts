import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CLAIM_STATUSES } from './claim-api';
import { STEP_TARGET, claimOffer, holdsPayout } from './offer';

/**
 * The offers (FIX-OPSW-009 D-4) and the contract test that holds them to the Trust & Risk claim
 * chain. The aggregate is read as text (a client holds no domain code); a state added or moved, or a
 * change to the withdrawable or evidence states, fails here until the offer changes with it.
 */
const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const CLAIM = readFileSync(
  join(ROOT, 'domains', 'trust-risk', 'src', 'domain', 'aggregates', 'claim.ts'),
  'utf8',
);

const listAfter = (name: string): string[] => {
  const start = CLAIM.indexOf(name);
  const body = CLAIM.slice(start, CLAIM.indexOf(']', start));
  return [...body.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1] ?? '');
};

describe('the claim offers (D-4)', () => {
  it('the states are the domain chain, in its order', () => {
    expect(listAfter('export const CLAIM_STATUSES')).toEqual([...CLAIM_STATUSES]);
  });

  it('each forward step moves to the next state of the chain', () => {
    const chain = [...CLAIM_STATUSES];
    for (const status of chain) {
      for (const action of claimOffer(status)) {
        if (action === 'withdraw' || action === 'evidence') continue;
        expect(STEP_TARGET[action], `${status} ${action}`).toBe(chain[chain.indexOf(status) + 1]);
      }
    }
    // every state but CLOSED offers the step to the next one (EVIDENCE_GATHERING through review)
    expect(chain.slice(1).map((s) => claimOffer(s).length > 0)).toEqual([
      true,
      true,
      true,
      true,
      false,
    ]);
  });

  it('withdrawal is offered exactly where the domain allows it', () => {
    const withdrawable = listAfter('export const WITHDRAWABLE_CLAIM_STATUSES');
    expect(withdrawable).toEqual(['OPEN', 'EVIDENCE_GATHERING']);
    for (const status of CLAIM_STATUSES) {
      expect(claimOffer(status).includes('withdraw'), status).toBe(withdrawable.includes(status));
    }
  });

  it('evidence is offered exactly where the domain accepts it', () => {
    expect(CLAIM).toMatch(
      /export function acceptsEvidence\(status: ClaimStatus\): boolean \{\s+return status === 'OPEN' \|\| status === 'EVIDENCE_GATHERING';/,
    );
    for (const status of CLAIM_STATUSES) {
      expect(claimOffer(status).includes('evidence'), status).toBe(
        status === 'OPEN' || status === 'EVIDENCE_GATHERING',
      );
    }
  });

  it('a closed claim offers nothing and is the only state that does not hold the payout (D-6)', () => {
    expect(claimOffer('CLOSED')).toEqual([]);
    expect(CLAIM_STATUSES.filter((s) => !holdsPayout(s))).toEqual(['CLOSED']);
  });
});

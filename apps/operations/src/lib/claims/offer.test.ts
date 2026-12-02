import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CLAIM_STATUSES } from './claim-api';
import { ACTION_KEY, STEP_TARGET, claimOffer, claimOfferFor, holdsPayout } from './offer';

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
    // every state from EVIDENCE_GATHERING to REMEDIATION offers the step to the next one, exactly
    for (const status of chain.slice(1, -1)) {
      const next = chain[chain.indexOf(status) + 1];
      const forward = claimOffer(status).filter(
        (a) => a !== 'withdraw' && a !== 'evidence' && STEP_TARGET[a] === next,
      );
      expect(forward, status).toHaveLength(1);
    }
    // OPEN moves on by its first evidence
    expect(claimOffer('OPEN')).toContain('evidence');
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

describe('the offers by key (D-4; presentation only, the server authorises each command)', () => {
  it('names the contract key of each action', () => {
    const contract = readFileSync(join(ROOT, 'contracts', 'api', 'openapi.yaml'), 'utf8');
    const OPERATION = {
      evidence: 'recordClaimEvidence',
      review: 'submitClaimForReview',
      decide: 'decideClaim',
      remediation: 'startClaimRemediation',
      close: 'closeClaim',
      withdraw: 'withdrawClaim',
    } as const;
    for (const [action, operation] of Object.entries(OPERATION)) {
      const at = contract.indexOf(`operationId: ${operation}\n`);
      expect(at, operation).toBeGreaterThan(-1);
      expect(/risk\.claim\.[a-z]+/.exec(contract.slice(at, at + 2500))?.[0]).toBe(
        ACTION_KEY[action as keyof typeof OPERATION],
      );
    }
  });

  it('offers only what the state allows and the list holds a key for', () => {
    expect(claimOfferFor('REVIEW', ['risk.claim.read', 'risk.claim.progress'])).toEqual([]);
    expect(claimOfferFor('REVIEW', ['risk.claim.decide'])).toEqual(['decide']);
    expect(claimOfferFor('EVIDENCE_GATHERING', ['risk.claim.progress'])).toEqual([
      'evidence',
      'review',
      'withdraw',
    ]);
  });
});

import { describe, expect, it } from 'vitest';

import type { AccessState, DenialState } from './access.js';
import { createDraftStore } from './drafts.js';
import { type ClientReport, createReporter } from './reporting.js';
import { afterAccessAnswer, nextStored } from './use-access.js';

/** FIX-MGMT-001 D8 (Operations amendment A-43): what an access answer does to what was typed. */
function world() {
  const drafts = createDraftStore(() => 1);
  drafts.set('policy-a:reason', 'typed');
  const reports: ClientReport[] = [];
  const reporter = createReporter((report) => reports.push(report));
  return { drafts, reporter, reports };
}
const denied = (state: DenialState): AccessState => ({ phase: 'denied', state, reference: 'r-1' });

describe('afterAccessAnswer', () => {
  it.each(['forbidden', 'not_registered', 'account_restricted'] as const)(
    'a refusal of the person (%s) clears the drafts and reports access_denied',
    (state) => {
      const { drafts, reporter, reports } = world();
      afterAccessAnswer(denied(state), { drafts, reporter }, '/manage/policies');
      expect(drafts.get('policy-a:reason')).toBeUndefined();
      expect(reports).toEqual([
        { kind: 'error', name: 'access_denied', route: '/manage', state, correlationId: 'r-1' },
      ]);
    },
  );

  it.each([
    'unavailable',
    'timeout',
    'offline',
    'second_factor_required',
    'session_expired',
  ] as const)('%s keeps the drafts (not a refusal of the person)', (state) => {
    const { drafts, reporter, reports } = world();
    afterAccessAnswer(denied(state), { drafts, reporter }, '/manage');
    expect(drafts.get('policy-a:reason')).toBe('typed');
    expect(reports).toHaveLength(1);
  });

  it('a grant changes nothing and reports nothing', () => {
    const { drafts, reporter, reports } = world();
    afterAccessAnswer({ phase: 'granted', permissions: [] }, { drafts, reporter }, '/manage');
    expect(drafts.get('policy-a:reason')).toBe('typed');
    expect(reports).toEqual([]);
  });
});

describe('nextStored: the epoch rule of the access hook (2b review)', () => {
  const GRANT: AccessState = { phase: 'granted', permissions: ['a.read'] };
  const DOWN: AccessState = { phase: 'denied', state: 'unavailable', reference: 'r' };
  const REFUSED: AccessState = { phase: 'denied', state: 'forbidden' };

  it('keeps the last grant, marked degraded, when the same person meets a server failure', () => {
    const first = nextStored(undefined, 1, GRANT);
    expect(nextStored(first, 1, DOWN)).toEqual({
      epoch: 1,
      access: { phase: 'granted', permissions: ['a.read'], degraded: 'unavailable' },
    });
  });

  it('never carries a grant over to a new person epoch', () => {
    const first = nextStored(undefined, 1, GRANT);
    expect(nextStored(first, 2, DOWN)).toEqual({ epoch: 2, access: DOWN });
  });

  it('replaces the grant with any refusal of the person', () => {
    const first = nextStored(undefined, 1, GRANT);
    expect(nextStored(first, 1, REFUSED)).toEqual({ epoch: 1, access: REFUSED });
  });
});

import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { waitlistStepText } from './waitlist-failure';

const STEPS = ['leave', 'withdraw-leave', 'withdraw'] as const;
const refused = (status: number): ApiFailure => ({
  kind: 'api',
  status,
  code: 'SOMETHING_NEW',
  message: 'm',
  retryable: false,
  details: {},
  correlationId: 'ref-1',
});

describe('what is said of a waitlist step that did not finish', () => {
  it('without a clear answer: not confirmed, never said to have failed', () => {
    for (const failure of [
      { kind: 'malformed', status: 200, correlationId: 'ref-1' } as const,
      { kind: 'timeout', correlationId: 'ref-1' } as const,
      { kind: 'network', correlationId: 'ref-1' } as const,
      refused(500),
    ]) {
      for (const step of STEPS) {
        const text = waitlistStepText(step, failure);
        expect(text).toContain('could not confirm whether');
        expect(text).not.toMatch(/could not remove|did not finish/);
      }
    }
  });
  it('refused: it did not happen', () => {
    for (const step of STEPS) {
      expect(waitlistStepText(step, refused(403))).toMatch(/could not remove|did not finish/);
    }
  });
});

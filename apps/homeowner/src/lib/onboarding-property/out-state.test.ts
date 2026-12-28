import { describe, expect, it } from 'vitest';

import { INITIAL_OUT_STATE, consentWithoutEntry, forNewAddress } from './out-state';

const failure = {
  state: 'unavailable' as const,
  failure: { kind: 'network' as const, correlationId: 'c' },
};

describe('the out-of-area state for a new address', () => {
  const stale = {
    consentChecked: true,
    consentGranted: true,
    joined: true,
    joinFailure: failure,
    joinUnconfirmed: true,
    createFailure: failure,
    areaServed: true,
  };

  it('clears the joined flag, failures, the ticked box and the served notice', () => {
    const next = forNewAddress(stale);
    expect(next.joined).toBe(false);
    expect(next.consentChecked).toBe(false);
    expect(next.joinFailure).toBeUndefined();
    expect(next.joinUnconfirmed).toBe(false);
    expect(next.createFailure).toBeUndefined();
    expect(next.areaServed).toBe(false);
  });

  it('keeps the granted consent, which is on record', () => {
    expect(forNewAddress(stale).consentGranted).toBe(true);
    expect(forNewAddress(INITIAL_OUT_STATE).consentGranted).toBe(false);
  });
});

describe('consent without a waitlist entry', () => {
  it('is true after a grant that was not followed by a join, whatever the box says', () => {
    expect(consentWithoutEntry({ ...INITIAL_OUT_STATE, consentGranted: true })).toBe(true);
    expect(
      consentWithoutEntry({ ...INITIAL_OUT_STATE, consentGranted: true, consentChecked: false }),
    ).toBe(true);
  });
  it('is false with no grant or once joined', () => {
    expect(consentWithoutEntry(INITIAL_OUT_STATE)).toBe(false);
    expect(consentWithoutEntry({ ...INITIAL_OUT_STATE, consentGranted: true, joined: true })).toBe(
      false,
    );
  });
});

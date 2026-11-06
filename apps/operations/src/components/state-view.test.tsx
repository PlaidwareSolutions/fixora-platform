import { describe, expect, it } from 'vitest';

import type { ScreenState } from '../lib/gate';
import { StateView } from './state-view';
import { render, testServices } from '../lib/test-services';

const STATES: readonly ScreenState[] = [
  'loading',
  'not_available',
  'sign_in_required',
  'signed_out',
  'provider_unavailable',
  'forbidden',
  'not_registered',
  'account_restricted',
  'second_factor_required',
  'session_expired',
  'unavailable',
  'offline',
  'timeout',
  'rate_limited',
  'unexpected',
];

describe('StateView', () => {
  it('gives every state its own heading, so no two states read the same', () => {
    const { services } = testServices();
    const headings = STATES.map((state) => {
      const markup = render(services, <StateView state={state} />);
      return /<h1>(.*?)<\/h1>/.exec(markup)?.[1];
    });
    expect(headings.every((h) => typeof h === 'string' && h.length > 0)).toBe(true);
    expect(new Set(headings).size).toBe(STATES.length);
  });

  it('never prints a message from the server: the copy is fixed, the state is the input', () => {
    const { services } = testServices();
    const markup = render(services, <StateView state="forbidden" reference="ref-1" />);
    expect(markup).toContain('data-state="forbidden"');
    expect(markup).toContain('ref-1');
  });
});

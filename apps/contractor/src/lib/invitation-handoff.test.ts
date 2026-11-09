import { describe, expect, it } from 'vitest';

import { handoffOf } from './invitation-handoff';

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOP-_'.slice(0, 43);
const ORIGIN = 'https://technician.example.test';

describe('handoffOf', () => {
  it('forwards the fragment as it is to the technician app, never as a query', () => {
    const result = handoffOf(`#token=${TOKEN}`, ORIGIN);
    expect(result).toEqual({
      kind: 'forward',
      url: `${ORIGIN}/organization-invitations/accept#token=${TOKEN}`,
    });
    expect(result.kind === 'forward' && result.url.includes('?')).toBe(false);
  });
  it('says so when there is no link, a malformed one, or no technician app configured', () => {
    expect(handoffOf('', ORIGIN)).toEqual({ kind: 'no_link' });
    expect(handoffOf('#token=short', ORIGIN)).toEqual({ kind: 'malformed' });
    expect(handoffOf(`#token=${TOKEN}&x=1`, ORIGIN)).toEqual({ kind: 'malformed' });
    expect(handoffOf(`#token=${TOKEN}`, undefined)).toEqual({ kind: 'not_configured' });
  });
});

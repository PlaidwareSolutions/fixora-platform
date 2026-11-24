import type { CommandOutcome } from '@fixora/api-client';
import { describe, expect, it, vi } from 'vitest';

import {
  ACCEPT_PATH,
  acceptBody,
  needsRegistration,
  readFragment,
  settle,
  stepOf,
  takeLink,
} from './invitation';

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOP-_'.slice(0, 43);

describe('readFragment', () => {
  it('has the issued path', () => {
    expect(ACCEPT_PATH).toBe('/organization-invitations/accept');
  });
  it('reads a 43-character base64url secret from #token=', () => {
    expect(TOKEN).toHaveLength(43);
    expect(readFragment(`#token=${TOKEN}`)).toEqual({ kind: 'token', token: TOKEN });
  });
  it('treats an empty fragment as no link', () => {
    expect(readFragment('')).toEqual({ kind: 'absent' });
    expect(readFragment('#')).toEqual({ kind: 'absent' });
  });
  it.each([
    '#token=short',
    `#token=${TOKEN}x`,
    `#token=${TOKEN.slice(0, 42)}!`,
    `#other=${TOKEN}`,
    `#${TOKEN}`,
    `#token=${TOKEN}&token=${TOKEN}`,
    `#token=${TOKEN}&x=1`,
  ])('refuses %s locally as malformed', (hash) => {
    expect(readFragment(hash)).toEqual({ kind: 'malformed' });
  });
});

describe('takeLink', () => {
  it('removes the fragment from the address, keeps the path and query, and puts nothing in history state', () => {
    const replaceState = vi.fn();
    const reading = takeLink(
      { hash: `#token=${TOKEN}`, pathname: ACCEPT_PATH, search: '?a=1' },
      { state: { framework: true }, replaceState },
    );
    expect(reading).toEqual({ kind: 'token', token: TOKEN });
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(replaceState).toHaveBeenCalledWith(null, '', `${ACCEPT_PATH}?a=1`);
    expect(JSON.stringify(replaceState.mock.calls)).not.toContain(TOKEN);
  });
  it('also clears a malformed fragment, and touches nothing when there is none', () => {
    const replaceState = vi.fn();
    takeLink({ hash: '#junk', pathname: ACCEPT_PATH, search: '' }, { state: null, replaceState });
    expect(replaceState).toHaveBeenCalledWith(null, '', ACCEPT_PATH);
    replaceState.mockClear();
    takeLink({ hash: '', pathname: ACCEPT_PATH, search: '' }, { state: null, replaceState });
    expect(replaceState).not.toHaveBeenCalled();
  });
});

describe('stepOf (the sign-in round-trip decision: sign in on the same page, secret in memory)', () => {
  it('waits for the link reading and the session', () => {
    expect(stepOf(undefined, 'signed_in', false, undefined)).toBe('loading');
    expect(stepOf('token', 'restoring', false, undefined)).toBe('loading');
    // a sign-in under way keeps the form mounted, so the code box shows once the code is sent
    expect(stepOf('token', 'signing_in', false, undefined)).toBe('sign_in');
  });
  it('asks a signed-out invitee to sign in on the page, and a signed-in one to confirm', () => {
    expect(stepOf('token', 'signed_out', false, undefined)).toBe('sign_in');
    expect(stepOf('token', 'unavailable', false, undefined)).toBe('sign_in');
    expect(stepOf('token', 'signed_in', false, undefined)).toBe('ready');
    expect(stepOf('token', 'signed_in', true, undefined)).toBe('accepting');
  });
  it('says to open the link again when there is no usable link, signed in or not', () => {
    expect(stepOf('absent', 'signed_in', false, undefined)).toBe('no_link');
    expect(stepOf('absent', 'signed_out', false, undefined)).toBe('no_link');
    expect(stepOf('malformed', 'signed_in', false, undefined)).toBe('malformed_link');
  });
  it('shows the settled outcome over everything else', () => {
    expect(stepOf('token', 'signed_in', false, 'joined')).toBe('joined');
    expect(stepOf('token', 'signed_in', false, 'not_valid')).toBe('not_valid');
  });
});

describe('settle', () => {
  const failure = (code: string, status = 422): CommandOutcome<unknown> => ({
    ok: false,
    state: 'validation',
    intent: { idempotencyKey: 'k', correlationId: 'c' },
    failure: {
      kind: 'api',
      status,
      code,
      message: 'x',
      retryable: false,
      details: {},
      correlationId: 'c',
    },
  });
  it('maps success, a replay included, to joined', () => {
    for (const replayed of [false, true]) {
      expect(
        settle({
          ok: true,
          data: {},
          replayed,
          intent: { idempotencyKey: 'k', correlationId: 'c' },
        }),
      ).toBe('joined');
    }
  });
  it('maps the single not-valid refusal to one outcome, and already-member to its own', () => {
    expect(settle(failure('IDENTITY_INVITATION_NOT_VALID'))).toBe('not_valid');
    expect(settle(failure('IDENTITY_ORGANIZATION_ALREADY_MEMBER', 409))).toBe('already_member');
  });
  it('keeps the secret for another try on anything else', () => {
    expect(settle(failure('DATABASE_UNAVAILABLE', 503))).toBe('retry');
    expect(settle(failure('API_ACTOR_NOT_REGISTERED', 403))).toBe('retry');
  });
});

describe('acceptBody', () => {
  it('is only the token', () => {
    expect(acceptBody(TOKEN)).toEqual({ token: TOKEN });
  });
});

describe('needsRegistration', () => {
  const refused = (state: string): CommandOutcome<unknown> =>
    ({
      ok: false,
      state,
      intent: { idempotencyKey: 'k', correlationId: 'c' },
      failure: {
        kind: 'api',
        status: 403,
        code: 'X',
        message: 'x',
        retryable: false,
        details: {},
        correlationId: 'c',
      },
    }) as unknown as CommandOutcome<unknown>;
  it('is true only for the not-registered state', () => {
    expect(needsRegistration(refused('not_registered'))).toBe(true);
    expect(needsRegistration(refused('forbidden'))).toBe(false);
    expect(needsRegistration(refused('validation'))).toBe(false);
  });
  it('is false for a success', () => {
    expect(
      needsRegistration({
        ok: true,
        data: {},
        replayed: false,
        intent: { idempotencyKey: 'k', correlationId: 'c' },
      }),
    ).toBe(false);
  });
});

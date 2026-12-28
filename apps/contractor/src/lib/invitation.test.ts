import type { ApiSuccess, OrganizationInvitationResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  INITIAL_INVITE,
  type InviteEvent,
  type InviteState,
  acceptanceUrl,
  invitedEmailValid,
  inviteReducer,
  linkOrigin,
  splitInvitation,
} from './invitation';
import { createReporter } from './reporting';

/** A made-up 43-character secret: the shape the server issues, not a real one. */
const SECRET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
const PATH = `/organization-invitations/accept#token=${SECRET}`;
const ORIGIN = 'https://contractor.example.test';
const ID = '88888888-8888-4888-8888-888888888888';

function answer(
  extra: Partial<OrganizationInvitationResponse> = {},
  replayed = false,
): ApiSuccess<OrganizationInvitationResponse> {
  return {
    ok: true,
    status: 201,
    replayed,
    correlationId: 'c',
    data: {
      organization_invitation_id: ID,
      organization_id: '33333333-3333-4333-8333-333333333333',
      role_keys: ['technician'],
      status: 'SENT',
      expires_at: '2026-11-16T00:00:00.000Z',
      acceptance_link: PATH,
      ...extra,
    },
  };
}

const run = (events: readonly InviteEvent[], from: InviteState = INITIAL_INVITE): InviteState =>
  events.reduce(inviteReducer, from);

describe('the one-time link (FIX-CON-004 D-3, D-4)', () => {
  it('builds the absolute link only from the exact path the server issues', () => {
    expect(acceptanceUrl(ORIGIN, PATH)).toBe(`${ORIGIN}${PATH}`);
    for (const odd of [
      undefined,
      '',
      `//evil.example/organization-invitations/accept#token=${SECRET}`,
      `https://evil.example/organization-invitations/accept#token=${SECRET}`,
      '/organization-invitations/accept#token=short',
      `/organization-invitations/accept?x=1#token=${SECRET}`,
      `/other#token=${SECRET}`,
    ]) {
      expect(acceptanceUrl(ORIGIN, odd), String(odd)).toBeUndefined();
    }
    expect(acceptanceUrl('javascript:alert(1)', PATH)).toBeUndefined();
    expect(acceptanceUrl(`${ORIGIN}/path`, PATH)).toBeUndefined();
  });

  it('removes the link from the answer a hook keeps, and hands it over separately', () => {
    const split = splitInvitation(answer(), ORIGIN);
    expect(split.link).toBe(`${ORIGIN}${PATH}`);
    expect(JSON.stringify(split.answer)).not.toContain(SECRET);
    expect('acceptance_link' in split.answer.data).toBe(false);
    expect(split.answer.data.organization_invitation_id).toBe(ID);
    expect(split.answer.data.expires_at).toBe('2026-11-16T00:00:00.000Z');
  });

  it('builds the link on the technician origin when it is configured, else on its own', () => {
    const TECH = 'https://technician.example.test';
    expect(linkOrigin(TECH, ORIGIN)).toBe(TECH);
    expect(linkOrigin(undefined, ORIGIN)).toBe(ORIGIN);
    expect(splitInvitation(answer(), linkOrigin(TECH, ORIGIN)).link).toBe(`${TECH}${PATH}`);
    expect(splitInvitation(answer(), linkOrigin(undefined, ORIGIN)).link).toBe(`${ORIGIN}${PATH}`);
  });

  it('shows no link for a replay, even if one were present', () => {
    const replay = splitInvitation(answer({}, true), ORIGIN);
    expect(replay.link).toBeUndefined();
    expect(splitInvitation(answer({ acceptance_link: undefined as never }), ORIGIN).link).toBe(
      undefined,
    );
  });
});

describe('the screen state: shown once, absent afterwards', () => {
  const shown = run([
    { type: 'started' },
    { type: 'slot_created' },
    {
      type: 'invited',
      invitationId: ID,
      expiresAt: '2026-11-16T00:00:00.000Z',
      link: `${ORIGIN}${PATH}`,
    },
  ]);

  it('holds the link in the shown view, and nowhere else', () => {
    expect(shown.view.kind).toBe('shown');
    expect(JSON.stringify(shown)).toContain(SECRET);
  });

  it('loses the link on done, on another invitation and on every failure', () => {
    for (const next of [
      inviteReducer(shown, { type: 'dismissed' }),
      inviteReducer(inviteReducer(shown, { type: 'dismissed' }), { type: 'another' }),
      inviteReducer(shown, { type: 'failed', failure: { step: 'cancel', state: 'unexpected' } }),
      inviteReducer(shown, { type: 'started' }),
    ]) {
      expect(JSON.stringify(next)).not.toContain(SECRET);
    }
    expect(inviteReducer(shown, { type: 'dismissed' }).view.kind).toBe('done');
  });

  it('starts empty, as after a reload', () => {
    expect(JSON.stringify(INITIAL_INVITE)).not.toContain('http');
    expect(INITIAL_INVITE.view.kind).toBe('idle');
    expect(INITIAL_INVITE.slotCreated).toBe(false);
  });

  it('turns an invitation with no link (a replay) into the link-lost view, never a shown link', () => {
    const lost = run([
      { type: 'started' },
      { type: 'invited', invitationId: ID, expiresAt: 'x', link: undefined },
    ]);
    expect(lost.view).toEqual({ kind: 'link_lost', invitationId: ID });
  });

  it('remembers the slot after the invitation call failed, so a retry does not create a second one', () => {
    const failed = run([
      { type: 'started' },
      { type: 'slot_created' },
      { type: 'failed', failure: { step: 'invite', state: 'unavailable' } },
    ]);
    expect(failed.slotCreated).toBe(true);
    expect(inviteReducer(failed, { type: 'started' }).slotCreated).toBe(true);
    // a finished invitation starts the next one with a new slot
    expect(inviteReducer(shown, { type: 'dismissed' }).slotCreated).toBe(false);
  });

  it('is never part of what the reporter accepts: a report carrying the link is dropped', () => {
    const seen: unknown[] = [];
    const reporter = createReporter((report) => seen.push(report));
    reporter.report({ kind: 'funnel', name: 'technician_invited', route: '/technicians/invite' });
    // the only free-text fields the reporter takes are validated; a link is not a safe value
    reporter.report({ kind: 'funnel', name: `${ORIGIN}${PATH}`, route: '/technicians/invite' });
    reporter.report({
      kind: 'funnel',
      name: 'technician_invited',
      route: '/technicians/invite',
      link: `${ORIGIN}${PATH}`,
    });
    expect(seen).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toContain(SECRET);
  });
});

describe('the invited person\u2019s address', () => {
  it('is one complete address, by the shape the server asks for', () => {
    for (const good of ['sam@example.test', ' Sam.Lee+work@example.test ']) {
      expect(invitedEmailValid(good), good).toBe(true);
    }
    for (const bad of ['', 'sam', '@example.test', 'sam@', 'a@b@c.test', 'a b@example.test']) {
      expect(invitedEmailValid(bad), bad).toBe(false);
    }
  });
});

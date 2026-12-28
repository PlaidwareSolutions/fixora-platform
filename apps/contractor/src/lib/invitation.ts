import type { ApiSuccess, ClientState, OrganizationInvitationResponse } from '@fixora/api-client';

/**
 * The invitation of a technician (FIX-CON-004). Pure: the parts of the flow that carry the one-time
 * link, kept out of React so the "shown once" semantics are proven without a DOM.
 *
 * The link is a secret (OD-W3-14 option A: the administrator copies it and sends it). The server
 * returns it once, in the first answer, and stores nothing from which it could be shown again. This
 * module therefore (a) removes it from the answer before any hook that keeps the answer sees it,
 * (b) accepts only the exact path the server issues, and (c) models the screen as a state whose link
 * exists only in the `shown` view and is gone from every other.
 */

/**
 * The partner role keys an invitation to technician work carries. Opaque (ADR-0012 R10): sent as
 * the server's catalog names them, looked up here and never compared against in a screen.
 */
export const INVITE_ROLE_KEYS: readonly string[] = Object.freeze(['technician']);

/**
 * Whether the text can be the invited person's address, by the server's own shape rule (one `@`, a
 * dot in the domain, no space, at most 254 characters). The server decides; this only keeps a slip of
 * the finger from being sent.
 */
export function invitedEmailValid(text: string): boolean {
  const email = text.trim();
  return email.length <= 254 && /^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/.test(email);
}

/** The path the server issues: the secret is the 43-character fragment (FIX-ID-007 D-10). */
const LINK_PATH = /^\/organization-invitations\/accept#token=[A-Za-z0-9_-]{43}$/;

/** The absolute link: the app's own origin plus the issued path; anything else is "no link". */
export function acceptanceUrl(origin: string, path: string | undefined): string | undefined {
  if (path === undefined || !LINK_PATH.test(path)) return undefined;
  return /^https?:\/\/[^/\s?#]+$/.test(origin) ? `${origin}${path}` : undefined;
}

/** What the invitation answer says without its link, which is never kept by a hook. */
export type InvitationFacts = Omit<OrganizationInvitationResponse, 'acceptance_link'>;

export interface SplitAnswer {
  /** The answer with `acceptance_link` removed: safe to hand to a hook that stores outcomes. */
  readonly answer: ApiSuccess<InvitationFacts>;
  /** The link to show, only when this is the first answer (a replay carries none). */
  readonly link: string | undefined;
}

/**
 * The origin the acceptance link is built on: the technician app's when it is configured (the
 * link then opens the acceptance screen directly), otherwise this app's own, whose bounce page
 * forwards the person (links issued before the setting existed rely on that).
 */
export function linkOrigin(technicianAppOrigin: string | undefined, ownOrigin: string): string {
  return technicianAppOrigin ?? ownOrigin;
}

export function splitInvitation(
  answer: ApiSuccess<OrganizationInvitationResponse>,
  origin: string,
): SplitAnswer {
  const { acceptance_link: path, ...facts } = answer.data;
  return {
    answer: { ...answer, data: facts },
    link: answer.replayed ? undefined : acceptanceUrl(origin, path),
  };
}

export interface Failure {
  readonly step: 'slot' | 'invite' | 'cancel';
  readonly state: ClientState;
  readonly reference?: string;
  /** The invitation a failed cancel was about (an id, not a secret). */
  readonly invitationId?: string;
}

export type InviteView =
  | { readonly kind: 'idle' }
  | { readonly kind: 'working' }
  | {
      readonly kind: 'shown';
      readonly link: string;
      readonly expiresAt: string;
      readonly invitationId: string;
    }
  /** The invitation exists but its link cannot be shown again (a replay). */
  | { readonly kind: 'link_lost'; readonly invitationId: string }
  | { readonly kind: 'done' }
  | { readonly kind: 'failed'; readonly failure: Failure };

export interface InviteState {
  /** Whether the technician slot of this invitation exists, so a retry does not create another. */
  readonly slotCreated: boolean;
  readonly view: InviteView;
}

export const INITIAL_INVITE: InviteState = Object.freeze({
  slotCreated: false,
  view: Object.freeze({ kind: 'idle' as const }),
});

export type InviteEvent =
  | { readonly type: 'started' }
  | { readonly type: 'slot_created' }
  | {
      readonly type: 'invited';
      readonly invitationId: string;
      readonly expiresAt: string;
      readonly link: string | undefined;
    }
  | { readonly type: 'failed'; readonly failure: Failure }
  | { readonly type: 'dismissed' }
  | { readonly type: 'another' };

/**
 * The only way a link enters the state is an `invited` event that carries one, and the only views
 * that hold it are `shown`; `dismissed`, `another` and every failure leave none.
 */
export function inviteReducer(state: InviteState, event: InviteEvent): InviteState {
  switch (event.type) {
    case 'started':
      return { slotCreated: state.slotCreated, view: { kind: 'working' } };
    case 'slot_created':
      return { slotCreated: true, view: { kind: 'working' } };
    case 'invited':
      return {
        slotCreated: true,
        view:
          event.link === undefined
            ? { kind: 'link_lost', invitationId: event.invitationId }
            : {
                kind: 'shown',
                link: event.link,
                expiresAt: event.expiresAt,
                invitationId: event.invitationId,
              },
      };
    case 'failed':
      return { slotCreated: state.slotCreated, view: { kind: 'failed', failure: event.failure } };
    case 'dismissed':
      return { slotCreated: false, view: { kind: 'done' } };
    case 'another':
      return INITIAL_INVITE;
  }
}

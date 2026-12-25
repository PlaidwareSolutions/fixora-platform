import type { ApiSuccess, OrganizationInvitationResponse } from '@fixora/api-client';

/**
 * The invitation of a company's first administrator (FIX-OPSW-007 Part 2, P2-4), as the contractor
 * app's own invitation (FIX-CON-004). Pure: the parts of the flow that carry the one-time link, kept
 * out of React so the "shown once" rule is proved without a browser.
 *
 * The link is a secret. The server returns it once, in the first answer, and stores nothing from
 * which it could be shown again. This module (a) takes it out of the answer before anything that
 * keeps the answer sees it, (b) accepts only the exact path the server issues, and (c) models the
 * panel as a state whose link exists only in the `shown` view and is gone from every other.
 */

/** The path the server issues: the secret is the 43-character fragment (FIX-ID-007 D-10). */
const LINK_PATH = /^\/organization-invitations\/accept#token=[A-Za-z0-9_-]{43}$/;

/** What the invitation answer says without its link. */
export type InvitationFacts = Omit<OrganizationInvitationResponse, 'acceptance_link'>;

export interface SplitInvitation {
  /** The answer without the link: safe for whatever stores outcomes. */
  readonly answer: ApiSuccess<InvitationFacts>;
  /** The issued path, only in the first answer (a replay carries none). */
  readonly path: string | undefined;
}

export function splitInvitation(
  answer: ApiSuccess<OrganizationInvitationResponse>,
): SplitInvitation {
  const { acceptance_link: path, ...facts } = answer.data;
  return {
    answer: { ...answer, data: facts },
    path: !answer.replayed && path !== undefined && LINK_PATH.test(path) ? path : undefined,
  };
}

/**
 * What staff copy: the whole address when the contractor app's own is configured, otherwise the path
 * alone. An address is never guessed.
 */
export const linkToShow = (path: string, contractorAppOrigin: string | undefined): string =>
  contractorAppOrigin === undefined ? path : `${contractorAppOrigin}${path}`;

export type InvitationView =
  | { readonly kind: 'idle' }
  | {
      readonly kind: 'shown';
      readonly path: string;
      readonly invitationId: string;
      readonly expiresAt: string;
    }
  /** The invitation exists and its link never reached this screen. */
  | { readonly kind: 'lost'; readonly invitationId: string }
  /** The link was put away, by the person or because the page or the session went. */
  | { readonly kind: 'done'; readonly invitationId: string; readonly expiresAt: string };

export type InvitationEvent =
  | {
      readonly type: 'invited';
      readonly invitationId: string;
      readonly expiresAt: string;
      readonly path: string | undefined;
    }
  /** The person copied it, signed out (here or in another tab) or left the page. */
  | { readonly type: 'put_away' }
  | { readonly type: 'cancelled' }
  | { readonly type: 'another' };

export const NO_INVITATION: InvitationView = Object.freeze({ kind: 'idle' });

/** A link enters only through `invited`, and only `shown` holds one. */
export function invitationReducer(view: InvitationView, event: InvitationEvent): InvitationView {
  switch (event.type) {
    case 'invited': {
      const { path, invitationId, expiresAt } = event;
      return path === undefined
        ? { kind: 'lost', invitationId }
        : { kind: 'shown', path, invitationId, expiresAt };
    }
    case 'put_away':
      return view.kind === 'shown'
        ? { kind: 'done', invitationId: view.invitationId, expiresAt: view.expiresAt }
        : view;
    case 'cancelled':
    case 'another':
      return NO_INVITATION;
  }
}

/**
 * The hand-off of an organization invitation link to the technician app (Invitation acceptance
 * D7). The acceptance screen lives in the technician app; the link an administrator sends is built
 * on this app's origin (FIX-CON-004), so this app serves the same path as a one-page bounce. The
 * secret is in the URL fragment, which a redirect does not carry, so the page carries it in the
 * browser. The fragment is shape-checked, forwarded as it is, never stored and never reported.
 */
export const ACCEPT_PATH = '/organization-invitations/accept';

const FRAGMENT = /^#token=[A-Za-z0-9_-]{43}$/;

export type Handoff =
  | { readonly kind: 'forward'; readonly url: string }
  | { readonly kind: 'no_link' }
  | { readonly kind: 'malformed' }
  | { readonly kind: 'not_configured' };

export function handoffOf(hash: string, technicianOrigin: string | undefined): Handoff {
  if (hash === '' || hash === '#') return { kind: 'no_link' };
  if (!FRAGMENT.test(hash)) return { kind: 'malformed' };
  if (technicianOrigin === undefined) return { kind: 'not_configured' };
  return { kind: 'forward', url: `${technicianOrigin}${ACCEPT_PATH}${hash}` };
}

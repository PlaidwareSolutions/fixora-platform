import { createHash, createHmac, randomBytes } from 'node:crypto';

/**
 * The acceptance secret of an organization invitation (FIX-ID-007; OD-W3-14 option A: the inviter
 * copies a one-time link). 256 random bits, base64url (43 characters). Only its SHA-256 (hex) is
 * stored; the secret is returned once to the inviter and is kept in no log, event, audit row or
 * report. A secret with 256 bits of entropy needs no salt or slow hash: the hash only has to be
 * unguessable to invert, and a lookup by hash is exact.
 */

export const INVITATION_SECRET_BYTES = 32;

const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function generateInvitationSecret(bytes: (size: number) => Buffer = randomBytes): string {
  return bytes(INVITATION_SECRET_BYTES).toString('base64url');
}

/** True for a value shaped like a secret; says nothing about whether it was ever issued. */
export function isInvitationSecret(value: unknown): value is string {
  return typeof value === 'string' && SECRET_PATTERN.test(value);
}

export function hashInvitationSecret(secret: string): string {
  if (!isInvitationSecret(secret)) {
    throw new TypeError('hashInvitationSecret: not an invitation secret');
  }
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

const INVITEE_DIGEST_LABEL = 'fixora.organization-invitation.invitee.v1\n';

/**
 * Whom an invitation is for: an HMAC-SHA-256 (hex) of the invited address under the link's own
 * secret. The secret is stored nowhere, so the stored digest gives the address to nobody who reads
 * the database, not even by trying addresses; only the link itself can be compared with it.
 *
 * The letters A to Z compare without their case, because a person typed the address; nothing else is
 * changed. Other characters are never folded: some of them fold into an ASCII letter, and two
 * addresses would then be one.
 */
export function invitationInviteeDigest(secret: string, address: string): string {
  if (!isInvitationSecret(secret)) {
    throw new TypeError('invitationInviteeDigest: not an invitation secret');
  }
  const folded = address.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  return createHmac('sha256', secret)
    .update(INVITEE_DIGEST_LABEL)
    .update(folded, 'utf8')
    .digest('hex');
}

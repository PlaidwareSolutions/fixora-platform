import { describe, expect, test } from 'vitest';

import { generateInvitationSecret, invitationInviteeDigest } from './invitation-secret.js';

describe('whom an invitation is for', () => {
  const secret = 'S'.repeat(43);
  const digest = (address: string) => invitationInviteeDigest(secret, address);

  test('is the same for the same address, whatever the case of A to Z', () => {
    expect(digest('Person@Example.test')).toBe(digest('pERSON@eXAMPLE.TEST'));
    expect(digest('person@example.test')).toMatch(/^[0-9a-f]{64}$/);
  });

  test('differs for every other address, one that only looks or folds alike included', () => {
    const invited = digest('kim@example.test');
    for (const other of [
      'kim@example.tes',
      'kim+1@example.test',
      ' kim@example.test',
      // KELVIN SIGN: toLowerCase() makes it a "k"
      '\u212Aim@example.test',
      // CYRILLIC SMALL LETTER HA in the domain
      'kim@e\u0445ample.test',
      '',
    ]) {
      expect(digest(other), other).not.toBe(invited);
    }
  });

  test('says nothing without the secret of the link: another link gives another value', () => {
    expect(invitationInviteeDigest(generateInvitationSecret(), 'kim@example.test')).not.toBe(
      invitationInviteeDigest(generateInvitationSecret(), 'kim@example.test'),
    );
    expect(() => invitationInviteeDigest('short', 'kim@example.test')).toThrow(TypeError);
    try {
      invitationInviteeDigest('short', 'kim@example.test');
    } catch (error) {
      expect(String(error)).not.toMatch(/kim|short/);
    }
  });
});

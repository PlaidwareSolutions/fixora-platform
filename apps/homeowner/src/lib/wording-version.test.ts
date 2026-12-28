import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { WAITLIST_CONSENT_VERSION, WAITLIST_COPY } from './onboarding-property/waitlist-copy';
import { TERMS_DRAFT, TERMS_PLACEHOLDER } from './onboarding';
import { CONSENTS_BEING_PREPARED, CONSENT_COPY, CONSENT_WORDING } from './privacy/copy';
import { wordingVersion } from './wording-version';

const digest = (text: unknown): string =>
  createHash('sha256').update(JSON.stringify(text)).digest('hex').slice(0, 12);

/**
 * A person's acceptance or consent is recorded with a version. When this fails, the words changed:
 * give them the next version and write the new pair here, never the new digest alone.
 */
describe('the words a person agrees to and the version it is recorded with', () => {
  it.each([
    [
      'terms',
      TERMS_PLACEHOLDER.version,
      TERMS_DRAFT,
      'placeholder-1-not-for-release',
      '8f2e996f3867',
    ],
    [
      'waitlist',
      WAITLIST_CONSENT_VERSION,
      WAITLIST_COPY,
      'waitlist-consent-placeholder-1-not-for-release',
      'a28b61c7207f',
    ],
    [
      'privacy consents',
      wordingVersion(CONSENT_WORDING),
      [CONSENT_COPY, CONSENTS_BEING_PREPARED],
      'privacy-placeholder-not-for-release/1',
      '27213099deeb',
    ],
  ])('%s', (_name, version, words, expectedVersion, expectedDigest) => {
    expect([version, digest(words)]).toEqual([expectedVersion, expectedDigest]);
    expect(version.length).toBeLessThanOrEqual(64);
  });
});

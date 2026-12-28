import { createHash } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import { placeholderCaptureWording } from './capture-requirements.js';
import { placeholderIntakeQuestionSet } from './intake-questions.js';
import { placeholderResultWording } from './result-wording.js';
import { placeholderStatusWording } from './status-wording.js';

// what a question means (`meaning`) is no text and never leaves the server: not part of the wording
const digest = (set: object): string =>
  createHash('sha256')
    .update(JSON.stringify(set, (key, value: unknown) => (key === 'meaning' ? undefined : value)))
    .digest('hex')
    .slice(0, 12);

/**
 * A household reads these texts, and an answer or a consent is tied to their version. When this
 * fails, a text or a key changed: give the set its next version and write the new pair here, never
 * the new digest alone.
 */
describe('each draft wording set and its version', () => {
  test.each([
    ['intake', placeholderIntakeQuestionSet(), 2, '94e6adaa120f'],
    ['capture', placeholderCaptureWording(), 2, '4fb7733022e0'],
    ['status', placeholderStatusWording(), 2, 'cdb159a83a88'],
    ['result', placeholderResultWording(), 2, '4a3c00e5fbb3'],
  ])('%s', (_name, { version, ...words }, expectedVersion, expectedDigest) => {
    expect([version, digest(words)]).toEqual([expectedVersion, expectedDigest]);
  });
});

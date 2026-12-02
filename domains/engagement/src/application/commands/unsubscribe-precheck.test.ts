import { createHash } from 'node:crypto';

import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { composeEngagementApplication } from '../../contracts/application.js';
import {
  issueUnsubscribeToken,
  readUnsubscribeKeyring,
} from '../../domain/value-objects/unsubscribe-token.js';

/**
 * FIX-ENG-007 plan section 9 (security review M1): a token that does not verify is refused before
 * the command's transaction opens, so an anonymous caller without a validly signed link takes no
 * database connection. A token that verifies reaches the database.
 */
// test-only keys, generated for this file; never a deployment's
const key = (label: string) => createHash('sha256').update(`precheck ${label}`).digest('base64');
const keyring = readUnsubscribeKeyring(`k1:${key('k1')}`);
const other = readUnsubscribeKeyring(`k1:${key('other')}`);
const NOTICE = '0b1f6a52-3c1e-4d7a-9b61-5f2e8c9d0a11';

function compose(withLinks: boolean) {
  let opened = 0;
  const application = composeEngagementApplication({
    database: {
      transaction: () => {
        opened += 1;
        return Promise.reject(new Error('the database was reached'));
      },
    } as never,
    logger: createLogger({
      identity: { service_name: 'fixora-api', service_version: 't', environment: 'development' },
      sink: createMemorySink(),
    }),
    outbox: { append: () => Promise.resolve() } as never,
    ...(withLinks
      ? {
          unsubscribeLinks: { keyring, lifetimeSeconds: null, baseUrl: null, postUrl: null },
        }
      : {}),
  });
  return { application, opened: () => opened };
}
const token = (ring = keyring, issuedAt = new Date()) =>
  issueUnsubscribeToken(ring, { notificationId: NOTICE, issuedAt, lifetimeSeconds: 60 });

describe('the unsubscribe link is verified before any transaction opens', () => {
  test('a malformed, forged or expired token, and any token with no keyring composed, opens no transaction', async () => {
    const { application, opened } = compose(true);
    for (const bad of [
      undefined,
      'x',
      42,
      token(other),
      `${token()}x`,
      token(keyring, new Date(Date.now() - 3_600_000)),
    ]) {
      await expect(application.unsubscribeFromMarketing({ token: bad })).rejects.toMatchObject({
        code: 'ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID',
      });
    }
    expect(opened()).toBe(0);
    const bare = compose(false);
    await expect(
      bare.application.unsubscribeFromMarketing({ token: token() }),
    ).rejects.toMatchObject({ code: 'ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID' });
    expect(bare.opened()).toBe(0);
  });

  test('a token that verifies reaches the database (the command stays the authority)', async () => {
    const { application, opened } = compose(true);
    await expect(application.unsubscribeFromMarketing({ token: token() })).rejects.toThrow(
      'the database was reached',
    );
    expect(opened()).toBe(1);
  });
});

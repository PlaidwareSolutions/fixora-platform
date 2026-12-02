import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import * as publicContract from './public.js';

const strip = (file: string): string =>
  readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );

describe('FIX-ENG-001 public contract surface (AC-3, AC-4)', () => {
  test('the runtime exports are the closed vocabularies and nothing else', () => {
    expect(Object.keys(publicContract).sort()).toEqual([
      'DELIVERY_CHANNELS',
      'NOTIFICATION_STATES',
      'REVIEW_STATES',
    ]);
  });

  test('the source names no repository, row, SQL, Transaction or infrastructure module', () => {
    expect(strip('./public.ts')).not.toMatch(
      /Repository|Transaction|infrastructure|\bRow\b|\.sql\b|platform-database/,
    );
  });

  test('the source exports no provider reference, template wording, address or score', () => {
    expect(strip('./public.ts')).not.toMatch(
      /Provider|BodyText|SubjectText|Address|Email[A-Z]|Phone|Score|Rating/,
    );
  });

  test('FIX-ENG-002: the DTOs are published as types only, and no command, port or permission is', () => {
    const source = strip('./public.ts');
    const dto = source.slice(source.indexOf('Dto') - 200);
    expect(dto).toMatch(
      /^[\s\S]*export type \{[\s\S]*\} from '\.\.\/domain\/aggregates\/dto\.js';\s*$/,
    );
    expect(source).not.toMatch(/application\/|Permission|Port\b|Command/);
  });

  test('FIX-ENG-004: the events entry exports the registered identities (eight since FIX-ENG-008) and the consumed types only', async () => {
    const events = await import('./events.js');
    expect(Object.keys(events).sort()).toEqual([
      'CONSUMED_EVENT_TYPES',
      'ENGAGEMENT_EVENTS',
      'ENGAGEMENT_EVENT_AGGREGATES',
      'ENGAGEMENT_PRODUCER',
      'NOTIFICATION_CREATED',
      'NOTIFICATION_DELIVERED',
      'NOTIFICATION_FAILED',
      'NOTIFICATION_SENT',
      'REFERRAL_CREATED',
      'REVIEW_REQUESTED',
      'REVIEW_SUBMITTED',
      'SUPPRESSION_CREATED',
    ]);
    expect(events.ENGAGEMENT_EVENTS.map((e) => e.eventType)).toEqual([
      'fixora.engagement.notification_created',
      'fixora.engagement.notification_sent',
      'fixora.engagement.notification_delivered',
      'fixora.engagement.notification_failed',
      'fixora.engagement.review_requested',
      'fixora.engagement.review_submitted',
      'fixora.engagement.suppression_created',
      'fixora.engagement.referral_created',
    ]);
  });
});

import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { STAFF_SESSION_RULES } from '../http/staff-access.js';
import {
  EVENT_REDELIVER,
  EVENT_REDELIVERY_PERMISSIONS,
  eventRedeliveryRoutes,
  readRedeliveryBody,
} from './event-redeliveries.js';

const EVENT = '0F6A9A3E-6C2B-4F0E-9B1A-00000000E001';

function fields(body: unknown): unknown {
  try {
    readRedeliveryBody(body);
  } catch (error) {
    if (isAppError(error) && error.code === 'EVENT_REDELIVERY_REQUEST_INVALID') {
      return (error.details as { fields: unknown }).fields;
    }
    throw error;
  }
  return 'accepted';
}

describe('G-PLAT-EVT-REDELIVER-1 the redelivery request body', () => {
  test('accepts exactly event_id, consumer and reason, lower-casing the event id', () => {
    expect(
      readRedeliveryBody({
        event_id: EVENT,
        consumer: 'commerce.claim-closed',
        reason: 'Exhausted while the database was down.\nTicket internal.',
      }),
    ).toEqual({
      eventId: EVENT.toLowerCase(),
      consumer: 'commerce.claim-closed',
      reason: 'Exhausted while the database was down.\nTicket internal.',
    });
  });

  test('names every bad field at once and refuses an unknown one', () => {
    expect(fields(null)).toEqual(['body']);
    expect(fields([])).toEqual(['body']);
    expect(fields({})).toEqual(['consumer', 'event_id', 'reason']);
    expect(fields({ event_id: 'x', consumer: 'commerce', reason: ' ', extra: 1 })).toEqual([
      'consumer',
      'event_id',
      'extra',
      'reason',
    ]);
    expect(
      fields({ event_id: EVENT, consumer: 'commerce.claim-closed', reason: 'a'.repeat(501) }),
    ).toEqual(['reason']);
    expect(
      fields({ event_id: EVENT, consumer: 'commerce.claim-closed', reason: 'bell\u0007' }),
    ).toEqual(['reason']);
    expect(
      fields({ event_id: EVENT, consumer: 'event-consumer:commerce.claim-closed', reason: 'r' }),
    ).toEqual(['consumer']);
  });
});

describe('the routes', () => {
  const routes = eventRedeliveryRoutes({
    redeliveries: {
      request: () => Promise.reject(new Error('unused')),
      read: () => Promise.reject(new Error('unused')),
      restartParked: () => Promise.reject(new Error('unused')),
    },
  });

  test('the request is an idempotent staff power action under event.redeliver; the read a staff read under job-failure.read', () => {
    const [post, get] = routes;
    expect(post).toMatchObject({
      method: 'POST',
      path: '/api/v1/manage/event-redeliveries',
      operationId: 'requestEventRedelivery',
      idempotency: 'required',
      body: 'json',
    });
    expect(post?.access).toMatchObject({
      ...STAFF_SESSION_RULES,
      recentAuthentication: true,
    });
    expect(post?.access?.permission.key).toBe('event.redeliver');
    expect(get).toMatchObject({
      method: 'GET',
      path: '/api/v1/manage/event-redeliveries/:redeliveryId',
      operationId: 'getEventRedelivery',
    });
    expect(get?.access?.permission.key).toBe('job-failure.read');
    expect(get?.access?.recentAuthentication ?? false).toBe(false);
    // G-PROD-006-2: the restart is held to exactly the rule of the redelivery request
    const restart = routes[2];
    expect(restart).toMatchObject({
      method: 'POST',
      path: '/api/v1/manage/event-restarts',
      operationId: 'restartParkedEvent',
      idempotency: 'required',
      body: 'json',
    });
    expect(restart?.access).toEqual(post?.access);
    expect(EVENT_REDELIVERY_PERMISSIONS).toEqual([
      { permission: EVENT_REDELIVER, resourceType: null },
    ]);
  });
});

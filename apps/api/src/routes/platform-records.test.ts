import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import type { ApiRequest } from '../http/router.js';
import {
  isRealInstant,
  platformRecordRoutes,
  readAuditEventQuery,
  readJobFailureQuery,
  readRevealReason,
  revealedAuditId,
} from './platform-records.js';

/**
 * FIX-PLAT-009 (plan D-2, D-3, D-8; review round items 1, 2 and 4): the closed query of the two
 * staff reads, over a bare request; the route table holds GET only.
 */

const request = (query: string): ApiRequest =>
  ({ query: new URLSearchParams(query) }) as unknown as ApiRequest;

function refusedFields(read: () => unknown): unknown {
  try {
    read();
  } catch (error) {
    if (isAppError(error) && error.code === 'PLATFORM_RECORD_QUERY_INVALID') {
      return (error.details as { fields: unknown }).fields;
    }
    throw error;
  }
  throw new Error('expected a refusal');
}

const UPPER = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';

describe('the closed query', () => {
  test.each(['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'])(
    'an inherited name (%s) is an unknown parameter on both routes',
    (key) => {
      expect(refusedFields(() => readAuditEventQuery(request(`${key}=x`)))).toEqual(['query']);
      expect(refusedFields(() => readJobFailureQuery(request(`${key}=x`)))).toEqual(['query']);
    },
  );

  test('a uuid filter accepts any case and is lower-cased before binding', () => {
    expect(
      readAuditEventQuery(
        request(`actor_id=${UPPER}&resource_type=work_order&resource_id=${UPPER}&after=${UPPER}`),
      ),
    ).toEqual({
      actorId: UPPER.toLowerCase(),
      resource: { type: 'work_order', id: UPPER.toLowerCase() },
      after: UPPER.toLowerCase(),
    });
    expect(
      readJobFailureQuery(request(`entity_type=DiagnosticCase&entity_id=${UPPER}&after=${UPPER}`)),
    ).toEqual({
      entity: { type: 'DiagnosticCase', id: UPPER.toLowerCase() },
      after: UPPER.toLowerCase(),
    });
  });

  test.each([
    '2026-02-30T00:00:00Z',
    '2026-02-29T00:00:00Z',
    '2026-13-01T00:00:00Z',
    '2026-04-31T00:00:00Z',
    '2026-01-01T24:00:00Z',
    '2026-01-01T23:60:00Z',
    '2026-01-01T23:59:60Z',
    '2026-01-01T00:00:00+24:00',
    '2026-01-01T00:00:00+01:60',
    '2026-01-01',
    '2026-01-01T00:00:00',
  ])('an instant that names no real moment (%s) is refused, not rolled over', (value) => {
    expect(isRealInstant(value)).toBe(false);
    expect(
      refusedFields(() =>
        readAuditEventQuery(request(`occurred_from=${encodeURIComponent(value)}`)),
      ),
    ).toEqual(['occurred_from']);
    expect(
      refusedFields(() =>
        readJobFailureQuery(request(`failed_before=${encodeURIComponent(value)}`)),
      ),
    ).toEqual(['failed_before']);
  });

  test.each(['2028-02-29T00:00:00Z', '2026-11-28T23:59:59.999Z', '2026-11-28T18:00:00-06:00'])(
    'a real instant (%s) is accepted',
    (value) => {
      expect(isRealInstant(value)).toBe(true);
      expect(
        readAuditEventQuery(request(`occurred_from=${encodeURIComponent(value)}`)).occurredFrom,
      ).toEqual(new Date(value));
    },
  );

  test('a repeated parameter, a half pair and an inverted window are named together', () => {
    expect(
      refusedFields(() =>
        readAuditEventQuery(
          request(
            `action=a.b&action=c.d&resource_id=${UPPER}&occurred_from=2026-02-01T00:00:00Z&occurred_before=2026-01-01T00:00:00Z`,
          ),
        ),
      ),
    ).toEqual(['action', 'occurred_before', 'occurred_from', 'resource_id', 'resource_type']);
  });

  test('an area alone (a resource type with no id) is a filter (FIX-MGMT-013 D-2)', () => {
    expect(readAuditEventQuery(request('resource_type=policy_version'))).toEqual({
      resource: { type: 'policy_version' },
    });
    expect(refusedFields(() => readAuditEventQuery(request('resource_type=Policy')))).toEqual([
      'resource_type',
    ]);
  });
});

const revealRequest = (auditId: string | undefined, body: unknown): ApiRequest =>
  ({
    params: auditId === undefined ? {} : { auditId },
    body,
  }) as unknown as ApiRequest;

function refusalOf(read: () => unknown): { code: string; details: unknown } {
  try {
    read();
  } catch (error) {
    if (isAppError(error)) return { code: error.code, details: error.details };
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('the reveal (FIX-MGMT-013 D-4, D-5)', () => {
  test('the path id is a uuid, lower-cased; anything else is an unknown row', () => {
    expect(revealedAuditId(revealRequest(UPPER, {}))).toBe(UPPER.toLowerCase());
    for (const bad of [undefined, 'x', `${UPPER}x`, "' OR 1=1"]) {
      expect(refusalOf(() => revealedAuditId(revealRequest(bad, {}))).code).toBe(
        'PLATFORM_RECORD_NOT_FOUND',
      );
    }
  });

  test('the body is exactly { reason } with the staff reason bounds', () => {
    expect(readRevealReason(revealRequest(UPPER, { reason: 'Complaint 12 review' }))).toBe(
      'Complaint 12 review',
    );
    expect(readRevealReason(revealRequest(UPPER, { reason: 'x'.repeat(500) }))).toHaveLength(500);
    const cases: [unknown, string[]][] = [
      [undefined, ['reason']],
      [null, ['reason']],
      [[], ['reason']],
      ['why', ['reason']],
      [{}, ['reason']],
      [{ reason: '   ' }, ['reason']],
      [{ reason: 'x'.repeat(501) }, ['reason']],
      [{ reason: 'line\nbreak' }, ['reason']],
      [{ reason: 'next\u0085line' }, ['reason']],
      [{ reason: 7 }, ['reason']],
      [{ reason: 'fine', extra: 1 }, ['extra']],
    ];
    for (const [body, fields] of cases) {
      expect(refusalOf(() => readRevealReason(revealRequest(UPPER, body)))).toEqual({
        code: 'PLATFORM_RECORD_REASON_REQUIRED',
        details: { fields },
      });
    }
  });
});

describe('the route table', () => {
  test('two GET routes and the one reveal under /manage, nothing else', () => {
    const routes = platformRecordRoutes({
      reads: {
        listAuditEvents: () => Promise.reject(new Error('unused')),
        listJobFailures: () => Promise.reject(new Error('unused')),
        revealAuditEvent: () => Promise.reject(new Error('unused')),
      },
    });
    expect(routes.map((route) => [route.method, route.path, route.operationId])).toEqual([
      ['GET', '/api/v1/manage/audit', 'listAuditEvents'],
      ['GET', '/api/v1/manage/job-failures', 'listJobFailures'],
      ['POST', '/api/v1/manage/audit/:auditId/reveal', 'revealAuditEvent'],
    ]);
  });

  test('the reveal is a staff power action on its own key; the reads are not power actions', () => {
    const routes = platformRecordRoutes({
      reads: {
        listAuditEvents: () => Promise.reject(new Error('unused')),
        listJobFailures: () => Promise.reject(new Error('unused')),
        revealAuditEvent: () => Promise.reject(new Error('unused')),
      },
    });
    const access = Object.fromEntries(routes.map((route) => [route.operationId, route.access]));
    expect(access.revealAuditEvent).toMatchObject({
      permission: { key: 'audit-event.reveal' },
      recentAuthentication: true,
    });
    expect(access.listAuditEvents?.recentAuthentication).not.toBe(true);
    expect(access.listJobFailures?.recentAuthentication).not.toBe(true);
  });
});

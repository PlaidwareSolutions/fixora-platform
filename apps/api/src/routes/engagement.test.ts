import { describe, expect, test } from 'vitest';

import { stubEngagementRoutes } from '../test-support/domains.js';
import { engagementRoutes } from './engagement.js';

/**
 * FIX-ENG-002 plan sections 4 and 6, D-10, D-20, and FIX-HO-014 plan P4-6: the eight routes, their
 * permission keys, the
 * recipient routes checked on the caller's own user resource, the staff routes under `/manage`, the
 * POSTs idempotent with the bounded serialization retry, mark-read and the feedback submission
 * versioned.
 */
describe('the Engagement route table', () => {
  const all = engagementRoutes(stubEngagementRoutes());
  // FIX-ENG-007 D-10: the two anonymous unsubscribe routes are checked on their own below
  const routes = all.filter((r) => r.access !== undefined);

  test('twelve routes, each with its permission', () => {
    expect(routes.map((r) => [r.method, r.path, r.operationId, r.access?.permission.key])).toEqual([
      ['GET', '/api/v1/notifications', 'listNotifications', 'notification.read'],
      [
        'GET',
        '/api/v1/notifications/unread-count',
        'getUnreadNotificationCount',
        'notification.read',
      ],
      [
        'POST',
        '/api/v1/notifications/:notificationId/read',
        'markNotificationRead',
        'notification.mark-read',
      ],
      ['GET', '/api/v1/work-orders/:workOrderId/review', 'getWorkOrderReview', 'review.read'],
      ['POST', '/api/v1/reviews/:reviewId/submit', 'submitReview', 'review.submit'],
      // FIX-ENG-008 D-9: the caller's own referral
      ['GET', '/api/v1/referral', 'getReferral', 'referral.read'],
      ['POST', '/api/v1/referral', 'createReferral', 'referral.create'],
      ['POST', '/api/v1/referral/shared', 'markReferralShared', 'referral.create'],
      [
        'POST',
        '/api/v1/manage/message-template-versions',
        'createMessageTemplateVersion',
        'message-template.version.create',
      ],
      ['POST', '/api/v1/manage/suppressions', 'createSuppression', 'suppression.create'],
      // FIX-VS-010 plan section 12: off unless a test environment names its one test customer
      [
        'POST',
        '/api/v1/manage/notifications/delivery-drill',
        'failNotificationForDrill',
        'notification.delivery-drill',
      ],
      [
        'GET',
        '/api/v1/manage/notifications/:notificationId/delivery-status',
        'getNotificationDeliveryStatus',
        'notification.delivery-status.read',
      ],
    ]);
  });

  test('the recipient routes check the caller’s own user resource; no route is open to the unregistered', async () => {
    for (const route of routes.filter((r) => !r.path.includes('/manage/'))) {
      const resource = route.access?.resource;
      expect(typeof resource, route.operationId).toBe('function');
      const id = '20000000-0000-4000-8000-000000000002';
      const resolve = resource as (request: unknown) => unknown;
      expect(await resolve({ actor: { kind: 'user', id } })).toEqual({ type: 'user', id });
      expect(route.access?.allowUnregistered ?? false).toBe(false);
    }
  });

  test('every POST is idempotent with the bounded retry; only mark-read and the feedback submission are versioned; the three staff writes are power actions', () => {
    for (const route of routes.filter((r) => r.method === 'POST')) {
      expect(route.idempotency, route.operationId).toBe('required');
      expect(route.serializationRetries, route.operationId).toBe(2);
      expect(route.concurrency === 'expected-version', route.operationId).toBe(
        ['markNotificationRead', 'submitReview'].includes(route.operationId),
      );
    }
    const recent = routes
      .filter((r) => r.access?.recentAuthentication === true)
      .map((r) => r.operationId);
    expect(recent).toEqual([
      'createMessageTemplateVersion',
      'createSuppression',
      'failNotificationForDrill',
    ]);
  });

  test('the unsubscribe link has two anonymous POST routes and nothing else is anonymous (FIX-ENG-007 D-10): no permission, no idempotency key, one refusal code of their own, and no GET', () => {
    const anonymous = all.filter((r) => r.access === undefined);
    expect(anonymous.map((r) => [r.method, r.path, r.operationId, r.auth, r.body])).toEqual([
      ['POST', '/api/v1/engagement/unsubscribe', 'unsubscribeFromMarketing', 'anonymous', 'json'],
      [
        'POST',
        '/api/v1/engagement/unsubscribe/one-click',
        'unsubscribeFromMarketingOneClick',
        'anonymous',
        'none',
      ],
    ]);
    for (const route of anonymous) {
      expect(route.idempotency, route.operationId).toBe('none');
      expect(
        route.errors.map((e) => e.code).filter((code) => code.startsWith('ENGAGEMENT_')),
        route.operationId,
      ).toEqual(['ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID']);
    }
    expect(all.filter((r) => r.path.includes('/unsubscribe') && r.method !== 'POST')).toEqual([]);
  });

  test('the referral routes take no id: no path parameter, so no other person’s referral can be named (FIX-ENG-008 D-5)', () => {
    const referral = routes.filter((r) => r.path.includes('/referral'));
    expect(referral).toHaveLength(3);
    for (const route of referral) {
      expect(route.path, route.operationId).not.toContain(':');
      expect(route.path.includes('/manage/'), route.operationId).toBe(false);
    }
  });

  test('no route publishes the internal non-participant code (it answers as AUTH_FORBIDDEN)', () => {
    for (const route of all) {
      expect(route.errors.map((e) => e.code)).not.toContain('ENGAGEMENT_ACTOR_NOT_PERMITTED');
    }
  });
});

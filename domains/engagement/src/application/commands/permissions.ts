import { type PermissionDefinition, definePermission } from '@fixora/platform-auth';

import { DOMAIN } from './runtime.js';

/**
 * The permissions of the Engagement routes (FIX-ENG-002 plan section 6). The rows equal to these
 * are seeded by Customer & Identity's migration `identity-engagement-permissions` (ADR-0012 R11); a
 * route authorises one of them, never a role name (R16). The recipient keys carry no resource type:
 * each route checks them on the caller's own `user` resource, as the identity self-service keys are,
 * and the command then narrows to the caller's own delivered in-app notices (D-11). The staff keys
 * are platform keys held by `platform_admin`.
 */
export interface EngagementPermission {
  readonly permission: PermissionDefinition;
  /** No key of this domain is resource-typed: each is checked on the caller's own user or the platform. */
  readonly resourceType: null;
}

function declare(input: { readonly key: string; readonly description: string }) {
  return Object.freeze({
    permission: definePermission({ key: input.key, owner: DOMAIN, description: input.description }),
    resourceType: null,
  });
}

export const NOTIFICATION_READ = declare({
  key: 'notification.read',
  description: "Read one's own in-app notifications and their unread count (GetNotifications).",
});
export const NOTIFICATION_MARK_READ = declare({
  key: 'notification.mark-read',
  description: "Mark one of one's own delivered in-app notifications read (MarkNotificationRead).",
});
export const MESSAGE_TEMPLATE_VERSION_CREATE = declare({
  key: 'message-template.version.create',
  description: 'Append a version of a catalogue message template (staff; CreateTemplateVersion).',
});
export const SUPPRESSION_CREATE = declare({
  key: 'suppression.create',
  description: "Record a suppression of a person's channel (staff; CreateSuppression).",
});
export const NOTIFICATION_DELIVERY_STATUS_READ = declare({
  key: 'notification.delivery-status.read',
  description: 'Read the delivery status of any notification (staff; GetDeliveryStatus).',
});

/**
 * FIX-HO-014 Part 4 (plan P4-6): the private feedback keys, seeded by Customer & Identity's migration
 * `identity-review-permissions` for the `homeowner` role; checked on the caller's own user resource,
 * and the command or query then narrows to the one person the feedback was asked of.
 */
export const REVIEW_READ = declare({
  key: 'review.read',
  description: "Read one's own feedback request of a work order (GetReviewForWorkOrder).",
});
export const REVIEW_SUBMIT = declare({
  key: 'review.submit',
  description: "Submit one's own private feedback, once (SubmitReview).",
});

/**
 * FIX-ENG-008 (plan D-9): the referral keys, seeded by Customer & Identity's migration
 * `identity-referral-permissions` for the `homeowner` role; checked on the caller's own user
 * resource, and the command or query then reads or changes only the caller's own referral.
 */
export const REFERRAL_CREATE = declare({
  key: 'referral.create',
  description:
    "Create one's own referral share link and report that it was shared (CreateReferral, MarkReferralShared).",
});
export const REFERRAL_READ = declare({
  key: 'referral.read',
  description: "Read one's own referral share link and its state (GetReferral).",
});

/**
 * FIX-VS-010 plan section 12: the drill's own key, seeded by Customer & Identity's migration
 * `identity-delivery-drill-permission` for `platform_admin` alone. The key grants nothing where the
 * drill is off, and it can never be on in Production.
 */
export const NOTIFICATION_DELIVERY_DRILL = declare({
  key: 'notification.delivery-drill',
  description:
    'Make one waiting in-app message to the one named test customer fail, in a test environment only (staff; FailNotificationForDrill).',
});

export const ENGAGEMENT_PERMISSIONS: readonly EngagementPermission[] = Object.freeze([
  NOTIFICATION_READ,
  NOTIFICATION_MARK_READ,
  MESSAGE_TEMPLATE_VERSION_CREATE,
  SUPPRESSION_CREATE,
  NOTIFICATION_DELIVERY_STATUS_READ,
  REVIEW_READ,
  REVIEW_SUBMIT,
  REFERRAL_CREATE,
  REFERRAL_READ,
  NOTIFICATION_DELIVERY_DRILL,
]);

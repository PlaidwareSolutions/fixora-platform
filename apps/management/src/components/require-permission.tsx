'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';

import { StateView } from '@fixora/staff-shell';

import {
  AI_ROLLOUT_READ_PERMISSION,
  ANALYTICS_READ_PERMISSION,
  BUSINESS_SETTING_READ_PERMISSION,
  CAMPAIGN_READ_PERMISSION,
  AUDIT_READ_PERMISSION,
  ECOSYSTEM_PARTNER_READ_PERMISSION,
  FEATURE_FLAG_READ_PERMISSION,
  GEOGRAPHY_READ_PERMISSION,
  POLICY_VERSION_READ_PERMISSION,
  TRADE_MANAGE_PERMISSION,
  USER_READ_PERMISSION,
  holds,
} from '../lib/access';
import { useShell } from '../lib/shell-context';

/** The words of a page the person's list does not allow; they name no screen. */
export const PAGE_REFUSED = Object.freeze({
  title: 'You do not have access to this page',
  body: 'Your account cannot use this page. If you should have access, contact your administrator.',
});

/**
 * The page gate (FIX-MGMT-002 D-1; the Operations form of founder round 32): the shell admits a
 * person with the entry permission, so each screen checks its own key before it mounts. Without it
 * the refusal state is shown and none of the screen's reads is sent. Presentation only (ADR-0012
 * R19): every route still authorises its own call.
 */
export function RequirePermission({
  permission,
  children,
}: {
  readonly permission: string;
  readonly children: ReactNode;
}) {
  const { permissions } = useShell();
  if (!holds(permissions, permission)) {
    return (
      <>
        <StateView state="forbidden" override={PAGE_REFUSED} />
        <p className="back">
          <Link href="/manage">Back to Management home</Link>
        </p>
      </>
    );
  }
  return <>{children}</>;
}

/** The markets page's gate: `geography.read`. */
export function GeographyOnly({ children }: { readonly children: ReactNode }) {
  return <RequirePermission permission={GEOGRAPHY_READ_PERMISSION}>{children}</RequirePermission>;
}

/** The trades page's gate: `trade.manage`. */
export function TradesOnly({ children }: { readonly children: ReactNode }) {
  return <RequirePermission permission={TRADE_MANAGE_PERMISSION}>{children}</RequirePermission>;
}

/** The policy pages' gate: `policy-version.read`. */
export function PoliciesOnly({ children }: { readonly children: ReactNode }) {
  return (
    <RequirePermission permission={POLICY_VERSION_READ_PERMISSION}>{children}</RequirePermission>
  );
}

/** The partners page's gate: `ecosystem.partner.read` (FIX-MGMT-009 D-1). */
export function PartnersOnly({ children }: { readonly children: ReactNode }) {
  return (
    <RequirePermission permission={ECOSYSTEM_PARTNER_READ_PERMISSION}>{children}</RequirePermission>
  );
}

/** The audit history's gate: `audit-event.read` (FIX-MGMT-013 D-1). */
export function AuditOnly({ children }: { readonly children: ReactNode }) {
  return <RequirePermission permission={AUDIT_READ_PERMISSION}>{children}</RequirePermission>;
}

/** The access pages' gate: `user.read` (FIX-MGMT-012 D-1). */
export function UsersOnly({ children }: { readonly children: ReactNode }) {
  return <RequirePermission permission={USER_READ_PERMISSION}>{children}</RequirePermission>;
}

/** The support contact page's gate: `business-setting.read` (FIX-MGMT-008 Part 2). */
export function ConfigOnly({ children }: { readonly children: ReactNode }) {
  return (
    <RequirePermission permission={BUSINESS_SETTING_READ_PERMISSION}>{children}</RequirePermission>
  );
}

/** The feature flag page's gate: `feature-flag.read` (FIX-MGMT-006 D-1). */
export function FlagsOnly({ children }: { readonly children: ReactNode }) {
  return (
    <RequirePermission permission={FEATURE_FLAG_READ_PERMISSION}>{children}</RequirePermission>
  );
}

/** The AI versions page's gate: `ai-rollout.read` (FIX-MGMT-007 D-1). */
export function AiOnly({ children }: { readonly children: ReactNode }) {
  return <RequirePermission permission={AI_ROLLOUT_READ_PERMISSION}>{children}</RequirePermission>;
}

/** The analytics pages' gate: `analytics.read` (FIX-MGMT-011 D-1). */
export function AnalyticsOnly({ children }: { readonly children: ReactNode }) {
  return <RequirePermission permission={ANALYTICS_READ_PERMISSION}>{children}</RequirePermission>;
}

/** The campaign pages' gate: `campaign.read` (FIX-MGMT-010 D-1). */
export function CampaignsOnly({ children }: { readonly children: ReactNode }) {
  return <RequirePermission permission={CAMPAIGN_READ_PERMISSION}>{children}</RequirePermission>;
}

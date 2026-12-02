'use client';

import Link from 'next/link';

import {
  AI_ROLLOUT_READ_PERMISSION,
  ANALYTICS_READ_PERMISSION,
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

/**
 * The Management home (FIX-MGMT-001; FIX-MGMT-002 D-1): a link to each screen the server's list
 * allows. Presentation only (ADR-0012 R19). The text is a placeholder marked not for release.
 */
export function ManagementHome() {
  const { permissions } = useShell();
  const markets = holds(permissions, GEOGRAPHY_READ_PERMISSION);
  const trades = holds(permissions, TRADE_MANAGE_PERMISSION);
  const policies = holds(permissions, POLICY_VERSION_READ_PERMISSION);
  const partners = holds(permissions, ECOSYSTEM_PARTNER_READ_PERMISSION);
  const flags = holds(permissions, FEATURE_FLAG_READ_PERMISSION);
  const ai = holds(permissions, AI_ROLLOUT_READ_PERMISSION);
  const campaigns = holds(permissions, CAMPAIGN_READ_PERMISSION);
  const analytics = holds(permissions, ANALYTICS_READ_PERMISSION);
  const access = holds(permissions, USER_READ_PERMISSION);
  const audit = holds(permissions, AUDIT_READ_PERMISSION);
  return (
    <>
      <h1>Management</h1>
      {markets ||
      trades ||
      policies ||
      partners ||
      flags ||
      ai ||
      campaigns ||
      analytics ||
      access ||
      audit ? (
        <ul>
          {markets ? (
            <li>
              <Link href="/manage/markets">Markets, service regions and communities</Link>
            </li>
          ) : null}
          {policies ? (
            <li>
              <Link href="/manage/policies">Policies and their versions</Link>
            </li>
          ) : null}
          {trades ? (
            <li>
              <Link href="/manage/trades">Trades and skills</Link>
            </li>
          ) : null}
          {partners ? (
            <li>
              <Link href="/manage/partners">Partners and integrations</Link>
            </li>
          ) : null}
          {flags ? (
            <li>
              <Link href="/manage/flags">Feature flags and their rollouts</Link>
            </li>
          ) : null}
          {ai ? (
            <li>
              <Link href="/manage/ai">AI versions and their rollouts</Link>
            </li>
          ) : null}
          {campaigns ? (
            <li>
              <Link href="/manage/campaigns">Campaigns and their audiences</Link>
            </li>
          ) : null}
          {analytics ? (
            <li>
              <Link href="/manage/analytics">Analytics: what is measured and its figures</Link>
            </li>
          ) : null}
          {access ? (
            <li>
              <Link href="/manage/access">Accounts, roles and access</Link>
            </li>
          ) : null}
          {audit ? (
            <li>
              <Link href="/manage/audit">Audit history of administrative changes</Link>
            </li>
          ) : null}
        </ul>
      ) : (
        <p>No management screens are available yet. (Placeholder text, not for release.)</p>
      )}
    </>
  );
}

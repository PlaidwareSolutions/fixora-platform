'use client';

import { PageTitle } from '@fixora/staff-shell';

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
import { Tile } from './tile';

const GROUPS = [
  {
    title: 'Service',
    sections: [
      {
        permission: GEOGRAPHY_READ_PERMISSION,
        href: '/manage/markets',
        title: 'Markets, service regions and communities',
        icon: 'map',
        note: 'Where the service runs',
      },
      {
        permission: POLICY_VERSION_READ_PERMISSION,
        href: '/manage/policies',
        title: 'Policies and their versions',
        icon: 'rules',
        note: 'The rules the service follows',
      },
      {
        permission: TRADE_MANAGE_PERMISSION,
        href: '/manage/trades',
        title: 'Trades and skills',
        icon: 'tools',
        note: 'The kinds of work on offer',
      },
      {
        permission: TRADE_MANAGE_PERMISSION,
        href: '/manage/pricing',
        title: 'Lowest job prices',
        icon: 'wallet',
        note: 'The least a job may cost, by trade',
      },
      {
        permission: BUSINESS_SETTING_READ_PERMISSION,
        href: '/manage/config',
        title: 'Support contact',
        icon: 'message',
        note: 'How customers reach Fixora',
      },
    ],
  },
  {
    title: 'People and partners',
    sections: [
      {
        permission: USER_READ_PERMISSION,
        href: '/manage/access',
        title: 'Accounts, roles and access',
        icon: 'lock',
        note: 'Who can open and change what',
      },
      {
        permission: CAMPAIGN_READ_PERMISSION,
        href: '/manage/campaigns',
        title: 'Campaigns and their audiences',
        icon: 'megaphone',
        note: 'Seasonal reminders to homes',
      },
      {
        permission: ECOSYSTEM_PARTNER_READ_PERMISSION,
        href: '/manage/partners',
        title: 'Partners and integrations',
        icon: 'link',
        note: 'Companies connected to Fixora',
      },
    ],
  },
  {
    title: 'System',
    sections: [
      {
        permission: ANALYTICS_READ_PERMISSION,
        href: '/manage/analytics',
        title: 'Analytics: what is measured and its figures',
        icon: 'chart',
        note: 'Counts across the service',
      },
      {
        permission: AI_ROLLOUT_READ_PERMISSION,
        href: '/manage/ai',
        title: 'AI versions and their rollouts',
        icon: 'spark',
        note: 'What the diagnosis runs on, and its cost',
      },
      {
        permission: FEATURE_FLAG_READ_PERMISSION,
        href: '/manage/flags',
        title: 'Feature flags and their rollouts',
        icon: 'flag',
        note: 'Features released step by step',
      },
      {
        permission: AUDIT_READ_PERMISSION,
        href: '/manage/audit',
        title: 'Audit history of administrative changes',
        icon: 'history',
        note: 'Every change, and who made it',
      },
    ],
  },
] as const;

/**
 * The Management home (FIX-MGMT-001; FIX-MGMT-002 D-1): a link to each screen the server's list
 * allows. Presentation only (ADR-0012 R19). The text is a placeholder marked not for release.
 */
export function ManagementHome() {
  const { permissions } = useShell();
  const groups = GROUPS.map((group) => ({
    ...group,
    sections: group.sections.filter((section) => holds(permissions, section.permission)),
  })).filter((group) => group.sections.length > 0);
  return (
    <>
      <div className="page-head">
        <div>
          <PageTitle name="Home" />
          <h1>Management</h1>
          <p className="lead">Set how Fixora works: places, rules, people and features.</p>
        </div>
      </div>
      {groups.length === 0 ? (
        <p>No management screens are available yet. (Placeholder text, not for release.)</p>
      ) : (
        groups.map((group) => (
          <section key={group.title} aria-label={group.title}>
            <div className="section-title">
              <h2>{group.title}</h2>
            </div>
            <ul className="grid">
              {group.sections.map((section) => (
                <li key={section.href}>
                  <Tile
                    href={section.href}
                    icon={section.icon}
                    title={section.title}
                    note={section.note}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </>
  );
}

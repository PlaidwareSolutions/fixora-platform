'use client';

import { PageTitle } from '@fixora/staff-shell';
import Link from 'next/link';
import { useParams } from 'next/navigation';

import { CampaignScreen } from '../../../../components/campaigns/campaign-screen';
import { CampaignsOnly } from '../../../../components/require-permission';

/**
 * `/manage/campaigns/{campaignId}` (FIX-MGMT-010 D-1): one campaign. A client component with no
 * data; the identifier is read from the path and the screen reads the rest. A path that is not a
 * campaign identifier reads nothing. The screen is keyed by it, so another campaign starts a fresh
 * screen.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function idOf(raw: string): string | undefined {
  try {
    const decoded = decodeURIComponent(raw);
    return UUID.test(decoded) ? decoded.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

export default function CampaignPage() {
  const params = useParams<{ campaignId: string }>();
  const campaignId = idOf(params.campaignId);
  return (
    <CampaignsOnly>
      {campaignId === undefined ? (
        <section className="empty">
          <span className="icon-chip" data-icon="search" aria-hidden="true" />
          <PageTitle name="That is not a campaign link" />
          <h1>That is not a campaign link</h1>
          <p>The address may be mistyped or cut short.</p>
          <div className="actions">
            <Link className="button" href="/manage/campaigns">
              All campaigns
            </Link>
          </div>
        </section>
      ) : (
        <CampaignScreen key={campaignId} campaignId={campaignId} />
      )}
    </CampaignsOnly>
  );
}

'use client';

import { CampaignsScreen } from '../../../components/campaigns/campaigns-screen';
import { CampaignsOnly } from '../../../components/require-permission';

/**
 * `/manage/campaigns` (FIX-MGMT-010 D-1; the API is `/api/v1/manage/growth`): reached only through
 * the access gate, and mounted only for a person whose server list holds `campaign.read`. A client
 * component with no data (the scan).
 */
export default function CampaignsPage() {
  return (
    <CampaignsOnly>
      <CampaignsScreen />
    </CampaignsOnly>
  );
}

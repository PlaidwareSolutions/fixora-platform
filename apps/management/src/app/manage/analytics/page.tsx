'use client';

import { AnalyticsScreen } from '../../../components/analytics/analytics-screen';
import { AnalyticsOnly } from '../../../components/require-permission';

/**
 * `/manage/analytics` (FIX-MGMT-011 D-1; the API is `/api/v1/manage/analytics`): reached only
 * through the access gate, and mounted only for a person whose server list holds `analytics.read`.
 * A client component with no data (the scan).
 */
export default function AnalyticsPage() {
  return (
    <AnalyticsOnly>
      <AnalyticsScreen />
    </AnalyticsOnly>
  );
}

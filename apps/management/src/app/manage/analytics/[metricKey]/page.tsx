'use client';

import { useParams } from 'next/navigation';

import { MetricRoute } from '../../../../components/analytics/metric-screen';
import { AnalyticsOnly } from '../../../../components/require-permission';

/**
 * `/manage/analytics/{metricKey}` (FIX-MGMT-011 D-1): one metric. A client component with no data;
 * the key is read from the path and the screen reads the rest. A path that is not a metric key
 * reads nothing.
 */
export default function MetricPage() {
  const params = useParams<{ metricKey: string }>();
  return (
    <AnalyticsOnly>
      <MetricRoute raw={params.metricKey} />
    </AnalyticsOnly>
  );
}

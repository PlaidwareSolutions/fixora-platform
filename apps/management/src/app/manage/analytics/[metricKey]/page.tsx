'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';

import { MetricScreen } from '../../../../components/analytics/metric-screen';
import { AnalyticsOnly } from '../../../../components/require-permission';
import { metricKeyOf } from '../../../../lib/analytics/rules';

/**
 * `/manage/analytics/{metricKey}` (FIX-MGMT-011 D-1): one metric. A client component with no data;
 * the key is read from the path and the screen reads the rest. A path that is not a metric key
 * reads nothing. The screen is keyed by it, so another metric starts a fresh screen.
 */
export default function MetricPage() {
  const params = useParams<{ metricKey: string }>();
  const metricKey = metricKeyOf(params.metricKey);
  return (
    <AnalyticsOnly>
      {metricKey === undefined ? (
        <>
          <h1>That is not a metric link</h1>
          <p>
            <Link href="/manage/analytics">All analytics</Link>
          </p>
        </>
      ) : (
        <MetricScreen key={metricKey} metricKey={metricKey} />
      )}
    </AnalyticsOnly>
  );
}

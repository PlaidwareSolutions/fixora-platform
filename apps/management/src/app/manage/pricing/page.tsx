'use client';

import { PricingScreen } from '../../../components/pricing/pricing-screen';
import { TradesOnly } from '../../../components/require-permission';

/**
 * `/manage/pricing` (FIX-MGMT-008): reached only through the access gate, which asks for
 * `policy-version.read`, and mounted only for a person whose server list holds `trade.manage`: the
 * list has a row for each trade. A client component with no data (the scan).
 */
export default function PricingPage() {
  return (
    <TradesOnly>
      <PricingScreen />
    </TradesOnly>
  );
}

'use client';

import { MarketsScreen } from '../../../components/geography/markets-screen';
import { GeographyOnly } from '../../../components/require-permission';

/**
 * `/manage/markets` (FIX-MGMT-002 D-1): reached only through the access gate, and mounted only for a
 * person whose server list holds `geography.read`. A client component with no data (the scan).
 */
export default function MarketsPage() {
  return (
    <GeographyOnly>
      <MarketsScreen />
    </GeographyOnly>
  );
}

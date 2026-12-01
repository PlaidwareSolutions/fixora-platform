'use client';

import { TradesOnly } from '../../../components/require-permission';
import { TradesScreen } from '../../../components/trades/trades-screen';

/**
 * `/manage/trades` (FIX-MGMT-003 D-1): reached only through the access gate, and mounted only for a
 * person whose server list holds `trade.manage`. A client component with no data (the scan).
 */
export default function TradesPage() {
  return (
    <TradesOnly>
      <TradesScreen />
    </TradesOnly>
  );
}

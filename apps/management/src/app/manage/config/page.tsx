'use client';

import { ConfigScreen } from '../../../components/config/config-screen';
import { ConfigOnly } from '../../../components/require-permission';

/**
 * `/manage/config` (FIX-MGMT-008 Part 2): reached only through the access gate, and mounted only for a
 * person whose server list holds `business-setting.read`. A client component with no data (the scan).
 */
export default function ConfigPage() {
  return (
    <ConfigOnly>
      <ConfigScreen />
    </ConfigOnly>
  );
}

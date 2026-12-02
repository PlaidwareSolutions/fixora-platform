'use client';

import { AiScreen } from '../../../components/ai/ai-screen';
import { AiOnly } from '../../../components/require-permission';

/**
 * `/manage/ai` (FIX-MGMT-007 D-1; the API is `/api/v1/manage/ai-versions` and
 * `/api/v1/manage/ai-rollouts`): reached only through the access gate, and mounted only for a person
 * whose server list holds `ai-rollout.read`. A client component with no data (the scan).
 */
export default function AiPage() {
  return (
    <AiOnly>
      <AiScreen />
    </AiOnly>
  );
}

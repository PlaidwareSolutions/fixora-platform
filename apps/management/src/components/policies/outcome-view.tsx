'use client';

import type { ScreenReads } from '@fixora/staff-shell';
import { type PolicyRefusal, policyRefusalCopy } from '../../lib/policies/refusals';
import type { Outcome } from '../common/command';
import { OutcomeNotice } from '../common/outcome';

/** The answer of the last policy command, or its refusal (FIX-MGMT-004). */
export function OutcomeView({
  outcome,
  reads,
}: {
  readonly outcome: Outcome<PolicyRefusal>;
  readonly reads: ScreenReads;
}) {
  return <OutcomeNotice outcome={outcome} reads={reads} copyOf={policyRefusalCopy} />;
}

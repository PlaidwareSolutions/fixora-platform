'use client';

import { type PolicyRefusal, policyRefusalCopy } from '../../lib/policies/refusals';
import type { Outcome } from '../common/command';
import { OutcomeNotice } from '../common/outcome';

/** The answer of the last policy command, or its refusal (FIX-MGMT-004). */
export function OutcomeView({
  outcome,
  readFailed,
}: {
  readonly outcome: Outcome<PolicyRefusal>;
  readonly readFailed: boolean;
}) {
  return <OutcomeNotice outcome={outcome} readFailed={readFailed} copyOf={policyRefusalCopy} />;
}

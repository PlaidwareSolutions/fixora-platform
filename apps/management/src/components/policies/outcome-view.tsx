'use client';

import { type PolicyRefusal, policyRefusalCopy } from '../../lib/policies/refusals';
import type { Outcome } from '../common/command';
import { RefusalNotice } from '../common/refusal-notice';

/** The answer of the last policy command, or its refusal (FIX-MGMT-004). */
export function OutcomeView({ outcome }: { readonly outcome: Outcome<PolicyRefusal> }) {
  if (outcome.kind === 'refused') {
    return (
      <RefusalNotice
        id={outcome.refusal.id}
        copy={policyRefusalCopy(outcome.refusal)}
        reference={outcome.refusal.reference}
      />
    );
  }
  return (
    <section className="notice-box" role="status" data-testid="outcome">
      <h2>{outcome.title}</h2>
      {typeof outcome.detail === 'string' ? <p>{outcome.detail}</p> : outcome.detail}
    </section>
  );
}

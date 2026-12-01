'use client';

import type { PolicyDecisionResponse } from '@fixora/api-client';
import { useState } from 'react';

import { useServices } from '../../lib/app-context';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { readDecision } from '../../lib/policies/policies-api';
import { type PolicyRefusal, policyCopy } from '../../lib/policies/refusals';
import { instantText } from '../../lib/policies/window';
import { RefusalNotice } from '../common/refusal-notice';

/**
 * One recorded policy decision by its identifier, for an investigation (FIX-MGMT-004 D-8;
 * `getPolicyDecision`, `policy-decision.read` on the decision). A read: no key, nothing changed. A
 * decision the person may not read is answered like an unknown one by the server, and so here.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Answer =
  | { readonly kind: 'decision'; readonly decision: PolicyDecisionResponse }
  | { readonly kind: 'refused'; readonly refusal: PolicyRefusal };

export function DecisionLookup() {
  const deps = useCommandDeps();
  const { reporter } = useServices();
  const [id, setId] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<Answer | undefined>(undefined);
  const typed = id.trim().toLowerCase();
  const valid = UUID.test(typed);

  const look = (): void => {
    if (deps === undefined || !valid) return;
    setBusy(true);
    void readDecision(deps, typed).then((result) => {
      setBusy(false);
      if (result.ok) {
        setAnswer({ kind: 'decision', decision: result.data });
        return;
      }
      reporter.report({
        kind: 'error',
        name: 'policy_decision_load_failed',
        route: '/manage/policies',
        state: result.refusal.id,
        correlationId: result.refusal.reference,
      });
      setAnswer({ kind: 'refused', refusal: result.refusal });
    });
  };

  return (
    <section aria-labelledby="decision-lookup-title" data-testid="decision-lookup">
      <h2 id="decision-lookup-title">Look up a policy decision</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          look();
        }}
      >
        <label htmlFor="decision-id">Decision identifier</label>
        <input
          id="decision-id"
          value={id}
          autoComplete="off"
          spellCheck={false}
          aria-describedby="decision-id-hint"
          onChange={(event) => {
            setId(event.target.value);
          }}
        />
        <p className="notice" id="decision-id-hint">
          The identifier from the record that names the decision, for example a block or a log line.
        </p>
        <button type="submit" disabled={!valid || busy || deps === undefined}>
          Show the decision
        </button>
      </form>
      {busy ? <p role="status">Reading the decision.</p> : null}
      {answer?.kind === 'refused' ? (
        <RefusalNotice
          id={answer.refusal.id}
          copy={policyCopy(answer.refusal.id)}
          reference={answer.refusal.reference}
        />
      ) : null}
      {answer?.kind === 'decision' ? <DecisionView decision={answer.decision} /> : null}
    </section>
  );
}

const OUTCOME: Readonly<Record<string, string>> = Object.freeze({
  allow: 'Allow',
  deny: 'Deny',
  review: 'Review by a person',
});

function DecisionView({ decision }: { readonly decision: PolicyDecisionResponse }) {
  return (
    <section aria-labelledby="decision-title" data-testid="decision">
      <h3 id="decision-title">
        Decision of {decision.policy_name} {decision.policy_version}
      </h3>
      <dl>
        <dt>Outcome</dt>
        <dd data-testid="decision-outcome">{OUTCOME[decision.outcome] ?? decision.outcome}</dd>
        <dt>Reason codes</dt>
        <dd>{decision.reason_codes.length === 0 ? 'none' : decision.reason_codes.join(', ')}</dd>
        <dt>Subject</dt>
        <dd>
          {decision.subject.type} {decision.subject.id}
        </dd>
        <dt>Evaluated</dt>
        <dd>{instantText(decision.evaluated_at)}</dd>
        <dt>Recorded</dt>
        <dd>{instantText(decision.recorded_at)}</dd>
        <dt>Made for</dt>
        <dd>
          a {decision.actor.type === 'system' ? 'system process' : 'person'} ({decision.actor.id})
        </dd>
        <dt>Service version</dt>
        <dd>{decision.service_version}</dd>
        <dt>Correlation identifier</dt>
        <dd>{decision.correlation_id}</dd>
      </dl>
      <h4>Inputs it was evaluated on</h4>
      <pre className="inputs" data-testid="decision-inputs">
        {JSON.stringify(decision.inputs, null, 2)}
      </pre>
    </section>
  );
}

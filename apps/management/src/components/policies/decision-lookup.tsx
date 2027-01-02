'use client';

import { ReadButton, Told, oncePerPress } from '@fixora/staff-shell';
import type { PolicyDecisionResponse } from '@fixora/api-client';
import { useState } from 'react';

import { useServices } from '../../lib/app-context';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { readDecision } from '../../lib/policies/policies-api';
import { plainName, plainParts } from '../../lib/plain';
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
  const wrong = typed !== '' && !valid;

  const look = (): void => {
    if (deps === undefined || !valid || busy) return;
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
    <section
      className="card lookup"
      aria-labelledby="decision-lookup-title"
      data-testid="decision-lookup"
    >
      <h2 id="decision-lookup-title">Look up a policy decision</h2>
      <form
        onKeyDown={oncePerPress}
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
          aria-invalid={wrong ? true : undefined}
          aria-describedby={wrong ? 'decision-id-error decision-id-hint' : 'decision-id-hint'}
          onChange={(event) => {
            setId(event.target.value);
          }}
        />
        {wrong ? (
          <p className="field-error" id="decision-id-error">
            This is not a full decision identifier. Paste it exactly as the record shows it.
          </p>
        ) : null}
        <p className="help" id="decision-id-hint">
          The identifier from the record that names the decision, for example a block or a log line.
        </p>
        <div className="actions">
          <ReadButton submit reading={busy} off={!valid || deps === undefined}>
            Show the decision
          </ReadButton>
        </div>
      </form>
      {busy ? <p role="status">Reading the decision.</p> : null}
      {answer?.kind === 'refused' ? (
        <RefusalNotice
          id={answer.refusal.id}
          copy={policyCopy(answer.refusal.id)}
          reference={answer.refusal.reference}
        />
      ) : null}
      {answer?.kind === 'decision' ? (
        <Told answer={answer}>The decision is shown below.</Told>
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
        Decision of {plainParts(decision.policy_name).name} {decision.policy_version}
      </h3>
      <code className="raw">{decision.policy_name}</code>
      <dl className="pairs">
        <div>
          <dt>Outcome</dt>
          <dd data-testid="decision-outcome">{OUTCOME[decision.outcome] ?? decision.outcome}</dd>
        </div>
        <div>
          <dt>Reason codes</dt>
          <dd>{decision.reason_codes.length === 0 ? 'none' : decision.reason_codes.join(', ')}</dd>
        </div>
        <div>
          <dt>Evaluated</dt>
          <dd>{instantText(decision.evaluated_at)}</dd>
        </div>
        <div>
          <dt>Recorded</dt>
          <dd>{instantText(decision.recorded_at)}</dd>
        </div>
        <div>
          <dt>Subject</dt>
          <dd>
            {plainName(decision.subject.type)} <code className="raw">{decision.subject.id}</code>
          </dd>
        </div>
        <div>
          <dt>Made for</dt>
          <dd>
            a {decision.actor.type === 'system' ? 'system process' : 'person'}{' '}
            <code className="raw">{decision.actor.id}</code>
          </dd>
        </div>
        <div>
          <dt>Service version</dt>
          <dd>{decision.service_version}</dd>
        </div>
        <div>
          <dt>Correlation identifier</dt>
          <dd>
            <code className="raw">{decision.correlation_id}</code>
          </dd>
        </div>
      </dl>
      <h4>Inputs it was evaluated on</h4>
      <pre className="inputs" data-testid="decision-inputs">
        {JSON.stringify(decision.inputs, null, 2)}
      </pre>
    </section>
  );
}

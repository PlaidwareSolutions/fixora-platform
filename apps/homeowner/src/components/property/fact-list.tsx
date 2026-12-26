import type { FactDetailView } from '../../lib/property-dashboard/fact-detail';
import { ProvenanceBadge } from './provenance-badge';

/** A fact with its provenance, and its detail as a native disclosure (FIX-HO-003 D4, D12). */
export function FactDetail({ fact }: { readonly fact: FactDetailView }) {
  return (
    <details data-fact-id={fact.factId}>
      <summary>
        <span className="fact-attribute">{fact.attribute}</span>:{' '}
        <strong className="fact-value">{fact.value}</strong>{' '}
        <ProvenanceBadge
          label={fact.presentation.label}
          statusBadge={fact.presentation.statusBadge}
        />
      </summary>
      <dl>
        <dt>Source</dt>
        <dd>{fact.sourceType}</dd>
        <dt>Status</dt>
        <dd>{fact.presentation.statusText}</dd>
        <dt>Observed</dt>
        <dd>{fact.observedAt}</dd>
        <dt>Recorded</dt>
        <dd>{fact.recordedAt}</dd>
        <dt>Confidence</dt>
        <dd>{fact.confidence}</dd>
        {fact.disputedOn === undefined ? null : (
          <>
            <dt>Dispute</dt>
            <dd>{fact.disputedOn}</dd>
          </>
        )}
      </dl>
    </details>
  );
}

export function FactList({
  facts,
  label,
}: {
  readonly facts: readonly FactDetailView[];
  readonly label: string;
}) {
  if (facts.length === 0) return <p className="help">No facts are recorded for this yet.</p>;
  return (
    <ul aria-label={label} className="facts">
      {facts.map((fact) => (
        <li key={fact.factId}>
          <FactDetail fact={fact} />
        </li>
      ))}
    </ul>
  );
}

/** The provenance history verbatim, in recording order; superseded entries stay visible. */
export function FactHistory({ entries }: { readonly entries: readonly FactDetailView[] }) {
  return (
    <ol aria-label="History of this fact, oldest first" className="facts history">
      {entries.map((entry) => (
        <li key={entry.factId} data-superseded={entry.superseded ? 'true' : 'false'}>
          <FactDetail fact={entry} />
        </li>
      ))}
    </ol>
  );
}

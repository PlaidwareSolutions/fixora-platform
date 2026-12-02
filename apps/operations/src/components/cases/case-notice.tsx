'use client';

import { type CaseRefusal, caseCopy } from '../../lib/cases/refusals';
import { useShell } from '../../lib/shell-context';

/** One refusal of the server, in the screen's own words and with the support reference (D-5). */
export function CaseNotice({ refusal }: { readonly refusal: CaseRefusal }) {
  const copy = caseCopy(refusal.id);
  const { retryAccess } = useShell();
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <h3>{copy.title}</h3>
      <p>{copy.body}</p>
      {refusal.effect === 'second_factor' && retryAccess !== undefined ? (
        <button type="button" onClick={retryAccess}>
          Enter the code
        </button>
      ) : null}
      {refusal.reference === '' ? null : (
        <p>
          Support reference: <code data-testid="support-reference">{refusal.reference}</code>
        </p>
      )}
    </section>
  );
}

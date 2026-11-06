'use client';

import Link from 'next/link';

import { useServices } from '../../lib/app-context';
import { ROUTES } from '../../lib/routes';
import { useLoad } from '../../lib/use-server';
import { StateView } from '../state-view';

/**
 * "Resume" on the start screen (FIX-HO-006 D5, amendment A-33): the open cases of the chosen home,
 * each a link to its progress page. The list holds an identifier and the server's status only; it
 * says nothing about a case's state, because the progress page owns the server's wording.
 */
export function ResumeCases({ propertyId }: { readonly propertyId: string }) {
  const { api } = useServices();
  const { result, retry } = useLoad(
    (correlationId) =>
      api.call('listDiagnosticCases', { query: { property_id: propertyId }, correlationId }),
    `open-cases:${propertyId}`,
  );
  if (result.phase === 'loading') return null;
  if (result.phase === 'error') {
    // a home the person cannot read is the start screen's own message; the list adds none
    if (result.state === 'forbidden' || result.state === 'not_found') return null;
    return (
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    );
  }
  const cases = result.data.cases;
  if (cases.length === 0) return null;
  return (
    <section data-testid="resume-cases" aria-labelledby="resume-title">
      <h2 id="resume-title">Open cases</h2>
      <ul>
        {cases.map((item, index) => (
          <li key={item.diagnostic_case_id}>
            <Link href={ROUTES.diagnoseStatus(item.diagnostic_case_id)} data-testid="resume-link">
              See progress of open case {String(index + 1)}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

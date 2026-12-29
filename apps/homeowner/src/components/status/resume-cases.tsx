'use client';

import Link from 'next/link';

import { useServices } from '../../lib/app-context';
import { ROUTES } from '../../lib/routes';
import { useLoad } from '../../lib/use-server';
import { OpenCaseText } from '../services/service-rows';
import { StateView } from '../state-view';

/**
 * "Resume" on the start screen (FIX-HO-006 D5, amendment A-33): the open cases of the chosen home,
 * each the same row as on the Services page. It says nothing of the outcome of a case, because the
 * progress page owns the server's wording.
 */
export function ResumeCases({
  propertyId,
  zone,
}: {
  readonly propertyId: string;
  /** The home's time zone; none for a home the list does not hold. */
  readonly zone?: string | null | undefined;
}) {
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
    <section className="plain" data-testid="resume-cases" aria-labelledby="resume-title">
      <h2 id="resume-title">Problems you already started</h2>
      <ul className="service-rows">
        {cases.map((item) => (
          <li key={item.diagnostic_case_id}>
            <Link href={ROUTES.diagnoseStatus(item.diagnostic_case_id)} data-testid="resume-link">
              <OpenCaseText item={item} zone={zone} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

import Link from 'next/link';

import { ROUTES } from '../../lib/routes';

/**
 * The link from the `READY` step of the progress page to the result (FIX-HO-007). `READY` means the
 * result read answers, so this is the only place that links to a result; it is chrome only.
 */
export function ResultLink({ caseId }: { readonly caseId: string }) {
  return (
    <Link href={ROUTES.diagnoseResult(caseId)} className="button" data-testid="status-result-link">
      Open the result
    </Link>
  );
}

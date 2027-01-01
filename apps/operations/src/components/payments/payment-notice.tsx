import { type ScreenReads, useReadSince, withReadAgain } from '@fixora/staff-shell';

import { type PaymentRefusal, eligibilityReason, refusalCopy } from '../../lib/payments/refusals';
import { useReads } from '../../lib/shell-context';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-008 D-8). */
export function PaymentNotice({
  refusal,
  reads,
}: {
  readonly refusal: PaymentRefusal;
  /** The reads this notice speaks of, where they are not the ones of the screen around it. */
  readonly reads?: ScreenReads | 'unsaid';
}) {
  const read = useReadSince(refusal, useReads(reads));
  const copy = refusalCopy(refusal);
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{withReadAgain(copy.body, read)}</p>
      {refusal.reasons === undefined || refusal.reasons.length === 0 ? null : (
        <ul data-testid="refusal-conditions">
          {refusal.reasons.map((code) => (
            <li key={code}>{eligibilityReason(code)}</li>
          ))}
        </ul>
      )}
      {refusal.reference === '' ? null : (
        <p>
          Support reference: <code data-testid="support-reference">{refusal.reference}</code>
        </p>
      )}
    </section>
  );
}

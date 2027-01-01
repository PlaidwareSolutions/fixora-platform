import { type ScreenReads, useReadSince, withReadAgain } from '@fixora/staff-shell';

import { REFUSAL_COPY, type Refusal, copyWithoutForm } from '../../lib/review/refusals';
import { useReads } from '../../lib/shell-context';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-005 D13). */
export function ReviewNotice({
  refusal,
  noForm,
  reads,
}: {
  readonly refusal: Refusal;
  /** The page shows no form: what the refusal answers, so that nothing is said about one. */
  readonly noForm?: 'send' | 'read' | undefined;
  /** The reads this notice speaks of, where they are not the ones of the screen around it. */
  readonly reads?: ScreenReads | 'unsaid';
}) {
  const read = useReadSince(refusal, useReads(reads));
  const copy =
    noForm === undefined ? REFUSAL_COPY[refusal.id] : copyWithoutForm(refusal.id, noForm);
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{withReadAgain(copy.body, read)}</p>
      <p>
        Support reference: <code data-testid="support-reference">{refusal.reference}</code>
      </p>
    </section>
  );
}

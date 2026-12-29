import { withReadAgain } from '@fixora/staff-shell';

import { REFUSAL_COPY, type Refusal, copyWithoutForm } from '../../lib/review/refusals';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-005 D13). */
export function ReviewNotice({
  refusal,
  noForm,
  readFailed = false,
}: {
  readonly refusal: Refusal;
  /** The page shows no form: what the refusal answers, so that nothing is said about one. */
  readonly noForm?: 'send' | 'read' | undefined;
  /** The last read of the lists did not answer. */
  readonly readFailed?: boolean;
}) {
  const copy =
    noForm === undefined ? REFUSAL_COPY[refusal.id] : copyWithoutForm(refusal.id, noForm);
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{withReadAgain(copy.body, readFailed)}</p>
      <p>
        Support reference: <code data-testid="support-reference">{refusal.reference}</code>
      </p>
    </section>
  );
}

import { type ScreenReads, useReadSince, withReadAgain } from '@fixora/staff-shell';

import { type ClaimRefusal, claimCopy } from '../../lib/claims/refusals';
import { useReads } from '../../lib/shell-context';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-009 D-8). */
export function ClaimNotice({
  refusal,
  reads,
}: {
  readonly refusal: ClaimRefusal;
  /** The reads this notice speaks of, where they are not the ones of the screen around it. */
  readonly reads?: ScreenReads | 'unsaid';
}) {
  const read = useReadSince(refusal, useReads(reads));
  const copy = claimCopy(refusal.id);
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{withReadAgain(copy.body, read)}</p>
      {refusal.reference === '' ? null : (
        <p>
          Support reference: <code data-testid="support-reference">{refusal.reference}</code>
        </p>
      )}
    </section>
  );
}

import { type ScreenReads, useReadSince, withEarlier, withReadAgain } from '@fixora/staff-shell';

import { type DispatchRefusal, dispatchCopy } from '../../lib/dispatch/refusals';
import { useReads } from '../../lib/shell-context';
import { readableCode } from '../../lib/words';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-006 D-7). */
export function DispatchNotice({
  refusal,
  reads,
}: {
  readonly refusal: DispatchRefusal;
  /** The reads this notice speaks of, where they are not the ones of the screen around it. */
  readonly reads?: ScreenReads | 'unsaid';
}) {
  const read = useReadSince(refusal, useReads(reads));
  const copy = dispatchCopy(refusal.id);
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{withReadAgain(withEarlier(copy.body, refusal.earlierUnknown), read)}</p>
      {refusal.reasonCodes === undefined ? null : (
        <ul aria-label="Reasons Fixora named" data-testid="refusal-reasons">
          {refusal.reasonCodes.map((code) => (
            <li key={code}>{readableCode(code)}</li>
          ))}
        </ul>
      )}
      {refusal.reference === '' ? null : (
        <p>
          Support reference: <code data-testid="support-reference">{refusal.reference}</code>
          {refusal.reasonCodes === undefined ? null : (
            <>
              {' '}
              (<code>{refusal.reasonCodes.join(', ')}</code>)
            </>
          )}
        </p>
      )}
    </section>
  );
}

import { withEarlier, withReadAgain } from '@fixora/staff-shell';

import { type DispatchRefusal, dispatchCopy } from '../../lib/dispatch/refusals';
import { useShell } from '../../lib/shell-context';
import { readableCode } from '../../lib/words';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-006 D-7). */
export function DispatchNotice({
  refusal,
  readFailed = false,
}: {
  readonly refusal: DispatchRefusal;
  /** The last read of the record did not answer, where the screen around does not say it (`staleLists`). */
  readonly readFailed?: boolean;
}) {
  const { staleLists } = useShell();
  const copy = dispatchCopy(refusal.id);
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>
        {withReadAgain(
          withEarlier(copy.body, refusal.earlierUnknown),
          readFailed || staleLists === true,
        )}
      </p>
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

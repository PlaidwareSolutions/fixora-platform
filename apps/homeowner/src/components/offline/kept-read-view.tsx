import type { KeptPage } from '../../lib/offline/kept-reads';
import type { KeptMode } from '../../lib/offline/kept-state';

/**
 * A read kept on the device, shown while the server has not answered or cannot be reached
 * (FIX-HO-019 plan D-6). Never presented as current: it always says when Fixora last confirmed it
 * and why it is shown, and it offers no action but Try again. Text only; the dashed border and the
 * words carry the state, never colour alone.
 */
export const KEPT_WORDS = Object.freeze({
  confirmed: (when: string) => `Last confirmed by Fixora on ${when}.`,
  checking: 'Checking with Fixora for anything newer.',
  offline:
    'You are offline or Fixora could not be reached, so this may be out of date. It is shown from this device.',
  tryAgain: 'Try again',
});

export function KeptReadPanel({
  page,
  mode,
  onRetry,
}: {
  readonly page: KeptPage;
  readonly mode: KeptMode;
  readonly onRetry: () => void;
}) {
  return (
    <section
      className="kept"
      aria-labelledby="kept-heading"
      data-testid="kept-read"
      data-kept-mode={mode}
    >
      <p role="status" data-testid="kept-confirmed">
        {KEPT_WORDS.confirmed(page.confirmedText)}{' '}
        {mode === 'checking' ? KEPT_WORDS.checking : KEPT_WORDS.offline}
      </p>
      <h2 id="kept-heading">{page.heading}</h2>
      {page.blocks.map((block, index) => (
        <section key={`${String(index)}-${block.heading ?? ''}`}>
          {block.heading === null ? null : <h3>{block.heading}</h3>}
          <dl>
            {block.items.map((item, itemIndex) => (
              <div key={`${String(itemIndex)}-${item.label}`}>
                <dt>{item.label}</dt>
                <dd className="scope-words">{item.text}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      {mode === 'offline' ? (
        <p>
          <button className="secondary" type="button" onClick={onRetry}>
            {KEPT_WORDS.tryAgain}
          </button>
        </p>
      ) : null}
    </section>
  );
}

import type { Ref } from 'react';

import type { LocalStateOutcome } from '../../lib/pwa/local-state';
import type { UpdateNotice } from '../../lib/pwa/update-controller';

/**
 * The FIX-TECH-015 notices, as pure views (no DOM library in the component tests), in the shape of
 * FIX-HO-018's. Plain chrome wording, not for release copy review: no promise about what an update
 * contains, no install pressure (OD-TECH-015-01: no in-app install prompt).
 */

const UPDATE_COPY: Readonly<Record<Exclude<UpdateNotice, 'none'>, readonly [string, string]>> = {
  ready: [
    'A new version of Fixora Technician is ready',
    'Update when you are ready. What you have already sent is kept.',
  ],
  ready_pending: [
    'A new version of Fixora Technician is ready',
    'It will be offered once nothing you wrote is waiting here: changes kept on this device and words Fixora did not save wait until you have sent or removed them. Nothing reloads until then.',
  ],
  ready_unread: [
    'A new version of Fixora Technician is ready',
    'This device cannot show right now whether changes you wrote are waiting on it, so the update waits. It is offered here once that can be read. If this stays, close every tab of the app and open it again.',
  ],
  updated_elsewhere: [
    'Fixora Technician was updated',
    'It was updated in another tab or window. Reload this page when you are ready. Until you do, this page does not send the changes kept on this device.',
  ],
  updated_elsewhere_held: [
    'Fixora Technician was updated',
    'It was updated in another tab or window. This page does not send the changes kept on this device. Reload it when you have finished here.',
  ],
  updated_elsewhere_words: [
    'Fixora Technician was updated',
    'It was updated in another tab or window. This page holds words Fixora did not save, and reloading it would drop them. Reload it once you have sent or removed them.',
  ],
  applying: ['Updating Fixora Technician', 'The page will reload in a moment.'],
  applying_words: [
    'Fixora Technician will finish updating later',
    'Nothing reloads while this page holds words Fixora did not save. The update finishes once you have sent or removed them.',
  ],
  applying_held: [
    'Fixora Technician will finish updating when you leave this page',
    'Nothing reloads while you are working here. Finish or send what you are working on first.',
  ],
};

/**
 * The update notice. Its polite live region (`aria-live="polite"`, `aria-atomic`) is ALWAYS
 * rendered and only its text changes, so screen readers announce each change (FIX-HO-018 review
 * m10). It has no `role="status"` and its attributes are namespaced (`data-pwa`, `data-pwa-state`),
 * never the app-wide `data-state` of the state views (the FIX-HO-018 battery regression); it can
 * take focus, so the "applying" state, which removes the button that had focus, moves focus to the
 * text instead of dropping it.
 */
export function UpdateNoticeView({
  notice,
  onUpdate,
  onDismiss,
  statusRef,
}: {
  readonly notice: UpdateNotice;
  readonly onUpdate: () => void;
  readonly onDismiss: () => void;
  readonly statusRef?: Ref<HTMLDivElement>;
}) {
  const copy = notice === 'none' ? undefined : UPDATE_COPY[notice];
  const actionable = notice === 'ready' || notice === 'updated_elsewhere';
  return (
    <div
      className={copy === undefined ? undefined : 'pwa-notice'}
      data-pwa="update"
      data-pwa-state={notice}
    >
      <div
        aria-live="polite"
        aria-atomic="true"
        id="pwa-update-status"
        tabIndex={-1}
        ref={statusRef}
      >
        {copy === undefined ? null : (
          <>
            <h2>{copy[0]}</h2>
            <p>{copy[1]}</p>
          </>
        )}
      </div>
      {actionable || notice === 'ready_pending' || notice === 'ready_unread' ? (
        <p className="pwa-actions">
          {actionable ? (
            <button type="button" onClick={onUpdate}>
              {notice === 'updated_elsewhere' ? 'Reload now' : 'Update now'}
            </button>
          ) : null}
          <button type="button" className="secondary" onClick={onDismiss}>
            Not now
          </button>
        </p>
      ) : null}
    </div>
  );
}

/**
 * Pending local state another version of the app kept and this build could not use (D8): it was
 * removed, never sent. Names no words, job or person.
 */
export function LocalStateNoticeView({
  outcome,
  onAcknowledge,
}: {
  readonly outcome: LocalStateOutcome;
  readonly onAcknowledge: () => void;
}) {
  if (outcome.recordsRemoved === 0 && outcome.changesRemoved === 0) return null;
  const changes =
    outcome.changesRemoved === 1
      ? '1 change waiting to be sent'
      : `${String(outcome.changesRemoved)} changes waiting to be sent`;
  const what =
    outcome.changesRemoved === 0
      ? 'Work'
      : outcome.recordsRemoved === 0
        ? changes
        : `${changes}, and other work,`;
  return (
    <section
      className="pwa-notice"
      aria-labelledby="pwa-local-state-title"
      data-pwa="local-state"
      data-pwa-state="rejected"
    >
      <h2 id="pwa-local-state-title">Some work on this device could not be used</h2>
      <p>
        {what} kept on this device by another version of the app could not be used by this version.
        Nothing of it was sent to Fixora, and it is no longer kept on this device. If it still
        applies, enter it again.
      </p>
      <p className="pwa-actions">
        <button type="button" className="secondary" onClick={onAcknowledge}>
          Got it
        </button>
      </p>
    </section>
  );
}

/** "About this app" (section 11's build identity), in the app frame's footer. */
export function AppInfoView({
  version,
  buildId,
  deployedAt,
  apiContractRange,
}: {
  readonly version: string;
  readonly buildId: string;
  readonly deployedAt: string;
  readonly apiContractRange: string;
}) {
  return (
    <details data-pwa="app-info">
      <summary>About this app</summary>
      <dl>
        <dt>Version</dt>
        <dd>{version}</dd>
        <dt>Build</dt>
        <dd>{buildId}</dd>
        <dt>Built</dt>
        <dd>{deployedAt}</dd>
        <dt>Service connection</dt>
        <dd>{apiContractRange}</dd>
      </dl>
      <p>
        To install Fixora Technician, use your browser&apos;s Install option, or on iPhone and iPad
        tap Share, then Add to Home Screen.
      </p>
    </details>
  );
}

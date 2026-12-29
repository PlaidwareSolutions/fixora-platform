import type { Ref } from 'react';

import type { InstallOffer } from '../../lib/pwa/install-controller';
import type { UpdateNotice } from '../../lib/pwa/update-controller';

/**
 * The FIX-HO-018 notices, as pure views (no DOM library in the component tests, plan D15 of
 * FIX-HO-001). Plain chrome wording, not for release copy review: no promise about what an update
 * contains, and no install pressure (one offer, a "Not now" that is honoured).
 */

const UPDATE_COPY: Readonly<Record<Exclude<UpdateNotice, 'none'>, readonly [string, string]>> = {
  ready: [
    'A new version of Fixora is ready',
    'Update when you are ready. What you have already sent is kept.',
  ],
  updated_elsewhere: [
    'Fixora was updated',
    'Fixora was updated in another tab or window. Reload this page when you are ready.',
  ],
  applying: ['Updating Fixora', 'The page will reload in a moment.'],
  applying_held: [
    'Fixora will finish updating when you leave this page',
    'Nothing reloads while you are working here. Finish or send what you are working on first.',
  ],
};

/**
 * The update notice. Its polite live region (`aria-live="polite"`, `aria-atomic`) is ALWAYS
 * rendered and only its text changes, so screen readers announce each change (review m10). It
 * deliberately has no `role="status"`: the screens' own state views are the page's one status
 * role, and an always-present second one made `getByRole('status')` ambiguous (battery
 * regression, ho-021); the live-region semantics are the same. Its attributes are namespaced
 * (`data-pwa`, `data-pwa-state`), never the app-wide `data-state` of the state views; it can take focus, so the "applying" state,
 * which removes the button that had focus, moves focus to the text instead of dropping it.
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
      {actionable ? (
        <p className="pwa-actions">
          <button type="button" onClick={onUpdate}>
            {notice === 'updated_elsewhere' ? 'Reload now' : 'Update now'}
          </button>
          <button type="button" className="secondary" onClick={onDismiss}>
            Not now
          </button>
        </p>
      ) : null}
    </div>
  );
}

export function InstallOfferView({
  offer,
  onInstall,
  onDismiss,
}: {
  readonly offer: InstallOffer;
  readonly onInstall: () => void;
  readonly onDismiss: () => void;
}) {
  if (offer === 'none') return null;
  return (
    <section
      className="pwa-notice"
      aria-labelledby="pwa-install-title"
      data-pwa="install"
      data-pwa-state={offer}
    >
      <h2 id="pwa-install-title">Add Fixora to your home screen</h2>
      {offer === 'prompt' ? (
        <p>Open Fixora like an app, straight from your home screen.</p>
      ) : (
        <p>
          To add Fixora to your home screen, tap the Share button in your browser, then choose{' '}
          <strong>Add to Home Screen</strong>.
        </p>
      )}
      <p className="pwa-actions">
        {offer === 'prompt' ? (
          <button type="button" onClick={onInstall}>
            Install
          </button>
        ) : null}
        <button type="button" className="secondary" onClick={onDismiss}>
          {offer === 'prompt' ? 'Not now' : 'Got it'}
        </button>
      </p>
    </section>
  );
}

/** The day of the build, the same on the server and in the browser; what is no date stays as it is. */
function builtOn(at: string): string {
  const day = new Date(at);
  return Number.isNaN(day.getTime())
    ? at
    : new Intl.DateTimeFormat('en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'UTC',
      }).format(day) + ' UTC';
}

/** The build identity on the support page (section 11). Only support needs more than the version, so the rest is folded away. */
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
    <section className="card" aria-labelledby="app-info-title" data-pwa="app-info">
      <h2 id="app-info-title">About this app</h2>
      <dl>
        <dt>Version</dt>
        <dd>{version}</dd>
      </dl>
      <details className="more">
        <summary>Details for support</summary>
        <dl>
          <dt>Build</dt>
          <dd>{buildId}</dd>
          <dt>Built</dt>
          <dd>{builtOn(deployedAt)}</dd>
          <dt>Service connection</dt>
          <dd>{apiContractRange}</dd>
        </dl>
      </details>
    </section>
  );
}

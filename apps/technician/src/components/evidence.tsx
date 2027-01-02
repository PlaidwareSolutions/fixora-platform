'use client';

import {
  type ClientState,
  classifyFailure,
  createCorrelation,
  photoCopy,
} from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, type Ref, useCallback, useEffect, useRef, useState } from 'react';

import { useMountBinding, useServices } from '../lib/app-context';
import { isRequestId } from '../lib/brief';
import { isOnline } from '../lib/connectivity';
import {
  type Attempt,
  type EvidenceItem,
  type EvidenceKind,
  type EvidenceLimits,
  type EvidenceView,
  type Failed,
  type NamedField,
  type Problem,
  EVIDENCE_KINDS,
  FINAL,
  KIND_WORDS,
  LINK_FAILURES_BEFORE_NEW_SLOT,
  attachPhoto,
  cleared,
  isAttached,
  loadEvidence,
  localRefusal,
  nextStep,
  problemOf,
  requestSlot,
  sizeWords,
  slotOf,
  typeWords,
  withFailure,
  withSlot,
} from '../lib/evidence';
import { findWorkOrder } from '../lib/findings';
import { type ReadGate, createReadGate } from '../lib/read-gate';
import { ROUTES, partsPath, scopePath } from '../lib/routes';
import { whenHere } from '../lib/time';
import { type UploadLink, putObject, xhrTransport } from '../lib/uploader';
import { isExpiredAnswer } from '../lib/use-load';
import type { AbandonStage } from '../lib/telemetry/abandonment';
import { useHoldsUnsent } from '../lib/telemetry/use-holds-unsent';
import { StateView } from './state-view';

/**
 * The evidence screen (FIX-TECH-010). "Photos on this job" lists every evidence row as the server
 * holds it; a photo is shown as attached only from the server's read, after the server confirmed the
 * stored object. Adding a photo is offered exactly when the server says a photo may be added
 * (`can_add_evidence`), the environment configures what Fixora takes (`evidence_limits`) and this app
 * knows where to send it (the storage origin). The photo, what it shows and the server's slot stay on
 * the page through every failure; the upload link lives only in a ref of the running attempt. Nothing
 * is kept on the device and nothing is sent while the device says it is offline (OD-W5-12 option A).
 */

/** The screen's whole state: a function of what the server said, plus what is in flight. */
export type Screen =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  /** The person's own lists name no work order of this job (one answer for every reason). */
  | { readonly phase: 'absent' }
  /** The evidence read was refused (403 or 404: one answer, no reason claimed). */
  | { readonly phase: 'refused' }
  /** The server answered with a body this app cannot show safely. */
  | { readonly phase: 'unreadable' }
  | { readonly phase: 'ready'; readonly view: EvidenceView };

/** What the running attempt is doing (Client Experience Standard section 16). */
export type Phase = 'idle' | 'requesting' | 'uploading' | 'attaching';

/** A photo chosen or taken on this page, not yet sent (`CAPTURED_LOCAL`). */
export interface Picked {
  readonly file: Blob;
  readonly contentType: string;
  readonly sizeBytes: number;
}

export type Notice =
  /**
   * The server answered the attach with this photo attached (review n7: the list shows it only
   * once the read lists it; until then the notice says the list is being read again).
   */
  | { readonly kind: 'attached'; readonly evidenceId: string }
  /** A read named another work order for the job: the photo of the earlier one was dropped (m4). */
  | { readonly kind: 'work_order_changed' }
  /** The device's camera gave no photo (closed, or blocked). */
  | { readonly kind: 'no_photo' }
  /** The phone's own details could not be taken out of the photo, so it is not used. */
  | { readonly kind: 'not_clean' }
  /** The device named no type for the file, so the contract's request cannot be made. */
  | { readonly kind: 'no_type' };

export interface EvidenceHandlers {
  readonly choose: (kind: EvidenceKind) => void;
  readonly pick: (file: File | undefined, fromCamera: boolean) => void;
  readonly send: () => void;
  readonly retry: () => void;
  readonly check: (item: EvidenceItem) => void;
  readonly remove: () => void;
  readonly reload: () => void;
}

const VISUALLY_HIDDEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

export const PROBLEM_TITLES: Readonly<Record<Problem, string>> = Object.freeze({
  not_accepted: 'Fixora did not accept this file',
  not_set_up: 'Fixora is not taking photos yet',
  file_refused: 'Fixora does not take this file',
  not_now: 'Photos cannot be added to this job right now',
  forbidden: 'Fixora did not let you add this photo',
  refused: 'Fixora did not take this request',
  not_stored: 'The photo did not reach Fixora',
  start_over: 'This upload cannot be finished',
  not_taken: 'Fixora could not take the photo right now',
  unknown: 'We could not confirm whether the photo was attached',
  upload_failed: 'The photo could not be sent',
  offline: 'You are offline, so nothing was sent',
  failed: 'We could not confirm whether the photo was attached',
});

const KEPT = 'The photo and what it shows are kept on this page.';
export const PROBLEM_BODIES: Readonly<Record<Problem, string>> = Object.freeze({
  not_accepted: 'It is not attached. Choose another photo, or remove this one.',
  not_set_up: `It is not attached. Photo upload is not set up yet. ${KEPT}`,
  file_refused: 'It is not attached. Choose another photo, or remove this one.',
  not_now: `It is not attached. The scope screen shows where the job stands. ${KEPT}`,
  forbidden:
    'It is not attached. Fixora does not say why here. If you think this is wrong, contact your company or Fixora.',
  refused:
    'It is not attached. Fixora does not say why here. If you think this is wrong, contact your company or Fixora.',
  not_stored: `It is not attached. Try again sends the photo again. ${KEPT}`,
  start_over: `It is not attached. Try again starts a new upload of the same photo; nothing is attached twice. ${KEPT}`,
  not_taken: `It is not attached. Try again in a moment. ${KEPT}`,
  unknown:
    'It may or may not have been attached. Try again checks with Fixora and cannot attach it twice.',
  upload_failed: `It is not attached. Try again sends it again. ${KEPT}`,
  offline: `Nothing was kept to send later. ${KEPT} Send it once you are connected.`,
  failed:
    'It may or may not have been attached. Try again checks with Fixora and cannot attach it twice.',
});

const FIELD_WORDS: Readonly<Record<NamedField, string>> = Object.freeze({
  evidence_kind: 'what the photo shows',
  content_type: 'the type of file',
  size_bytes: 'the size of the file',
});

/** What Fixora takes, in words, from the server's limits. */
export function limitsWords(limits: EvidenceLimits): string {
  return `Fixora takes ${limits.allowedContentTypes.map(typeWords).join(', ')} photos of up to ${sizeWords(limits.maxSizeBytes)} each.`;
}

const PHASE_WORDS: Readonly<Record<Exclude<Phase, 'idle'>, string>> = Object.freeze({
  requesting: 'Asking Fixora for an upload. The photo is not attached yet.',
  uploading: 'Sending the photo. It is not attached yet.',
  attaching: 'Asking Fixora to check and attach the photo. It is not attached yet.',
});

const PREPARING = 'Getting the photo ready. This can take a few seconds.';

/** What the persistent live region says; empty while nothing has changed yet. */
export function announcementOf(
  phase: Phase,
  attempt: Attempt | undefined,
  notice: Notice | undefined,
  preparing = false,
): string {
  if (phase !== 'idle') return PHASE_WORDS[phase];
  if (preparing) return PREPARING;
  if (attempt?.failed !== undefined) return PROBLEM_TITLES[attempt.failed.problem];
  if (notice?.kind === 'attached') return 'Fixora confirmed the photo is attached.';
  return '';
}

/**
 * Whether "Try again" can help with this attempt (the server's answer decides, by its code). The link
 * and the clock only choose between sending again and a new slot, never whether a step exists, so
 * this reads neither (it runs during render).
 */
export function retryOffered(attempt: Attempt): boolean {
  if (attempt.failed === undefined) return false;
  return nextStep(attempt, undefined, 0) !== 'none';
}

function Facts({
  kind,
  contentType,
  sizeBytes,
}: {
  kind: EvidenceKind;
  contentType: string;
  sizeBytes: number;
}) {
  return (
    <p className="notice" data-testid="evidence-facts">
      {KIND_WORDS[kind]}: <span className="evidence-text">{typeWords(contentType)}</span>,{' '}
      {sizeWords(sizeBytes)}
    </p>
  );
}

function AttemptPanel({
  attempt,
  phase,
  progress,
  limits,
  canRetry,
  handlers,
  focusRef,
}: {
  readonly attempt: Attempt;
  readonly phase: Phase;
  readonly progress: number | null;
  readonly limits: EvidenceLimits | null;
  readonly canRetry: boolean;
  readonly handlers: EvidenceHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  const failed: Failed | undefined = attempt.failed;
  const state = phase !== 'idle' ? phase : failed === undefined ? 'waiting' : failed.problem;
  return (
    <section
      className="profile"
      aria-labelledby="evidence-attempt-heading"
      data-testid="evidence-attempt"
      data-evidence-state={state}
      tabIndex={-1}
      ref={focusRef}
    >
      <h2 id="evidence-attempt-heading">
        {failed === undefined ? 'Your photo' : PROBLEM_TITLES[failed.problem]}
      </h2>
      <Facts kind={attempt.kind} contentType={attempt.contentType} sizeBytes={attempt.sizeBytes} />
      {phase === 'idle' ? null : <p data-testid="evidence-attempt-state">{PHASE_WORDS[phase]}</p>}
      {phase === 'uploading' && progress !== null ? (
        <p>
          <label htmlFor="evidence-progress">Sent so far</label>{' '}
          <progress
            id="evidence-progress"
            data-testid="evidence-progress"
            max={100}
            value={progress}
          >
            {String(progress)}%
          </progress>
        </p>
      ) : null}
      {failed === undefined ? null : (
        <>
          <p data-testid="evidence-problem">
            {attempt.file === null &&
            (failed.problem === 'not_stored' || failed.problem === 'start_over')
              ? 'It is not attached. The photo is not on this page, so take or choose it again.'
              : PROBLEM_BODIES[failed.problem]}
          </p>
          {failed.local === true ? (
            <p data-testid="evidence-refused-here">
              Nothing was sent: this device checked it against what Fixora takes.
            </p>
          ) : null}
          {failed.problem === 'file_refused' && limits !== null ? (
            <p data-testid="evidence-limits-refused">{limitsWords(limits)}</p>
          ) : null}
          {failed.problem === 'not_accepted' && failed.fields.length > 0 ? (
            <p data-testid="evidence-invalid-fields">
              Fixora named what it did not accept:{' '}
              {failed.fields.map((f) => FIELD_WORDS[f]).join(', ')}.
            </p>
          ) : null}
          {failed.reference === undefined ? null : (
            <p>
              Support reference: <code data-testid="support-reference">{failed.reference}</code>
            </p>
          )}
          <p>
            {canRetry ? (
              <>
                <button type="button" onClick={handlers.retry} data-testid="evidence-retry">
                  Try again
                </button>{' '}
              </>
            ) : null}
            <button type="button" onClick={handlers.remove} data-testid="evidence-remove">
              Remove this photo from this page
            </button>
          </p>
          <p className="notice">
            Removing it here deletes nothing at Fixora. A photo Fixora attached stays attached.
          </p>
        </>
      )}
    </section>
  );
}

function ItemView({
  item,
  checkable,
  onCheck,
}: {
  readonly item: EvidenceItem;
  readonly checkable: boolean;
  readonly onCheck: () => void;
}) {
  return (
    <li data-testid="evidence-item" data-status={item.status}>
      <Facts kind={item.kind} contentType={item.contentType} sizeBytes={item.sizeBytes} />
      {item.status === 'attached' && item.attachedAt !== null ? (
        <p data-testid="evidence-item-attached">
          <strong>Attached. Fixora confirmed it</strong>{' '}
          <time dateTime={item.attachedAt}>{whenHere(item.attachedAt)}</time>.
        </p>
      ) : item.status === 'open' ? (
        <p data-testid="evidence-item-open">
          Started, not confirmed by Fixora. It is not evidence yet.
        </p>
      ) : (
        <p data-testid="evidence-item-not-attached">Not attached.</p>
      )}
      {checkable ? (
        <p>
          <button type="button" onClick={onCheck} data-testid="evidence-check">
            Check with Fixora
          </button>{' '}
          <span className="notice">
            If this photo already reached storage, Fixora attaches it now; it cannot be attached
            twice.
          </span>
        </p>
      ) : null}
    </li>
  );
}

/** The kind choice, the two capture controls and the chosen photo, before it is sent. */
function CaptureForm({
  limits,
  kind,
  kindProblem,
  picked,
  preparing,
  handlers,
}: {
  readonly limits: EvidenceLimits;
  readonly kind: EvidenceKind | null;
  readonly kindProblem: boolean;
  readonly picked: Picked | undefined;
  readonly preparing: boolean;
  readonly handlers: EvidenceHandlers;
}) {
  const accept = limits.allowedContentTypes.join(',');
  const cameraRef = useRef<HTMLInputElement>(null);
  // the camera closed with no photo (or was blocked): the `cancel` event of the file input
  useEffect(() => {
    const input = cameraRef.current;
    if (input === null) return undefined;
    const cancelled = () => {
      handlers.pick(undefined, true);
    };
    input.addEventListener('cancel', cancelled);
    return () => {
      input.removeEventListener('cancel', cancelled);
    };
  }, [handlers]);
  return (
    <form
      data-testid="evidence-form"
      aria-labelledby="evidence-form-heading"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        handlers.send();
      }}
    >
      <h2 id="evidence-form-heading">Add a photo</h2>
      <p className="notice" data-testid="evidence-limits">
        {limitsWords(limits)} A photo is evidence only once Fixora attaches it.
      </p>
      <fieldset
        aria-describedby={kindProblem ? 'evidence-kind-problem' : undefined}
        data-testid="evidence-kinds"
      >
        <legend>What the photo shows</legend>
        {EVIDENCE_KINDS.map((k) => (
          <p key={k}>
            <input
              type="radio"
              id={`evidence-kind-${k}`}
              name="evidence-kind"
              value={k}
              checked={kind === k}
              aria-invalid={kindProblem ? true : undefined}
              data-testid={`evidence-kind-${k}`}
              onChange={() => {
                handlers.choose(k);
              }}
            />{' '}
            <label htmlFor={`evidence-kind-${k}`}>{KIND_WORDS[k]}</label>
          </p>
        ))}
        {kindProblem ? (
          <p id="evidence-kind-problem" className="notice" data-testid="evidence-kind-problem">
            Choose what the photo shows before sending it.
          </p>
        ) : null}
      </fieldset>
      <p>
        <label htmlFor="evidence-camera">Take a photo</label>{' '}
        <span id="evidence-camera-help" className="notice">
          Opens this device&apos;s camera. The device asks for the camera only now.
        </span>{' '}
        <input
          ref={cameraRef}
          id="evidence-camera"
          type="file"
          accept={accept}
          capture="environment"
          aria-describedby="evidence-camera-help"
          data-testid="evidence-camera"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            handlers.pick(file, true);
          }}
        />
      </p>
      <p>
        <label htmlFor="evidence-file">Choose a photo from this device</label>{' '}
        <input
          id="evidence-file"
          type="file"
          accept={accept}
          data-testid="evidence-file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file !== undefined) handlers.pick(file, false);
          }}
        />
      </p>
      {preparing ? <p data-testid="evidence-preparing">{PREPARING}</p> : null}
      {picked === undefined ? null : (
        <section aria-labelledby="evidence-picked-heading" data-testid="evidence-picked">
          <h3 id="evidence-picked-heading">The photo on this page</h3>
          <p className="notice">
            <span className="evidence-text">{typeWords(picked.contentType)}</span>,{' '}
            {sizeWords(picked.sizeBytes)}. It is on this page only and is not evidence until Fixora
            attaches it.
          </p>
          <p>
            <button type="submit" data-testid="evidence-send">
              Send the photo to Fixora
            </button>{' '}
            <button type="button" onClick={handlers.remove} data-testid="evidence-picked-remove">
              Remove this photo from this page
            </button>
          </p>
        </section>
      )}
    </form>
  );
}

/** The photos of the job, the attempt and the capture controls, from the server's read. */
export function EvidenceRegion({
  view,
  uploadOffered,
  attempt,
  phase,
  progress,
  picked,
  kind,
  kindProblem,
  notice,
  canRetry,
  handlers,
  focusRef,
  refreshing = false,
  preparing = false,
}: {
  readonly view: EvidenceView;
  /** This app knows the storage origin (D-6). */
  readonly uploadOffered: boolean;
  readonly attempt: Attempt | undefined;
  readonly phase: Phase;
  readonly progress: number | null;
  readonly picked: Picked | undefined;
  readonly kind: EvidenceKind | null;
  readonly kindProblem: boolean;
  readonly notice: Notice | undefined;
  readonly canRetry: boolean;
  readonly handlers: EvidenceHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
  readonly refreshing?: boolean;
  /** The copy of a chosen photo is being made. */
  readonly preparing?: boolean;
}) {
  const busy = phase !== 'idle' || refreshing;
  let controls: ReactNode = null;
  if (attempt !== undefined) {
    controls = (
      <AttemptPanel
        attempt={attempt}
        phase={phase}
        progress={progress}
        limits={view.limits}
        canRetry={canRetry && !busy}
        handlers={handlers}
        focusRef={focusRef}
      />
    );
  } else if (!view.canAdd) {
    controls = (
      <p data-testid="evidence-closed">
        Fixora does not offer adding photos to this job right now. The scope screen shows where the
        job stands.
      </p>
    );
  } else if (view.limits === null || !uploadOffered) {
    controls = <p data-testid="evidence-not-set-up">Photo upload is not available yet.</p>;
  } else if (!busy) {
    controls = (
      <CaptureForm
        limits={view.limits}
        kind={kind}
        kindProblem={kindProblem}
        picked={picked}
        preparing={preparing}
        handlers={handlers}
      />
    );
  }
  // review m1: attaching needs the store too, so no check is offered while no upload is available
  const offerCheck =
    !busy && attempt === undefined && view.canAdd && view.limits !== null && uploadOffered;
  return (
    <>
      {notice === undefined ? null : (
        <section
          className="profile"
          data-testid="evidence-result"
          data-evidence-notice={notice.kind}
          aria-labelledby="evidence-result-heading"
          tabIndex={-1}
          ref={attempt === undefined ? focusRef : undefined}
        >
          <h2 id="evidence-result-heading">{noticeWords(notice, view, refreshing).title}</h2>
          <p>{noticeWords(notice, view, refreshing).body}</p>
        </section>
      )}
      {controls}
      <section className="profile" aria-labelledby="evidence-heading" data-testid="evidence">
        <h2 id="evidence-heading">Photos on this job</h2>
        {view.items.length === 0 ? (
          <p data-testid="evidence-empty">No photos are attached to this job.</p>
        ) : (
          <ul className="plain" data-testid="evidence-list">
            {view.items.map((item) => (
              <ItemView
                key={item.id}
                item={item}
                checkable={offerCheck && item.status === 'open'}
                onCheck={() => {
                  handlers.check(item);
                }}
              />
            ))}
          </ul>
        )}
        <p className="notice">Fixora does not show the photos themselves on this screen.</p>
      </section>
    </>
  );
}

/**
 * What the notice says (review n7). After an attach the list is the server's read: the notice says
 * the photo is listed only when the read lists it as attached, says the list is being read again
 * while that read runs, and otherwise says the list does not show it yet.
 */
export function noticeWords(
  notice: Notice,
  view: EvidenceView,
  refreshing: boolean,
): { readonly title: string; readonly body: string } {
  if (notice.kind === 'attached') {
    const listed = view.items.some((i) => i.id === notice.evidenceId && i.status === 'attached');
    if (listed && !refreshing) {
      return {
        title: 'Photo attached. Fixora confirmed it.',
        body: 'It is listed under Photos on this job as Fixora holds it.',
      };
    }
    return {
      title: 'Fixora confirmed the photo is attached',
      body: refreshing
        ? 'The list of photos is being read again.'
        : 'The list below does not show it yet. Read the photos again to check.',
    };
  }
  if (notice.kind === 'work_order_changed') {
    return {
      title: 'This job now has another work order',
      body: 'The photo that was on this page was for the earlier one and was removed from this page; nothing was attached to the new one. Take or choose the photo again.',
    };
  }
  if (notice.kind === 'no_photo') {
    return {
      title: 'No photo was taken',
      body: 'If the camera is blocked for this app, allow it in the device settings, or choose a photo from this device instead. Nothing else on this page changed.',
    };
  }
  if (notice.kind === 'not_clean') {
    return {
      title: 'This photo cannot be used',
      body: 'We could not take the place, time and phone details out of it, so it was not added. Take the photo again, or save it as a JPEG and choose it again.',
    };
  }
  return {
    title: 'This file cannot be sent',
    body: 'This device did not say what type of file it is, so it cannot be sent. Choose a photo saved by the camera.',
  };
}

/** The links to the neighbouring screens; drawn only when no send or re-read is in flight. */
function Neighbours({ requestId }: { readonly requestId: string }) {
  const scope = scopePath(requestId);
  const parts = partsPath(requestId);
  return (
    <nav aria-label="This job" data-testid="evidence-links">
      {scope === undefined ? null : (
        <p>
          <Link href={scope} data-testid="evidence-scope-link">
            The scope of this job
          </Link>
        </p>
      )}
      {parts === undefined ? null : (
        <p>
          <Link href={parts} data-testid="evidence-parts-link">
            Parts used on this job
          </Link>
        </p>
      )}
      <p>
        <Link href={ROUTES.jobs} data-testid="back-to-jobs">
          Back to My jobs
        </Link>
      </p>
    </nav>
  );
}

export interface EvidenceBodyProps {
  readonly screen: Screen;
  readonly requestId: string;
  readonly uploadOffered: boolean;
  readonly attempt: Attempt | undefined;
  readonly phase: Phase;
  readonly progress: number | null;
  readonly picked: Picked | undefined;
  readonly kind: EvidenceKind | null;
  readonly kindProblem: boolean;
  readonly notice: Notice | undefined;
  readonly canRetry: boolean;
  readonly handlers: EvidenceHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
  readonly preparing?: boolean;
  readonly refreshing?: boolean;
  /** A background re-read failed: the last view is kept with a small notice (rule 6). */
  readonly rereadFailed?: boolean;
}

/** The presentational body (static-markup testable). */
export function EvidenceBody(props: EvidenceBodyProps) {
  const { screen, requestId, phase, handlers, refreshing = false, rereadFailed = false } = props;
  const busy = phase !== 'idle' || refreshing;
  const reread = busy ? null : (
    <p>
      <button type="button" onClick={handlers.reload} data-testid="evidence-refresh">
        Read the photos again
      </button>
    </p>
  );
  let content: ReactNode;
  switch (screen.phase) {
    case 'loading':
      content = <StateView state="loading" />;
      break;
    case 'error':
      content = (
        <StateView
          state={screen.state}
          reference={screen.reference}
          onRetry={handlers.reload}
          alwaysRetry
        />
      );
      break;
    case 'absent':
    case 'refused':
    case 'unreadable':
      content = (
        <section
          className="profile"
          data-testid={`evidence-${screen.phase}`}
          aria-labelledby="evidence-closed-heading"
        >
          <h2 id="evidence-closed-heading">
            {screen.phase === 'unreadable'
              ? 'The photos could not be shown'
              : 'The photos of this job are not available to you'}
          </h2>
          <p>
            {screen.phase === 'absent'
              ? 'Fixora lists no work order of this job for you, so no photo can be added here. My jobs shows the jobs Fixora holds for you.'
              : screen.phase === 'refused'
                ? 'Fixora is not showing the photos of this job to you. My jobs shows the jobs Fixora holds for you.'
                : 'Fixora sent an answer this app cannot show safely. Nothing from it is displayed.'}
          </p>
          {reread}
        </section>
      );
      break;
    case 'ready':
      content = (
        <>
          {rereadFailed ? (
            <p className="notice" data-testid="evidence-reread-failed">
              The latest check with Fixora failed, so what is shown may not be the newest record.
              Read the photos again to check.
            </p>
          ) : null}
          <EvidenceRegion {...props} view={screen.view} refreshing={refreshing} />
          {reread}
        </>
      );
      break;
  }
  return (
    <>
      <div
        aria-live="polite"
        aria-atomic="true"
        data-testid="evidence-live"
        style={VISUALLY_HIDDEN}
      >
        {announcementOf(phase, props.attempt, props.notice, props.preparing)}
      </div>
      {content}
      {busy ? null : <Neighbours requestId={requestId} />}
    </>
  );
}

/**
 * FIX-TECH-019 Part 2 D-4: what the evidence screen holds unsent: a photo in memory that Fixora has
 * not attached (also while its upload runs: leaving stops it), or what the photo shows chosen alone.
 */
export function unsentStage(
  screen: Screen,
  picked: Picked | undefined,
  kind: EvidenceKind | null,
): AbandonStage | undefined {
  if (picked !== undefined) return 'photo_unsent';
  return screen.phase === 'ready' && kind !== null ? 'entry_unsent' : undefined;
}

/** The photos of one job: find its work order, read the evidence, add one photo at a time. */
export function EvidenceScreen({ requestId }: { readonly requestId: string }) {
  const { api, session, reporter, settings } = useServices();
  // G-CMD-RETRY-PERSON-1: the screen's ONE binding, taken at mount (plan section 0)
  const bound = useMountBinding();
  const valid = isRequestId(requestId);
  const [screen, setScreen] = useState<Screen>({ phase: 'loading' });
  const [attempt, setAttempt] = useState<Attempt | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState<number | null>(null);
  const [picked, setPicked] = useState<Picked | undefined>(undefined);
  const [kind, setKind] = useState<EvidenceKind | null>(null);
  const [kindProblem, setKindProblem] = useState(false);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const [readTick, setReadTick] = useState(0);
  const [focusTick, setFocusTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [rereadFailed, setRereadFailed] = useState(false);
  const [gate] = useState<ReadGate>(() => createReadGate());
  const mounted = useRef(true);
  const busyRef = useRef(false);
  /** Counts the choices, so that only the last photo chosen is taken in. */
  const pickRef = useRef(0);
  const [preparing, setPreparing] = useState(false);
  const backgroundRef = useRef(false);
  /** The upload link of the running attempt: a credential, in memory only, never state or a URL. */
  const linkRef = useRef<UploadLink | undefined>(undefined);
  /** Review m3: the running attempt's controller, aborted when the screen goes away. */
  const abortRef = useRef<AbortController | undefined>(undefined);
  const viewRef = useRef<EvidenceView | undefined>(undefined);
  const ownerRef = useRef<string | undefined>(undefined);
  const focusRef = useRef<HTMLElement>(null);
  const route = '/jobs/[requestId]/evidence';
  // FIX-TECH-019 Part 2: the screen's one holdsUnsent signal
  useHoldsUnsent(route, unsentStage(screen, picked, kind));
  const uploadOffered = settings.storageOrigin !== undefined;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      gate.close();
      linkRef.current = undefined;
      // review m3: leaving the screen abandons the attempt; nothing continues unseen
      abortRef.current?.abort();
    };
  }, [gate]);

  const focusSoon = useCallback(() => {
    setFocusTick((n) => n + 1);
  }, []);

  /** After any answer: read again, offering no action until the new read has applied. */
  const reread = useCallback(() => {
    if (!mounted.current) return;
    backgroundRef.current = true;
    setRefreshing(true);
    setReadTick((n) => n + 1);
  }, []);

  /** Runs the steps of one attempt from where it stands, until it is attached or a step fails. */
  const run = useCallback(
    async (start: Attempt) => {
      const view = viewRef.current;
      if (view === undefined || busyRef.current) return;
      // review m4: a photo is sent only to the work order it was started on
      if (start.workOrderId !== view.workOrderId) {
        linkRef.current = undefined;
        setAttempt(undefined);
        setNotice({ kind: 'work_order_changed' });
        focusSoon();
        return;
      }
      // OD-W5-12 option A: nothing is sent while the device says it is offline
      if (!isOnline()) {
        setAttempt(withFailure(start, { problem: 'offline', fields: [] }));
        focusSoon();
        return;
      }
      busyRef.current = true;
      setNotice(undefined);
      const controller = new AbortController();
      abortRef.current = controller;
      /** Review m3: still on the screen; no step starts and nothing is reported after leaving. */
      // G-CMD-RETRY-PERSON-1: and still the person the screen was bound to (asked after every await)
      const live = (): boolean => mounted.current && !controller.signal.aborted && bound.current();
      const recovering = start.failed !== undefined;
      let current: Attempt = start;
      try {
        for (;;) {
          if (!live()) return;
          const step = nextStep(current, linkRef.current, Date.now());
          if (step === 'none') break;
          current = cleared(current);
          if (mounted.current) setAttempt(current);
          if (step === 'request') {
            setPhase('requesting');
            linkRef.current = undefined;
            const facts = {
              kind: current.kind,
              contentType: current.contentType,
              sizeBytes: current.sizeBytes,
            };
            const asked = await requestSlot(api, bound, view.workOrderId, facts);
            if (!live()) return;
            const failed = problemOf(asked);
            if (failed !== undefined || !asked.ok) {
              current = withFailure(current, failed ?? { problem: 'unknown', fields: [] });
              break;
            }
            const slot = slotOf(asked.data, view.workOrderId, facts);
            if (slot === undefined) {
              current = withFailure(current, { problem: 'unknown', fields: [] });
              break;
            }
            linkRef.current = slot.link;
            current = withSlot(current, slot.evidenceId);
            continue;
          }
          if (step === 'upload') {
            const link = linkRef.current;
            if (link === undefined || current.file === null) {
              current = withFailure(current, { problem: 'upload_failed', fields: [] });
              break;
            }
            setPhase('uploading');
            setProgress(0);
            const sent = await putObject({
              link,
              body: current.file,
              transport: xhrTransport,
              now: Date.now,
              signal: controller.signal,
              onProgress: (done, total) => {
                if (mounted.current && total > 0) setProgress(Math.floor((done / total) * 100));
              },
            });
            if (!live()) return;
            setProgress(null);
            if (sent.kind === 'stored' || sent.kind === 'exists') {
              current = Object.freeze({ ...current, stored: true });
              continue;
            }
            if (sent.kind === 'network') {
              const failures = current.linkFailures + 1;
              // a link that failed twice may have expired unseen: the next try asks for a new slot
              if (failures >= LINK_FAILURES_BEFORE_NEW_SLOT) linkRef.current = undefined;
              current = withFailure(
                current,
                { problem: 'upload_failed', fields: [] },
                { linkFailures: failures },
              );
              break;
            }
            // expired by the clock, refused, or a body that is not the signed one: a new slot next
            linkRef.current = undefined;
            current = withFailure(current, { problem: 'upload_failed', fields: [] });
            break;
          }
          // attach: the server checks the stored object, then attaches it
          const evidenceId = current.evidenceId;
          if (evidenceId === null || !live()) break;
          setPhase('attaching');
          const attached = await attachPhoto(api, bound, view.workOrderId, evidenceId);
          // an attach already sent may still complete at Fixora; nothing is reported after leaving
          if (!live()) return;
          const failed = problemOf(attached);
          if (
            failed === undefined &&
            attached.ok &&
            isAttached(attached.data, view.workOrderId, evidenceId)
          ) {
            linkRef.current = undefined;
            reporter.report({
              kind: 'funnel',
              name: recovering ? 'evidence_upload_recovered' : 'evidence_attached',
              route,
            });
            setAttempt(undefined);
            setPicked(undefined);
            setKind(null);
            setNotice({ kind: 'attached', evidenceId });
            return;
          }
          if (failed?.problem === 'not_stored') {
            current = withFailure(current, failed, { stored: false });
          } else if (failed?.problem === 'start_over') {
            linkRef.current = undefined;
            current = withFailure(current, failed, { stored: false });
          } else {
            current = withFailure(current, failed ?? { problem: 'unknown', fields: [] });
          }
          break;
        }
        if (current.failed !== undefined) {
          reporter.report({
            kind: 'error',
            name: 'evidence_upload_failed',
            route,
            state: current.failed.problem,
          });
        }
        if (mounted.current) setAttempt(current);
      } finally {
        busyRef.current = false;
        if (abortRef.current === controller) abortRef.current = undefined;
        if (mounted.current) {
          setPhase('idle');
          setProgress(null);
          focusSoon();
          reread();
        }
      }
    },
    [api, bound, reporter, focusSoon, reread],
  );

  useEffect(() => {
    const token = gate.begin();
    const latest = (): boolean => gate.isLatest(token);
    const background = backgroundRef.current;
    backgroundRef.current = false;
    const { correlationId } = createCorrelation();
    const apply = (next: Screen): void => {
      if (!latest()) return;
      setScreen(next);
      setRefreshing(false);
      setRereadFailed(false);
    };
    const failed = (state: ClientState, reference: string): void => {
      if (!latest()) return;
      reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
      if (background && viewRef.current !== undefined) {
        setRefreshing(false);
        setRereadFailed(true);
        return;
      }
      apply({ phase: 'error', state, reference });
    };
    void (async () => {
      if (!valid) {
        apply({ phase: 'absent' });
        return;
      }
      const found = await session.withRenewal(
        () => findWorkOrder(api, requestId, correlationId),
        isExpiredAnswer,
      );
      if (!latest()) return;
      if (!found.ok) {
        failed(classifyFailure(found.failure), found.failure.correlationId);
        return;
      }
      const owner = found.data.userId;
      if (owner === undefined) {
        viewRef.current = undefined;
        apply({ phase: 'unreadable' });
        return;
      }
      if (ownerRef.current !== undefined && ownerRef.current !== owner) {
        // another person now: nothing of the earlier person stays on the screen
        linkRef.current = undefined;
        setAttempt(undefined);
        setPicked(undefined);
        setNotice(undefined);
      }
      ownerRef.current = owner;
      if (found.data.kind === 'absent') {
        viewRef.current = undefined;
        apply({ phase: 'absent' });
        return;
      }
      const { workOrderId } = found.data;
      const read = await session.withRenewal(
        () => loadEvidence(api, workOrderId, correlationId),
        isExpiredAnswer,
      );
      if (!latest()) return;
      if (!read.ok) {
        failed(classifyFailure(read.failure), read.failure.correlationId);
        return;
      }
      if (read.data.kind !== 'evidence') {
        viewRef.current = undefined;
        apply({ phase: read.data.kind });
        return;
      }
      const previous = viewRef.current?.workOrderId;
      if (previous !== undefined && previous !== read.data.view.workOrderId) {
        // review m4: the job now names another work order; nothing of the earlier one stays
        linkRef.current = undefined;
        setAttempt(undefined);
        setPicked(undefined);
        setNotice({ kind: 'work_order_changed' });
      }
      viewRef.current = read.data.view;
      reporter.report({ kind: 'funnel', name: 'evidence_viewed', route });
      apply({ phase: 'ready', view: read.data.view });
    })();
  }, [api, session, reporter, requestId, readTick, valid, gate]);

  useEffect(() => {
    if (focusTick > 0) focusRef.current?.focus();
  }, [focusTick]);

  const handlers: EvidenceHandlers = {
    choose: (next) => {
      setKind(next);
      setKindProblem(false);
    },
    pick: (file, fromCamera) => {
      if (busyRef.current) return;
      pickRef.current += 1;
      setPreparing(false);
      if (file === undefined) {
        // the camera gave no photo: say so and keep everything else
        if (fromCamera) {
          setNotice({ kind: 'no_photo' });
          focusSoon();
        }
        return;
      }
      if (file.type === '' || file.size < 1) {
        setPicked(undefined);
        setNotice({ kind: 'no_type' });
        focusSoon();
        return;
      }
      setNotice(undefined);
      // the photo before it is no longer the one chosen
      setPicked(undefined);
      const view = viewRef.current;
      const chosen = pickRef.current;
      const [owner, workOrderId] = [ownerRef.current, view?.workOrderId];
      setPreparing(true);
      void (async () => {
        const copy = await photoCopy(file, view?.limits?.allowedContentTypes ?? []);
        // left, chosen again, or another person or work order by now: this photo is dropped
        if (!mounted.current || pickRef.current !== chosen) return;
        setPreparing(false);
        if (!bound.current()) return;
        if (ownerRef.current !== owner || viewRef.current?.workOrderId !== workOrderId) return;
        if (copy === undefined) {
          setNotice({ kind: 'not_clean' });
          focusSoon();
          return;
        }
        setPicked(Object.freeze({ file: copy, contentType: copy.type, sizeBytes: copy.size }));
        reporter.report({ kind: 'funnel', name: 'evidence_captured', route });
      })();
    },
    send: () => {
      if (busyRef.current || picked === undefined || refreshing) return;
      const view = viewRef.current;
      if (view?.canAdd !== true || view.limits === null || !uploadOffered) return;
      if (kind === null) {
        setKindProblem(true);
        document.getElementById(`evidence-kind-${EVIDENCE_KINDS[0]}`)?.focus();
        return;
      }
      const first: Attempt = Object.freeze({
        workOrderId: view.workOrderId,
        file: picked.file,
        kind,
        contentType: picked.contentType,
        sizeBytes: picked.sizeBytes,
        evidenceId: null,
        stored: false,
        linkFailures: 0,
      });
      setPicked(undefined);
      // review m2: the server's stated type list and size are checked here, before any request
      if (localRefusal(first, view.limits) !== undefined) {
        setAttempt(withFailure(first, { problem: 'file_refused', fields: [], local: true }));
        focusSoon();
        return;
      }
      setAttempt(first);
      void run(first);
    },
    retry: () => {
      if (attempt !== undefined && !FINAL.has(attempt.failed?.problem ?? 'unknown')) {
        void run(attempt);
      }
    },
    check: (item) => {
      const view = viewRef.current;
      if (busyRef.current || attempt !== undefined || view === undefined) return;
      const open: Attempt = Object.freeze({
        workOrderId: view.workOrderId,
        file: null,
        kind: item.kind,
        contentType: item.contentType,
        sizeBytes: item.sizeBytes,
        evidenceId: item.id,
        stored: false,
        linkFailures: 0,
      });
      setAttempt(open);
      void run(open);
    },
    remove: () => {
      if (busyRef.current) return;
      pickRef.current += 1;
      setPreparing(false);
      linkRef.current = undefined;
      setAttempt(undefined);
      setPicked(undefined);
      setNotice(undefined);
    },
    reload: () => {
      setScreen({ phase: 'loading' });
      setReadTick((n) => n + 1);
    },
  };

  const canRetry = attempt !== undefined && phase === 'idle' && retryOffered(attempt);

  return (
    <EvidenceBody
      screen={screen}
      requestId={requestId}
      uploadOffered={uploadOffered}
      attempt={attempt}
      phase={phase}
      progress={progress}
      picked={picked}
      kind={kind}
      kindProblem={kindProblem}
      notice={notice}
      canRetry={canRetry}
      handlers={handlers}
      focusRef={focusRef}
      refreshing={refreshing}
      preparing={preparing}
      rereadFailed={rereadFailed}
    />
  );
}

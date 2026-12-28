'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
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
import { useHoldJobSteps } from '../lib/job-steps-hold';
import { type ReadGate, createReadGate } from '../lib/read-gate';
import { ROUTES, partsPath, scopePath } from '../lib/routes';
import { whenHere } from '../lib/time';
import { type UploadLink, putObject, xhrTransport } from '../lib/uploader';
import { isExpiredAnswer } from '../lib/use-load';
import type { AbandonStage } from '../lib/telemetry/abandonment';
import { useHoldsUnsent } from '../lib/telemetry/use-holds-unsent';
import { PhotoPreview } from './photo-preview';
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

/** How many photos can wait on this page at once; they are sent one after another. */
export const MAX_CHOSEN = 4;

/** A photo chosen or taken on this page, not yet sent (`CAPTURED_LOCAL`). */
export interface Picked {
  readonly file: Blob;
  readonly contentType: string;
  readonly sizeBytes: number;
  /** Tells two chosen photos apart on the page; never sent. */
  readonly key?: number;
}

export type Notice =
  /**
   * The server answered the attach with this photo attached (review n7: the list shows it only
   * once the read lists it; until then the notice says the list is being read again).
   */
  | {
      readonly kind: 'attached';
      readonly evidenceId: string;
      /** The photos of the same sending that Fixora attached before this one. */
      readonly before?: readonly string[];
    }
  /** A read named another work order for the job: the photo of the earlier one was dropped (m4). */
  | { readonly kind: 'work_order_changed' }
  /** The device's camera gave no photo (closed, or blocked). */
  | { readonly kind: 'no_photo' }
  /** More photos were chosen than can wait here at once; the first ones were kept, `over` were not. */
  | { readonly kind: 'too_many'; readonly over: number }
  /**
   * The device named no type for `count` files, so the contract's request cannot be made; `over`
   * more were left out because no more can wait here.
   */
  | { readonly kind: 'no_type'; readonly count: number; readonly over: number };

export interface EvidenceHandlers {
  readonly choose: (kind: EvidenceKind) => void;
  readonly pick: (files: readonly File[], fromCamera: boolean) => void;
  readonly send: () => void;
  readonly retry: () => void;
  readonly check: (item: EvidenceItem) => void;
  /** Without a number: the photo being sent. With one: that waiting photo. */
  readonly remove: (index?: number) => void;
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

/**
 * The title of a problem, true for the whole sending: after earlier photos were attached, being
 * offline did not mean that nothing was sent.
 */
export function problemTitle(problem: Problem, attachedBefore: number): string {
  return problem === 'offline' && attachedBefore > 0
    ? 'You are offline, so this photo was not sent'
    : PROBLEM_TITLES[problem];
}

/** How many photos of this sending Fixora attached before the one on the page. */
const attachedBeforeOf = (place: Place | undefined): number =>
  place === undefined ? 0 : place.at - 1;

const PHASE_WORDS: Readonly<Record<Exclude<Phase, 'idle'>, string>> = Object.freeze({
  requesting: 'Asking Fixora for an upload. The photo is not attached yet.',
  uploading: 'Sending the photo. It is not attached yet.',
  attaching: 'Asking Fixora to check and attach the photo. It is not attached yet.',
});

/** What the persistent live region says; empty while nothing has changed yet. */
export function announcementOf(
  phase: Phase,
  attempt: Attempt | undefined,
  notice: Notice | undefined,
  place?: Place,
): string {
  const which = place === undefined ? '' : `Photo ${String(place.at)} of ${String(place.of)}. `;
  if (phase !== 'idle') return `${which}${PHASE_WORDS[phase]}`;
  if (attempt?.failed !== undefined) {
    return `${which}${problemTitle(attempt.failed.problem, attachedBeforeOf(place))}`;
  }
  if (notice?.kind === 'attached') {
    const count = 1 + (notice.before?.length ?? 0);
    return count === 1
      ? 'Fixora confirmed the photo is attached.'
      : `Fixora confirmed ${String(count)} photos are attached.`;
  }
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
  place,
  waiting,
}: {
  readonly attempt: Attempt;
  readonly phase: Phase;
  readonly progress: number | null;
  readonly limits: EvidenceLimits | null;
  readonly canRetry: boolean;
  readonly handlers: EvidenceHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
  /** Which photo of this sending it is; absent for a single one. */
  readonly place: Place | undefined;
  /** How many more photos wait on this page. */
  readonly waiting: number;
}) {
  const failed: Failed | undefined = attempt.failed;
  const attachedBefore = attachedBeforeOf(place);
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
        {failed !== undefined
          ? problemTitle(failed.problem, attachedBefore)
          : place === undefined
            ? 'Your photo'
            : `Photo ${String(place.at)} of ${String(place.of)}`}
      </h2>
      <div className="photo-row">
        {attempt.file === null ? null : (
          <PhotoPreview file={attempt.file} type={attempt.contentType} alt="The photo being sent" />
        )}
        <Facts
          kind={attempt.kind}
          contentType={attempt.contentType}
          sizeBytes={attempt.sizeBytes}
        />
      </div>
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
              {attachedBefore === 0 ? 'Nothing was sent' : 'This photo was not sent'}: this device
              checked it against what Fixora takes.
            </p>
          ) : null}
          {attachedBefore === 0 ? null : (
            <p data-testid="evidence-attached-before">
              {attachedBefore === 1
                ? 'Fixora already attached 1 photo of this sending. Do not take it again.'
                : `Fixora already attached ${String(attachedBefore)} photos of this sending. Do not take them again.`}
            </p>
          )}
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
          {waiting === 0 ? null : (
            <p data-testid="evidence-waiting">
              {waiting === 1 ? '1 more photo waits' : `${String(waiting)} more photos wait`} on this
              page and {waiting === 1 ? 'was' : 'were'} not sent.
            </p>
          )}
          <p className="notice">
            Removing it here deletes nothing at Fixora. A photo Fixora attached stays attached.
          </p>
          <div className="actions">
            {canRetry ? (
              <>
                <button type="button" onClick={handlers.retry} data-testid="evidence-retry">
                  Try again
                </button>
              </>
            ) : null}
            <button
              type="button"
              className="quiet"
              onClick={() => {
                handlers.remove();
              }}
              data-testid="evidence-remove"
            >
              Remove this photo from this page
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** Which photo of one sending: "Photo 2 of 3". */
export interface Place {
  readonly at: number;
  readonly of: number;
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
        <>
          <p className="notice">
            If this photo already reached storage, Fixora attaches it now; it cannot be attached
            twice.
          </p>
          <div className="actions">
            <button type="button" className="quiet" onClick={onCheck} data-testid="evidence-check">
              Check with Fixora
            </button>
          </div>
        </>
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
  more,
  handlers,
}: {
  readonly limits: EvidenceLimits;
  readonly kind: EvidenceKind | null;
  readonly kindProblem: boolean;
  readonly picked: Picked | undefined;
  readonly more: readonly Picked[];
  readonly handlers: EvidenceHandlers;
}) {
  const chosen = picked === undefined ? [] : [picked, ...more];
  const accept = limits.allowedContentTypes.join(',');
  const cameraRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  /** The place in the list of the photo just removed: its button is gone, so the focus moves on. */
  const removedRef = useRef<number>(undefined);
  useEffect(() => {
    const at = removedRef.current;
    if (at === undefined) return;
    removedRef.current = undefined;
    const buttons = formRef.current?.querySelectorAll<HTMLElement>('.photo-list button') ?? [];
    const next = buttons[Math.min(at, buttons.length - 1)];
    (next ?? formRef.current?.querySelector<HTMLElement>('h2'))?.focus();
  }, [picked, more]);
  // the camera closed with no photo (or was blocked): the `cancel` event of the file input
  useEffect(() => {
    const input = cameraRef.current;
    if (input === null) return undefined;
    const cancelled = () => {
      handlers.pick([], true);
    };
    input.addEventListener('cancel', cancelled);
    return () => {
      input.removeEventListener('cancel', cancelled);
    };
  }, [handlers]);
  return (
    <form
      ref={formRef}
      className="card"
      data-testid="evidence-form"
      aria-labelledby="evidence-form-heading"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        handlers.send();
      }}
    >
      <h2 id="evidence-form-heading" tabIndex={-1}>
        Add a photo
      </h2>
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
      <div className="capture-tiles">
        <div className="capture-tile" data-icon="camera">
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
              const files = [...(event.target.files ?? [])];
              event.target.value = '';
              handlers.pick(files, true);
            }}
          />
        </div>
        <div className="capture-tile" data-icon="library">
          <label htmlFor="evidence-file">Choose a photo from this device</label>{' '}
          <span id="evidence-file-help" className="notice">
            Up to {MAX_CHOSEN} at a time.
          </span>{' '}
          <input
            id="evidence-file"
            type="file"
            multiple
            accept={accept}
            aria-describedby="evidence-file-help"
            data-testid="evidence-file"
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              event.target.value = '';
              if (files.length > 0) handlers.pick(files, false);
            }}
          />
        </div>
      </div>
      {chosen.length === 0 ? null : (
        <section aria-labelledby="evidence-picked-heading" data-testid="evidence-picked">
          <h3 id="evidence-picked-heading">
            {chosen.length === 1
              ? 'The photo on this page'
              : `The ${String(chosen.length)} photos on this page`}
          </h3>
          <ul className="photo-list">
            {chosen.map((photo, index) => (
              <li
                key={photo.key ?? index}
                className="photo-row"
                data-testid="evidence-picked-photo"
              >
                <PhotoPreview
                  file={photo.file}
                  type={photo.contentType}
                  alt={
                    chosen.length === 1
                      ? 'The photo you chose'
                      : `Chosen photo ${String(index + 1)}`
                  }
                />
                <p className="notice">
                  <span className="evidence-text">{typeWords(photo.contentType)}</span>,{' '}
                  {sizeWords(photo.sizeBytes)}
                </p>
                <button
                  type="button"
                  className="quiet"
                  onClick={() => {
                    removedRef.current = index;
                    handlers.remove(index);
                  }}
                  data-testid="evidence-picked-remove"
                >
                  {chosen.length === 1
                    ? 'Remove this photo from this page'
                    : `Remove photo ${String(index + 1)}`}
                </button>
              </li>
            ))}
          </ul>
          <p className="notice">
            {chosen.length === 1
              ? 'It is on this page only and is not evidence until Fixora attaches it.'
              : 'They are on this page only and are not evidence until Fixora attaches them.'}
          </p>
          <div className="actions">
            <button type="submit" data-testid="evidence-send">
              {chosen.length === 1
                ? 'Send the photo to Fixora'
                : `Send ${String(chosen.length)} photos to Fixora`}
            </button>
          </div>
        </section>
      )}
    </form>
  );
}

const nothingChosen: readonly Picked[] = Object.freeze([]);

/** How many photos of one kind Fixora confirmed, from its own list. */
function KindCounts({ items }: { readonly items: readonly EvidenceItem[] }) {
  const attached = items.filter((i) => i.status === 'attached');
  if (attached.length === 0) return null;
  return (
    <ul className="kind-counts" data-testid="evidence-counts">
      {EVIDENCE_KINDS.map((k) => ({ k, n: attached.filter((i) => i.kind === k).length }))
        .filter(({ k, n }) => n > 0 || k === 'BEFORE' || k === 'AFTER')
        .map(({ k, n }) => (
          <li key={k} data-some={n > 0 ? 'true' : undefined}>
            <span>{KIND_WORDS[k]}</span> <strong>{n}</strong>
          </li>
        ))}
    </ul>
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
  more = nothingChosen,
  place,
  kind,
  kindProblem,
  notice,
  canRetry,
  handlers,
  focusRef,
  refreshing = false,
}: {
  readonly view: EvidenceView;
  /** This app knows the storage origin (D-6). */
  readonly uploadOffered: boolean;
  readonly attempt: Attempt | undefined;
  readonly phase: Phase;
  readonly progress: number | null;
  readonly picked: Picked | undefined;
  /** The other photos that wait on this page, in the order they were chosen. */
  readonly more?: readonly Picked[];
  readonly place?: Place | undefined;
  readonly kind: EvidenceKind | null;
  readonly kindProblem: boolean;
  readonly notice: Notice | undefined;
  readonly canRetry: boolean;
  readonly handlers: EvidenceHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
  readonly refreshing?: boolean;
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
        place={place}
        waiting={picked === undefined ? 0 : 1 + more.length}
      />
    );
  } else if (!view.canAdd) {
    controls = (
      <>
        <p data-testid="evidence-closed">
          Fixora does not offer adding photos to this job right now. The scope screen shows where
          the job stands.
        </p>
        {picked === undefined ? null : (
          <p className="notice" data-testid="evidence-unsent">
            {more.length === 0
              ? 'A photo you chose is still on this page. It was not sent.'
              : `${String(1 + more.length)} photos you chose are still on this page. They were not sent.`}
          </p>
        )}
      </>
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
        more={more}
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
        <KindCounts items={view.items} />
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

const leftOut = (count: number): string =>
  count === 1 ? '1 more was left out.' : `${String(count)} more were left out.`;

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
    const ids = [...(notice.before ?? []), notice.evidenceId];
    const listed = ids.every((id) =>
      view.items.some((i) => i.id === id && i.status === 'attached'),
    );
    if (ids.length > 1) {
      return {
        title: `${String(ids.length)} photos attached. Fixora confirmed them.`,
        body: refreshing
          ? 'The list of photos is being read again.'
          : listed
            ? 'They are listed under Photos on this job as Fixora holds them.'
            : 'The list below does not show all of them yet. Read the photos again to check.',
      };
    }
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
      body: 'Any photo that was on this page was for the earlier one and was removed from this page; nothing was attached to the new one. Take or choose it again.',
    };
  }
  if (notice.kind === 'no_photo') {
    return {
      title: 'No photo was taken',
      body: 'If the camera is blocked for this app, allow it in the device settings, or choose a photo from this device instead. Nothing else on this page changed.',
    };
  }
  if (notice.kind === 'too_many') {
    return {
      title: `Up to ${String(MAX_CHOSEN)} photos at a time`,
      body: `The first ${String(MAX_CHOSEN)} are on this page. ${leftOut(notice.over)} Send these, then choose the others.`,
    };
  }
  const also =
    notice.over === 0
      ? ''
      : ` ${leftOut(notice.over)} Up to ${String(MAX_CHOSEN)} can wait on this page at a time.`;
  return notice.count === 1
    ? {
        title: 'This file cannot be sent',
        body: `This device did not say what type of file it is, so it cannot be sent. Choose a photo saved by the camera.${also}`,
      }
    : {
        title: `${String(notice.count)} files cannot be sent`,
        body: `This device did not say what type of files they are, so they cannot be sent. Choose photos saved by the camera.${also}`,
      };
}

/** The links to the neighbouring screens; drawn only when no send or re-read is in flight. */
function Neighbours({ requestId }: { readonly requestId: string }) {
  const scope = scopePath(requestId);
  const parts = partsPath(requestId);
  return (
    <nav aria-label="This job" className="job-links" data-testid="evidence-links">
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
  /** The other photos that wait on this page, in the order they were chosen. */
  readonly more?: readonly Picked[];
  readonly place?: Place | undefined;
  readonly kind: EvidenceKind | null;
  readonly kindProblem: boolean;
  readonly notice: Notice | undefined;
  readonly canRetry: boolean;
  readonly handlers: EvidenceHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
  readonly refreshing?: boolean;
  /** A background re-read failed: the last view is kept with a small notice (rule 6). */
  readonly rereadFailed?: boolean;
}

/** The presentational body (static-markup testable). */
export function EvidenceBody(props: EvidenceBodyProps) {
  const { screen, requestId, phase, handlers, refreshing = false, rereadFailed = false } = props;
  const busy = phase !== 'idle' || refreshing;
  useHoldJobSteps(busy);
  const reread = busy ? null : (
    <div className="actions">
      <button
        type="button"
        className="quiet"
        onClick={handlers.reload}
        data-testid="evidence-refresh"
      >
        Read the photos again
      </button>
    </div>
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
    <div className="job-work" data-photo-state={phase === 'idle' ? undefined : 'sending'}>
      <div
        aria-live="polite"
        aria-atomic="true"
        data-testid="evidence-live"
        style={VISUALLY_HIDDEN}
      >
        {announcementOf(phase, props.attempt, props.notice, props.place)}
      </div>
      {content}
      {busy ? null : <Neighbours requestId={requestId} />}
    </div>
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

/** A chosen photo as the first step of its sending. */
function attemptOf(photo: Picked, view: EvidenceView, kind: EvidenceKind): Attempt {
  return Object.freeze({
    workOrderId: view.workOrderId,
    file: photo.file,
    kind,
    contentType: photo.contentType,
    sizeBytes: photo.sizeBytes,
    evidenceId: null,
    stored: false,
    linkFailures: 0,
  });
}

/** The photos of one job: find its work order, read the evidence, add photos, sent one after another. */
export function EvidenceScreen({ requestId }: { readonly requestId: string }) {
  const { api, session, reporter, settings } = useServices();
  // G-CMD-RETRY-PERSON-1: the screen's ONE binding, taken at mount (plan section 0)
  const bound = useMountBinding();
  const valid = isRequestId(requestId);
  const [screen, setScreen] = useState<Screen>({ phase: 'loading' });
  const [attempt, setAttempt] = useState<Attempt | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState<number | null>(null);
  const [chosen, setChosen] = useState<readonly Picked[]>(nothingChosen);
  const [place, setPlace] = useState<Place | undefined>(undefined);
  const picked = chosen[0];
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
  /** The waiting photos as the sending loop reads them; the state above draws the same list. */
  const chosenRef = useRef<readonly Picked[]>(nothingChosen);
  const keyRef = useRef(0);
  /** What the waiting photos of one sending show; unset when no sending is under way. */
  const batchRef = useRef<{ readonly kind: EvidenceKind; readonly done: readonly string[] }>(
    undefined,
  );
  const backgroundRef = useRef(false);
  /** The upload link of the running attempt: a credential, in memory only, never state or a URL. */
  const linkRef = useRef<UploadLink | undefined>(undefined);
  /** `start` below, for the sending loop that is written above it. */
  const startRef = useRef<(first: Attempt) => void>(() => undefined);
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

  const keep = useCallback((next: readonly Picked[]) => {
    chosenRef.current = next;
    setChosen(next);
  }, []);
  /** Drops every photo of this page: the job or the person is another one now. */
  const dropAll = useCallback(() => {
    batchRef.current = undefined;
    setPlace(undefined);
    keep(nothingChosen);
  }, [keep]);

  /** After any answer: read again, offering no action until the new read has applied. */
  const reread = useCallback(() => {
    if (!mounted.current) return;
    backgroundRef.current = true;
    setRefreshing(true);
    setReadTick((n) => n + 1);
  }, []);

  /** Runs the steps of one attempt from where it stands, until it is attached or a step fails. */
  const run = useCallback(
    async (start: Attempt): Promise<void> => {
      const view = viewRef.current;
      if (view === undefined || busyRef.current) return;
      // review m4: a photo is sent only to the work order it was started on
      if (start.workOrderId !== view.workOrderId) {
        linkRef.current = undefined;
        setAttempt(undefined);
        dropAll();
        setNotice({ kind: 'work_order_changed' });
        focusSoon();
        return;
      }
      // OD-W5-12 option A: nothing is sent while the device says it is offline
      if (!isOnline()) {
        setAttempt(withFailure(start, { problem: 'offline', fields: [] }));
        focusSoon();
        // photos of the same sending attached just before are Fixora's now: read the list again
        if ((batchRef.current?.done.length ?? 0) > 0) reread();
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
      /** The next photo of the same sending, started once this one is attached. */
      let following: Attempt | undefined;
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
            const batch = batchRef.current;
            const next = batch === undefined ? undefined : chosenRef.current[0];
            if (batch !== undefined && next !== undefined) {
              batchRef.current = { kind: batch.kind, done: [...batch.done, evidenceId] };
              keep(chosenRef.current.slice(1));
              setPlace((was) => (was === undefined ? was : { at: was.at + 1, of: was.of }));
              following = attemptOf(next, view, batch.kind);
              return;
            }
            batchRef.current = undefined;
            setPlace(undefined);
            if (chosenRef.current.length === 0) setKind(null);
            setNotice({ kind: 'attached', evidenceId, before: batch?.done ?? [] });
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
          if (following === undefined) reread();
          else startRef.current(following);
        }
      }
    },
    [api, bound, reporter, focusSoon, reread, dropAll, keep],
  );

  /** Starts one photo: the server's stated types and size are checked here, before any request. */
  const start = useCallback(
    (first: Attempt) => {
      const limits = viewRef.current?.limits ?? null;
      if (limits === null) return;
      if (localRefusal(first, limits) !== undefined) {
        setAttempt(withFailure(first, { problem: 'file_refused', fields: [], local: true }));
        focusSoon();
        // photos sent just before it are listed by the next read
        if ((batchRef.current?.done.length ?? 0) > 0) reread();
        return;
      }
      setAttempt(first);
      void run(first);
    },
    [run, focusSoon, reread],
  );
  useEffect(() => {
    startRef.current = start;
  }, [start]);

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
        dropAll();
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
        dropAll();
        setNotice({ kind: 'work_order_changed' });
      }
      viewRef.current = read.data.view;
      reporter.report({ kind: 'funnel', name: 'evidence_viewed', route });
      apply({ phase: 'ready', view: read.data.view });
    })();
  }, [api, session, reporter, requestId, readTick, valid, gate, dropAll]);

  useEffect(() => {
    if (focusTick > 0) focusRef.current?.focus();
  }, [focusTick]);

  const handlers: EvidenceHandlers = {
    choose: (next) => {
      setKind(next);
      setKindProblem(false);
    },
    pick: (files, fromCamera) => {
      if (busyRef.current) return;
      if (files.length === 0) {
        // the camera gave no photo: say so and keep everything else
        if (fromCamera) {
          setNotice({ kind: 'no_photo' });
          focusSoon();
        }
        return;
      }
      const usable = files.filter((file) => file.type !== '' && file.size >= 1);
      const room = MAX_CHOSEN - chosenRef.current.length;
      const added = usable.slice(0, Math.max(0, room)).map((file) => {
        keyRef.current += 1;
        const key = keyRef.current;
        return Object.freeze({ file, contentType: file.type, sizeBytes: file.size, key });
      });
      keep([...chosenRef.current, ...added]);
      const untyped = files.length - usable.length;
      const over = usable.length - added.length;
      if (untyped > 0) {
        setNotice({ kind: 'no_type', count: untyped, over });
        focusSoon();
      } else if (over > 0) {
        setNotice({ kind: 'too_many', over });
        focusSoon();
      } else {
        setNotice(undefined);
      }
      if (added.length > 0) {
        reporter.report({ kind: 'funnel', name: 'evidence_captured', route });
      }
    },
    send: () => {
      const first = chosenRef.current[0];
      if (busyRef.current || first === undefined || refreshing) return;
      const view = viewRef.current;
      if (view?.canAdd !== true || view.limits === null || !uploadOffered) return;
      if (kind === null) {
        setKindProblem(true);
        document.getElementById(`evidence-kind-${EVIDENCE_KINDS[0]}`)?.focus();
        return;
      }
      const count = chosenRef.current.length;
      batchRef.current = { kind, done: [] };
      setPlace(count > 1 ? { at: 1, of: count } : undefined);
      keep(chosenRef.current.slice(1));
      start(attemptOf(first, view, kind));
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
      batchRef.current = undefined;
      setPlace(undefined);
      setAttempt(open);
      void run(open);
    },
    remove: (index) => {
      if (busyRef.current) return;
      if (index !== undefined) {
        keep(chosenRef.current.filter((_, at) => at !== index));
        setNotice(undefined);
        return;
      }
      // the photo that could not be attached goes; the ones waiting behind it stay on the page
      // photos attached before it may be missing from a list whose last read failed
      const sentBefore = (batchRef.current?.done.length ?? 0) > 0;
      linkRef.current = undefined;
      batchRef.current = undefined;
      setPlace(undefined);
      setAttempt(undefined);
      setNotice(undefined);
      if (sentBefore) reread();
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
      more={chosen.slice(1)}
      place={place}
      kind={kind}
      kindProblem={kindProblem}
      notice={notice}
      canRetry={canRetry}
      handlers={handlers}
      focusRef={focusRef}
      refreshing={refreshing}
      rereadFailed={rereadFailed}
    />
  );
}

import type { CaptureRequirementsResponse } from '@fixora/api-client';
import Link from 'next/link';
import type { RefObject } from 'react';

import type { FailureReason } from '../../lib/capture/flow';
import type { Refusal } from '../../lib/capture/limits';
import type { MediaState } from '../../lib/capture/media-state';
import { ROUTES } from '../../lib/routes';
import { Thumbnail } from './file-preview';

/**
 * Presentational views of capture and upload (FIX-HO-005). They hold no state beyond what the glue
 * passes and call nothing. Every consent purpose, the people-in-frame statement, the guidance
 * prompts and the declined-capture sentence is the server's (`GetCaptureRequirements`); the words
 * here are labels of controls and plain statements of what the screen is doing. A text that is
 * not final yet says so itself (FD-14, OD-W2-07); nothing is added beside it. Nothing on these
 * screens says or implies that the safety answers were assessed.
 */
type Requirements = CaptureRequirementsResponse;

export function UnavailableView() {
  return (
    <section className="card narrow" data-testid="capture-unavailable" role="status">
      <span className="icon-chip" data-icon="file" aria-hidden="true" />
      <h1>Adding photos or video is not available yet</h1>
      <p>This step cannot take files yet, and nothing has been sent. Please try again later.</p>
      <p>
        <Link href={ROUTES.support}>Contact support</Link>
      </p>
      <p>
        <Link href={ROUTES.home}>Back to home</Link>
      </p>
    </section>
  );
}

export function ConsentView({
  requirements,
  busy,
  onGrant,
  onDecline,
}: {
  readonly requirements: Requirements;
  readonly busy: boolean;
  readonly onGrant: (narration: boolean) => void;
  readonly onDecline: () => void;
}) {
  const text = (type: 'media_capture' | 'audio_narration'): string =>
    requirements.consents.find((consent) => consent.consent_type === type)?.purpose_text ?? '';
  return (
    <form
      className="card form-page"
      aria-labelledby="consent-heading"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        if (form.get('media') === 'on') onGrant(form.get('narration') === 'on');
      }}
    >
      <h1 id="consent-heading">Before you add photos or video</h1>
      <fieldset>
        <legend>Your choices</legend>
        <p>
          <label>
            <input type="checkbox" name="media" required /> Allow Fixora to take in photos and video
            of this problem
          </label>
          <span className="help" data-testid="consent-media-purpose">
            {text('media_capture')}
          </span>
        </p>
        <p>
          <label>
            <input type="checkbox" name="narration" /> Also allow me to record spoken narration
            (optional)
          </label>
          <span className="help" data-testid="consent-audio-purpose">
            {text('audio_narration')}
          </span>
        </p>
      </fieldset>
      <div className="actions">
        <button type="submit" disabled={busy}>
          {busy ? 'Saving' : 'Continue'}
        </button>
        <button type="button" className="secondary" onClick={onDecline} disabled={busy}>
          No thanks
        </button>
      </div>
    </form>
  );
}

export function DeclinedView({
  notice,
  onChange,
}: {
  readonly notice: string;
  readonly onChange: () => void;
}) {
  return (
    <section className="card narrow" data-testid="capture-declined" role="status">
      <span className="icon-chip" data-icon="file" aria-hidden="true" />
      <h1>No photos or video</h1>
      <p data-testid="declined-notice">{notice}</p>
      <p>
        <button type="button" className="secondary" onClick={onChange}>
          I changed my mind
        </button>
      </p>
      <p>
        <Link href={ROUTES.home}>Back to home</Link>
      </p>
    </section>
  );
}

export function PeopleView({
  text,
  busy,
  onConfirm,
}: {
  readonly text: string;
  readonly busy: boolean;
  readonly onConfirm: () => void;
}) {
  return (
    <form
      className="card form-page"
      aria-labelledby="people-heading"
      onSubmit={(event) => {
        event.preventDefault();
        onConfirm();
      }}
    >
      <h1 id="people-heading">People in the picture</h1>
      <p data-testid="people-text" id="people-text">
        {text}
      </p>
      <p>
        <label>
          <input type="checkbox" name="people" required aria-describedby="people-text" /> I confirm
        </label>
      </p>
      <button type="submit" disabled={busy}>
        {busy ? 'Saving' : 'Continue'}
      </button>
    </form>
  );
}

export type CaptureDevice = 'idle' | 'requesting' | 'live' | 'recording' | 'denied' | 'unavailable';

export interface ItemView {
  readonly id: string;
  /** The file in this page's memory, for its preview. */
  readonly blob?: Blob;
  readonly label: string;
  readonly sizeText: string;
  readonly state: MediaState;
  readonly progress: number | undefined;
  readonly reason: FailureReason | undefined;
  readonly retryable: boolean;
}

const STATE_TEXT: Readonly<Record<MediaState, string>> = {
  SELECTED_OR_CAPTURED: 'Ready to send',
  VALIDATING: 'Checking',
  UPLOAD_AUTHORIZED: 'Starting',
  UPLOADING: 'Sending',
  UPLOADED: 'Received',
  FAILED: 'Not sent',
  REMOVED: 'Removed',
};

const REASON_TEXT: Readonly<Record<FailureReason, string>> = {
  consent_required: 'Your consent is needed before this can be sent.',
  safety_denied: 'This case cannot take files.',
  limit: 'There is no room for this file.',
  not_editable: 'Files can no longer be added here.',
  offline: 'You are offline. Press Resume when you are back online; nothing was lost.',
  unavailable: 'Fixora could not take this just now. Try again in a moment.',
  session: 'Your session ended. Sign in again, then try again.',
  storage: 'The file could not be sent after several tries.',
  mismatch: 'The file that arrived was not the file that was sent. It was not kept.',
  attempts_exhausted: 'This file could not be sent after several tries.',
  cancelled: 'This file was stopped because you withdrew your consent.',
  unconfirmed:
    'We could not confirm whether Fixora received this file. Try again; it is not added twice.',
  unexpected: 'Something went wrong with this file.',
};

const REFUSAL_TEXT: Readonly<Record<Refusal, string>> = {
  empty: 'That file is empty.',
  type: 'That kind of file is not accepted.',
  size: 'That file is too large to add here.',
  count: 'No more files can be added here.',
  failed: 'Something went wrong with this file, so it was not added. Choose it again.',
  details:
    'We could not take the place, time and phone details out of this photo, so it was not added. Choose another photo, or save this one as a JPEG and add it again.',
};

export function refusalText(refusal: Refusal): string {
  return REFUSAL_TEXT[refusal];
}

/** The notes that stay when the person adds something again: what was said of the files before is over. */
export function withoutRefusals(notes: readonly string[]): readonly string[] {
  const refusals = new Set(Object.values(REFUSAL_TEXT));
  return notes.filter((note) => !refusals.has(note));
}

function ItemRow({
  item,
  onOpen,
  onRetry,
  onRemove,
}: {
  readonly item: ItemView;
  readonly onOpen: (id: string) => void;
  readonly onRetry: (id: string) => void;
  readonly onRemove: (id: string) => void;
}) {
  const failed = item.state === 'FAILED';
  const unconfirmed = failed && item.reason === 'unconfirmed';
  return (
    <li data-testid="asset" data-state={item.state}>
      {item.blob === undefined ? null : (
        <Thumbnail
          blob={item.blob}
          label={item.label}
          onOpen={() => {
            onOpen(item.id);
          }}
        />
      )}
      <span className="row-text">
        <span className="row-title">{item.label}</span>
        <span className="row-note">{item.sizeText}</span>
      </span>
      <span
        className="chip"
        data-testid="asset-state"
        data-tone={item.state === 'UPLOADED' ? 'good' : failed && !unconfirmed ? 'stop' : 'wait'}
      >
        {unconfirmed ? 'Not confirmed' : STATE_TEXT[item.state]}
      </span>
      {item.state === 'UPLOADING' && item.progress !== undefined ? (
        <>
          {' '}
          <progress
            max={100}
            value={item.progress}
            aria-label={`${item.label} progress`}
            data-testid="asset-progress"
          />
        </>
      ) : null}
      {item.state === 'SELECTED_OR_CAPTURED' ? (
        <button
          type="button"
          className="secondary"
          aria-label={`Edit ${item.label}`}
          onClick={() => {
            onOpen(item.id);
          }}
        >
          Edit
        </button>
      ) : null}
      {item.state === 'SELECTED_OR_CAPTURED' ||
      item.state === 'UPLOADING' ||
      item.state === 'UPLOAD_AUTHORIZED' ||
      item.state === 'VALIDATING' ? (
        <>
          {' '}
          <button
            type="button"
            className="secondary"
            aria-label={`Remove ${item.label}`}
            onClick={() => {
              onRemove(item.id);
            }}
          >
            Remove
          </button>
        </>
      ) : null}
      {failed && item.reason !== undefined ? (
        <p role="alert" data-testid="asset-reason">
          {REASON_TEXT[item.reason]}{' '}
          {item.retryable ? (
            <button
              type="button"
              onClick={() => {
                onRetry(item.id);
              }}
            >
              {item.reason === 'offline' ? 'Resume' : 'Try again'}
            </button>
          ) : null}{' '}
          <button
            type="button"
            className="secondary"
            onClick={() => {
              onRemove(item.id);
            }}
          >
            Remove
          </button>{' '}
          {!item.retryable ? <Link href={ROUTES.support}>Ask for help</Link> : null}
        </p>
      ) : null}
    </li>
  );
}

export function CaptureView({
  requirements,
  items,
  unfinished,
  notes,
  preparing = false,
  device,
  videoRef,
  videoOffered,
  narrationOffered,
  narrating,
  online,
  canSend,
  noEvidenceText,
  noEvidenceConfirmed,
  onNoEvidenceChange,
  sending,
  recordingNow = false,
  keptNote,
  accept,
  onStartCamera,
  onRecord,
  onStopRecording,
  onCloseCamera,
  onNarrate,
  onStopNarration,
  onFiles,
  onOpen,
  onUploadNow,
  onRetry,
  onRemove,
  onRemoveUnfinished,
  onSend,
  onWithdraw,
}: {
  readonly requirements: Requirements;
  readonly items: readonly ItemView[];
  readonly unfinished: readonly { readonly id: string }[];
  readonly notes: readonly string[];
  /** A chosen file is being made ready. */
  readonly preparing?: boolean;
  readonly device: CaptureDevice;
  readonly videoRef: RefObject<HTMLVideoElement | null>;
  readonly videoOffered: boolean;
  readonly narrationOffered: boolean;
  readonly narrating: boolean;
  readonly online: boolean;
  readonly canSend: boolean;
  /** Set when the case has no verified asset: the server's sentence to confirm before sending. */
  readonly noEvidenceText?: string | undefined;
  readonly noEvidenceConfirmed?: boolean;
  readonly onNoEvidenceChange?: (confirmed: boolean) => void;
  readonly sending: boolean;
  /** A recording or narration is running: the case waits for it. */
  readonly recordingNow?: boolean;
  /** Set when a send stopped because a removed file had already arrived. */
  readonly keptNote?: string | undefined;
  readonly accept: string;
  readonly onStartCamera: () => void;
  readonly onRecord: () => void;
  readonly onStopRecording: () => void;
  readonly onCloseCamera: () => void;
  readonly onNarrate: () => void;
  readonly onStopNarration: () => void;
  readonly onFiles: (files: FileList) => void;
  readonly onOpen: (id: string) => void;
  /** Sends the files ahead of the case, for a long clip or a slow connection. */
  readonly onUploadNow: () => void;
  readonly onRetry: (id: string) => void;
  readonly onRemove: (id: string) => void;
  readonly onRemoveUnfinished: (id: string) => void;
  readonly onSend: () => void;
  readonly onWithdraw: () => void;
}) {
  const live = device === 'live' || device === 'recording';
  return (
    <section aria-labelledby="capture-heading">
      <h1 id="capture-heading">Add photos or video</h1>
      {!online ? (
        <p role="status" data-testid="offline-note">
          You are offline. Files you chose stay on this page; sending and the final send wait until
          you are back online.
        </p>
      ) : null}

      <div className="capture">
        <section className="card guide">
          <h2>How to film</h2>
          <ol data-testid="guidance">
            {requirements.guidance.map((prompt) => (
              <li key={prompt.key}>{prompt.text}</li>
            ))}
          </ol>
        </section>
        <section className="card">
          <h2>Camera</h2>
          {device === 'denied' ? (
            <p role="status" data-testid="camera-denied">
              The camera was not allowed on this device, so it stays off. You can choose photos or
              video from your device below instead; nothing you did so far is lost.
            </p>
          ) : null}
          {device === 'unavailable' ? (
            <p role="status" data-testid="camera-unavailable">
              No camera could be used here. You can choose photos or video from your device below.
            </p>
          ) : null}
          {videoOffered && !live ? (
            <button
              type="button"
              onClick={onStartCamera}
              disabled={sending || device === 'requesting'}
            >
              {device === 'requesting' ? 'Opening the camera' : 'Open the camera'}
            </button>
          ) : null}
          {live ? (
            <div className="viewfinder" data-testid="viewfinder">
              <video ref={videoRef} autoPlay muted playsInline aria-label="Camera view" />
              <p className="actions">
                {device === 'recording' ? (
                  <button type="button" onClick={onStopRecording}>
                    Stop recording
                  </button>
                ) : (
                  <button type="button" onClick={onRecord} disabled={sending}>
                    Start recording
                  </button>
                )}{' '}
                <button
                  type="button"
                  className="secondary"
                  onClick={onCloseCamera}
                  disabled={device === 'recording'}
                >
                  Close the camera
                </button>
              </p>
            </div>
          ) : null}

          {narrationOffered ? (
            <p>
              {narrating ? (
                <button className="secondary" type="button" onClick={onStopNarration}>
                  Stop narration
                </button>
              ) : (
                <button type="button" className="secondary" onClick={onNarrate} disabled={sending}>
                  Record spoken narration
                </button>
              )}
            </p>
          ) : null}
        </section>
        <section className="card">
          <h2>From your device</h2>
          <p>
            <label htmlFor="capture-files">Choose photos or video</label>{' '}
            <input
              id="capture-files"
              type="file"
              accept={accept}
              multiple
              disabled={sending}
              onChange={(event) => {
                const files = event.currentTarget.files;
                if (files !== null && files.length > 0) onFiles(files);
                event.currentTarget.value = '';
              }}
            />
          </p>
          <p className="help">
            A photo is sent without the place, time and phone details your phone saved in it.
          </p>
          {accept.includes('video/') ? (
            <p className="help" data-testid="video-details">
              A video you choose here is sent as your phone saved it, and it may hold the place and
              time.
            </p>
          ) : null}
          <p role="status" data-testid="preparing">
            {preparing ? 'Getting your files ready. This can take a few seconds.' : ''}
          </p>
          {notes.length > 0 ? (
            <ul data-testid="refusals" role="status">
              {notes.map((note, index) => (
                <li key={`${note}-${String(index)}`}>{note}</li>
              ))}
            </ul>
          ) : null}
        </section>
        <section className="card">
          <h2 id="your-files" tabIndex={-1}>
            Your files
          </h2>
          {items.length === 0 && unfinished.length === 0 ? (
            <p className="help">Nothing added yet.</p>
          ) : null}
          <ul aria-label="Your files" className="file-rows" data-testid="assets">
            {items.map((item) => (
              <ItemRow
                key={item.id}
                item={item}
                onOpen={onOpen}
                onRetry={onRetry}
                onRemove={onRemove}
              />
            ))}
            {unfinished.map((entry) => (
              <li key={entry.id} data-testid="unfinished">
                A file from before this page reloaded did not finish.{' '}
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    onRemoveUnfinished(entry.id);
                  }}
                >
                  Remove it
                </button>
              </li>
            ))}
          </ul>
          {items.some((item) => item.state === 'SELECTED_OR_CAPTURED') ? (
            <>
              <p className="help" data-testid="ready-note">
                Files marked &quot;Ready to send&quot; are only on this page, and are lost if you
                leave, close or reload it. Open one to look at it, edit it or remove it. They go to
                Fixora when you send your case, or now if you prefer.
              </p>
              <button type="button" className="secondary" onClick={onUploadNow} disabled={sending}>
                Upload now
              </button>
            </>
          ) : null}
        </section>
        <section className="card send">
          <h2>Send</h2>
          <p>
            Sending is the last step. After it, files can no longer be added or changed.
            {unfinished.length > 0 ? ' Remove the unfinished file first.' : ''}
          </p>
          {noEvidenceText === undefined ? null : (
            <p>
              <span id="no-evidence-text" data-testid="no-evidence-text">
                {noEvidenceText}
              </span>
              <br />
              <label>
                <input
                  type="checkbox"
                  checked={noEvidenceConfirmed === true}
                  aria-describedby="no-evidence-text"
                  onChange={(event) => {
                    onNoEvidenceChange?.(event.target.checked);
                  }}
                />{' '}
                I confirm
              </label>
            </p>
          )}
          {recordingNow ? (
            <p className="help" data-testid="recording-note">
              Stop the recording first, so it goes with your case.
            </p>
          ) : null}
          {keptNote === undefined ? null : (
            <p role="alert" data-testid="kept-note">
              {keptNote}
            </p>
          )}
          <button type="button" onClick={onSend} disabled={!canSend}>
            {sending ? 'Sending' : 'Send my case'}
          </button>
          <p>
            <button type="button" className="secondary" onClick={onWithdraw}>
              Withdraw my consent for photos and video
            </button>
          </p>
        </section>
      </div>
    </section>
  );
}

export function SentResult({
  kind,
  outcome,
  notice,
  statusHref,
}: {
  readonly kind: 'proceed' | 'held' | 'stop' | 'neutral';
  readonly outcome: string | undefined;
  readonly notice: string | undefined;
  readonly statusHref: string;
}) {
  return (
    <section
      className="card narrow"
      data-testid="capture-sent"
      data-outcome={outcome}
      role={kind === 'stop' ? 'alert' : 'status'}
    >
      <span
        className="icon-chip"
        data-icon={kind === 'stop' ? 'alert' : 'check'}
        aria-hidden="true"
      />
      <h1>Your case was sent</h1>
      {notice === undefined ? (
        <p>This step could not show a result. Please contact support.</p>
      ) : (
        <p data-testid="outcome-notice">{notice}</p>
      )}
      <p>
        <Link href={statusHref} className="button">
          See progress
        </Link>
      </p>
      <p>
        <Link href={ROUTES.home}>Back to home</Link>
      </p>
    </section>
  );
}

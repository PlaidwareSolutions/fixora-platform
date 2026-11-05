/**
 * The client media state of one asset (Client & Experience Standard section 16), kept apart from
 * the capture state of the camera (section 15: upload state is shown separately from capture
 * state). Pure. `UPLOADED` is final only after `ConfirmMediaUpload` succeeded: nothing else may
 * move an asset there (FIX-HO-005 D7). `PROCESSING` and `READY` belong to the server and to
 * FIX-HO-006, so the client shows "received" and nothing further.
 */
export type MediaState =
  | 'SELECTED_OR_CAPTURED'
  | 'VALIDATING'
  | 'UPLOAD_AUTHORIZED'
  | 'UPLOADING'
  | 'UPLOADED'
  | 'FAILED'
  | 'REMOVED';

export type MediaEvent =
  'validate' | 'authorized' | 'start' | 'reauthorize' | 'confirmed' | 'failed' | 'retry' | 'remove';

const TABLE: Readonly<Record<MediaState, Readonly<Partial<Record<MediaEvent, MediaState>>>>> =
  Object.freeze({
    SELECTED_OR_CAPTURED: Object.freeze({ validate: 'VALIDATING', remove: 'REMOVED' }),
    VALIDATING: Object.freeze({ authorized: 'UPLOAD_AUTHORIZED', failed: 'FAILED' }),
    UPLOAD_AUTHORIZED: Object.freeze({
      start: 'UPLOADING',
      reauthorize: 'VALIDATING',
      failed: 'FAILED',
    }),
    UPLOADING: Object.freeze({ confirmed: 'UPLOADED', failed: 'FAILED' }),
    // a failed asset may be tried again or removed; a stored one is evidence and is never removed here
    FAILED: Object.freeze({ retry: 'VALIDATING', remove: 'REMOVED' }),
    UPLOADED: Object.freeze({}),
    REMOVED: Object.freeze({}),
  });

/** The next state, or `undefined` when the event is not allowed in this state. */
export function nextState(state: MediaState, event: MediaEvent): MediaState | undefined {
  return TABLE[state][event];
}

export function isFinal(state: MediaState): boolean {
  return state === 'UPLOADED' || state === 'REMOVED';
}

/** In flight: the screen must not send the case while any asset is in one of these. */
export function isBusy(state: MediaState): boolean {
  return (
    state === 'VALIDATING' ||
    state === 'UPLOAD_AUTHORIZED' ||
    state === 'UPLOADING' ||
    state === 'SELECTED_OR_CAPTURED'
  );
}

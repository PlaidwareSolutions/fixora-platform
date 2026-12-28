import type {
  ApiClient,
  CaptureRequirementsResponse,
  CommandOutcome,
  ConsentStateResponse,
  DiagnosticCaseResponse,
  MediaAssetResponse,
  SubmittedDiagnosticCaseResponse,
} from '@fixora/api-client';
import type { BoundSession, SessionController } from '@fixora/auth-client';

import { type SubmitSession, isExpiredAnswer, submitCommand } from '../commands';
import { createIntentBook } from '../onboarding-property/intent-book';
import { type ClientReporter, FIRST_TASK_EVENTS } from '../reporting';
import { wordingVersion } from '../wording-version';
import { purposeOf } from './limits';
import { type MediaEvent, type MediaState, nextState } from './media-state';
import { type PutOutcome, type Transport, type UploadLink, putObject } from './uploader';

/**
 * The orchestration of capture and upload (FIX-HO-005 D2, D4 to D7, D11), free of React so it is
 * tested without a DOM. Every server call is `api.call(operationId, ...)` of `@fixora/api-client`;
 * the only other connection is the direct upload of `uploader.ts`.
 *
 * Idempotency: one key per request, per confirm, per abandon and per submit, **reused when the same
 * call is retried** and replaced when the payload changes or a new link is needed (a replay of an
 * upload request would hand back the link it already issued, which may have expired).
 *
 * What never leaves this module: a signed link (held in `link`, dropped with the attempt), an object
 * key (the client never receives one), a file name, an answer. Reports carry a name, the route and
 * a closed reason.
 */
export const MAX_PUT_ATTEMPTS = 4;
/** A link that failed twice is not tried a third time: an opaque failure may be an expired link. */
export const MAX_FAILURES_PER_LINK = 2;
/**
 * A file may see this many links end before they are used (by the local clock, or refused as
 * expired); the last one fails the file instead of asking for another. A device clock ahead of the
 * server would otherwise ask for links for ever (FIX-HO-005 M-3).
 */
export const MAX_EXPIRIES = 2;
/** Re-reads after a version conflict on a request or a confirmation (M-1). */
export const MAX_CONFLICTS = 3;

export type FailureReason =
  | 'consent_required'
  | 'safety_denied'
  | 'limit'
  | 'not_editable'
  | 'offline'
  | 'unavailable'
  | 'session'
  | 'storage'
  | 'mismatch'
  | 'attempts_exhausted'
  | 'cancelled'
  | 'unexpected';

export type UploadResult =
  | { readonly ok: true; readonly asset: MediaAssetResponse }
  | {
      readonly ok: false;
      readonly reason: FailureReason;
      /** True when pressing "Try again" can help; false when the file must be removed or help asked. */
      readonly retryable: boolean;
    };

export interface UploadHandle {
  /** Starts the upload, or resumes it where it stopped (a stored object is confirmed, not sent again). */
  run(): Promise<UploadResult>;
  readonly state: MediaState;
  /** The server asset this upload holds right now, if any; for the screen's own bookkeeping only. */
  readonly assetId: string | undefined;
  /** Stops the upload where it is (a withdrawn consent); a send in progress is aborted. */
  cancel(): void;
  /** Best effort: frees the unfinished asset of a file the person removes. */
  discard(): Promise<void>;
}

export interface UploadHooks {
  onState?(state: MediaState): void;
  onProgress?(sent: number, total: number): void;
}

export interface CaptureDeps {
  readonly api: Pick<ApiClient, 'call'>;
  /** `bind` is required: one upload run binds once for all its commands (G-CMD-RETRY-PERSON-1). */
  readonly session: Pick<SessionController, 'withRenewal' | 'bind'>;
  readonly reporter: ClientReporter;
  readonly transport: Transport;
  readonly now?: () => number;
  /** Whether the device believes it is online (`navigator.onLine`). */
  readonly online?: () => boolean;
  /** Test seam: the wait between two attempts. */
  readonly sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Only the server's version conflict is a re-read; other 409s (a closed case, a verified asset) are not. */
const isVersionConflict = (outcome: Extract<CommandOutcome<unknown>, { ok: false }>): boolean =>
  outcome.failure.kind === 'api' && outcome.failure.code === 'VERSION_CONFLICT';

function codeOf(outcome: Extract<CommandOutcome<unknown>, { ok: false }>): string | undefined {
  return outcome.failure.kind === 'api' ? outcome.failure.code : undefined;
}

/** A refused call, as the closed reason the screen words; the server's own code decides, never its message. */
export function reasonOf(outcome: Extract<CommandOutcome<unknown>, { ok: false }>): {
  readonly reason: FailureReason;
  readonly retryable: boolean;
} {
  switch (codeOf(outcome)) {
    case 'DIAGNOSIS_MEDIA_CONSENT_REQUIRED':
      return { reason: 'consent_required', retryable: false };
    case 'DIAGNOSIS_SAFETY_CHECK_DENIED':
      return { reason: 'safety_denied', retryable: false };
    case 'DIAGNOSIS_MEDIA_LIMIT_EXCEEDED':
    case 'DIAGNOSIS_MEDIA_LIMITS_NOT_SET':
      return { reason: 'limit', retryable: false };
    case 'DIAGNOSIS_CASE_NOT_EDITABLE':
      return { reason: 'not_editable', retryable: false };
    case 'DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE':
    case 'DIAGNOSIS_STORAGE_UNAVAILABLE':
    case 'DIAGNOSIS_CONSENT_UNAVAILABLE':
      return { reason: 'unavailable', retryable: true };
    default:
      break;
  }
  // G-CMD-RETRY-PERSON-1: the person may have changed; nothing more is sent for this action
  if (outcome.state === 'aborted') return { reason: 'cancelled', retryable: false };
  if (outcome.state === 'session_expired') return { reason: 'session', retryable: true };
  if (outcome.state === 'offline') return { reason: 'offline', retryable: true };
  if (['unavailable', 'timeout', 'rate_limited', 'in_progress'].includes(outcome.state)) {
    return { reason: 'unavailable', retryable: true };
  }
  return { reason: 'unexpected', retryable: false };
}

export function createCaptureFlow(deps: CaptureDeps, route: () => string) {
  const book = createIntentBook();
  // G-CMD-RETRY-PERSON-1: a flow belongs to one mount of the capture screen, and so to the person it
  // was mounted for (a person change remounts the screen under `Protected`). Every command of the
  // flow, including several commands of one action, goes out for that person only; once the person
  // may have changed (or signed out) the flow sends nothing more.
  const owner = deps.session.bind();
  // one upload at a time per case: each confirmed asset moves the case version, so two at once collide
  const queues = new Map<string, Promise<unknown>>();
  const enqueue = <T>(caseId: string, work: () => Promise<T>): Promise<T> => {
    const result = (queues.get(caseId) ?? Promise.resolve()).then(work, work);
    queues.set(
      caseId,
      result.catch(() => undefined),
    );
    return result;
  };
  const now = deps.now ?? ((): number => Date.now());
  const online = deps.online ?? ((): boolean => true);
  const sleep = deps.sleep ?? defaultSleep;

  async function run<T>(
    step: string,
    payload: string,
    send: Parameters<typeof submitCommand<T>>[0]['send'],
    session: SubmitSession = owner,
  ): Promise<CommandOutcome<T>> {
    const known = book.intentFor(step, payload);
    const outcome = await submitCommand<T>({
      session,
      send,
      ...(known === undefined ? {} : { intent: known }),
      ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
    });
    book.record(step, payload, outcome);
    return outcome;
  }

  const funnel = (name: string, state?: string, correlationId?: string): void => {
    deps.reporter.report({
      kind: 'funnel',
      name,
      route: route(),
      ...(state === undefined ? {} : { state }),
      ...(correlationId === undefined ? {} : { correlationId }),
    });
  };

  return Object.freeze({
    /**
     * Grants one media consent through the existing consent operation (never offline: it is a
     * command), recorded with the wording the person read: the capture set and its version.
     */
    async grantConsent(
      consentType: 'media_capture' | 'audio_narration',
      wording: Pick<CaptureRequirementsResponse, 'wording_set_id' | 'version'>,
    ) {
      const version = wordingVersion(wording);
      const outcome = await run<ConsentStateResponse>(`consent:${consentType}`, version, (intent) =>
        deps.api.call('grantConsent', {
          params: { consentType },
          body: { policy_or_terms_version: version },
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      );
      if (outcome.ok) funnel('capture_consent_granted', consentType);
      return outcome;
    },

    /** The case as the server holds it now: its version for the next write and its assets. */
    readCase(caseId: string) {
      return deps.session.withRenewal(
        () => deps.api.call('getDiagnosticCase', { params: { diagnosticId: caseId } }),
        isExpiredAnswer,
      );
    },

    /** Withdraws one media consent; the server then refuses the next upload request (AC-01). */
    async withdrawConsent(consentType: 'media_capture' | 'audio_narration') {
      return run<ConsentStateResponse>(`withdraw:${consentType}`, '', (intent) =>
        deps.api.call('withdrawConsent', {
          params: { consentType },
          body: {},
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      );
    },

    /** Records the people-in-frame confirmation with the case (A-23), at the version the screen holds. */
    async confirmPeople(caseId: string, version: number, confirmationKey: string) {
      return run<DiagnosticCaseResponse>(
        'people',
        `${caseId}|${String(version)}|${confirmationKey}`,
        (intent) =>
          deps.api.call('recordIntakeAnswer', {
            params: { diagnosticId: caseId },
            body: { expected_version: version, question_key: confirmationKey, answer: true },
            idempotencyKey: intent.idempotencyKey,
            correlationId: intent.correlationId,
          }),
      );
    },

    /** Frees an unfinished asset the screen found on load (an upload interrupted by a reload). */
    async abandon(caseId: string, assetId: string) {
      return run<MediaAssetResponse>(`abandon:${assetId}`, '', (intent) =>
        deps.api.call('abandonMediaUpload', {
          params: { diagnosticId: caseId, assetId },
          body: {},
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      );
    },

    /** The last step of capture (the Scope correction): the check at submit stays the final record. */
    async submit(caseId: string, version: number) {
      const outcome = await run<SubmittedDiagnosticCaseResponse>(
        'submit',
        `${caseId}|${String(version)}`,
        (intent) =>
          deps.api.call('submitDiagnosticCase', {
            params: { diagnosticId: caseId },
            body: { expected_version: version },
            idempotencyKey: intent.idempotencyKey,
            correlationId: intent.correlationId,
          }),
      );
      if (outcome.ok)
        funnel(FIRST_TASK_EVENTS.diagnosisSent, undefined, outcome.intent.correlationId);
      return outcome;
    },

    /** One file to upload: request a link, send it straight to storage, confirm; resumable. */
    createUpload(
      caseId: string,
      file: { readonly localId: string; readonly blob: Blob; readonly contentType: string },
      hooks: UploadHooks = {},
    ): UploadHandle {
      let state: MediaState = 'SELECTED_OR_CAPTURED';
      let link: UploadLink | undefined;
      let assetId: string | undefined;
      let stored = false;
      let linkFailures = 0;
      let putAttempts = 0;
      let requestSeq = 0;
      let reportedStart = false;
      let expiries = 0;
      let conflicts = 0;
      let cancelled = false;
      let running: Promise<UploadResult> | undefined;
      const abort = new AbortController();
      // a function, so no narrowing hides a cancel that arrives while an await is pending
      const isCancelled = (): boolean => cancelled;
      const pendingAbandons: string[] = [];
      // the file belongs to the flow's person: every command of every run of this handle (request,
      // confirm, the frees of its abandoned assets, a retry, a discard) is bound to them (`owner`)

      const go = (event: MediaEvent): void => {
        const next = nextState(state, event);
        if (next === undefined) throw new Error(`invalid media transition ${state} ${event}`);
        state = next;
        hooks.onState?.(state);
      };

      const fail = (reason: FailureReason, retryable: boolean): UploadResult => {
        if (state !== 'FAILED') go('failed');
        funnel('upload_failed', reason);
        return { ok: false, reason, retryable };
      };

      /** Brings the state to UPLOADING from where a resume left it (a retry starts at VALIDATING). */
      const toUploading = (): void => {
        if (state === 'VALIDATING') go('authorized');
        if (state === 'UPLOAD_AUTHORIZED') go('start');
      };

      const discardLink = (): void => {
        if (assetId !== undefined) pendingAbandons.push(assetId);
        assetId = undefined;
        link = undefined;
        stored = false;
        linkFailures = 0;
        if (state === 'UPLOADING') {
          go('failed');
          go('retry');
        } else if (state === 'UPLOAD_AUTHORIZED') go('reauthorize');
      };

      const flushAbandons = async (session: BoundSession): Promise<void> => {
        for (const id of [...pendingAbandons]) {
          // another person (or none) now: nothing of this person's is freed under their session
          if (!session.current()) return;
          const outcome = await run<MediaAssetResponse>(
            `abandon:${id}`,
            '',
            (intent) =>
              deps.api.call('abandonMediaUpload', {
                params: { diagnosticId: caseId, assetId: id },
                body: {},
                idempotencyKey: intent.idempotencyKey,
                correlationId: intent.correlationId,
              }),
            session,
          );
          // a refusal that says there is nothing to free (gone, verified, case closed) ends the entry;
          // a transient failure keeps it for the next attempt
          const at = pendingAbandons.indexOf(id);
          if (at < 0) continue;
          if (outcome.ok || outcome.state === 'not_found' || outcome.state === 'validation') {
            pendingAbandons.splice(at, 1);
          } else if (codeOf(outcome) !== undefined && !reasonOf(outcome).retryable) {
            pendingAbandons.splice(at, 1);
          }
        }
      };

      const requestLink = async (
        session: BoundSession,
      ): Promise<UploadResult | 'retry' | undefined> => {
        const body = {
          content_type: file.contentType,
          size_bytes: file.blob.size,
          purpose: purposeOf(file.contentType),
        };
        const outcome = await run(
          `request:${file.localId}:${String(requestSeq)}:${String(conflicts)}`,
          JSON.stringify(body),
          (intent) =>
            deps.api.call('requestMediaUpload', {
              params: { diagnosticId: caseId },
              body,
              idempotencyKey: intent.idempotencyKey,
              correlationId: intent.correlationId,
            }),
          session,
        );
        if (!outcome.ok) {
          if (isVersionConflict(outcome)) {
            // the case moved under us: read again and ask again, with a new key
            conflicts += 1;
            return conflicts > MAX_CONFLICTS ? fail('unavailable', true) : 'retry';
          }
          const { reason, retryable } = reasonOf(outcome);
          return fail(reason, retryable);
        }
        requestSeq += 1;
        assetId = outcome.data.asset_id;
        link = {
          url: outcome.data.upload_url,
          method: outcome.data.method,
          headers: outcome.data.required_headers,
          expiresAt: new Date(outcome.data.expires_at),
        };
        linkFailures = 0;
        go('authorized');
        return undefined;
      };

      const confirm = async (session: BoundSession): Promise<UploadResult | undefined> => {
        const id = assetId;
        if (id === undefined) return fail('unexpected', false);
        const outcome = await run<MediaAssetResponse>(
          `confirm:${id}:${String(conflicts)}`,
          '',
          (intent) =>
            deps.api.call('confirmMediaUpload', {
              params: { diagnosticId: caseId, assetId: id },
              body: {},
              idempotencyKey: intent.idempotencyKey,
              correlationId: intent.correlationId,
            }),
          session,
        );
        if (!outcome.ok) {
          if (codeOf(outcome) === 'DIAGNOSIS_MEDIA_NOT_UPLOADED') {
            // the object is not there (the store refused, or the answer was lost): send it again
            stored = false;
            linkFailures += 1;
            return undefined;
          }
          if (isVersionConflict(outcome)) {
            conflicts += 1;
            return conflicts > MAX_CONFLICTS ? fail('unavailable', true) : undefined;
          }
          const { reason, retryable } = reasonOf(outcome);
          return fail(reason, retryable);
        }
        const asset = outcome.data;
        if (asset.rejection !== undefined || asset.processing_status === 'REJECTED') {
          // a mismatch is never "received": the server rejected the asset and freed its slot
          assetId = undefined;
          link = undefined;
          stored = false;
          linkFailures = 0;
          go('failed');
          go('retry');
          if (putAttempts >= MAX_PUT_ATTEMPTS) return fail('mismatch', false);
          return undefined;
        }
        if (!asset.verified) return fail('unexpected', false);
        go('confirmed');
        funnel('upload_confirmed');
        return { ok: true, asset };
      };

      /** A link that ended before use: counted, replaced, and the last one fails the file (M-3). */
      const expire = async (session: BoundSession): Promise<UploadResult | undefined> => {
        expiries += 1;
        discardLink();
        await flushAbandons(session);
        return expiries >= MAX_EXPIRIES ? fail('attempts_exhausted', false) : undefined;
      };

      /** Every cancelled exit frees the asset it holds, so none is left unverified to block the send (N-3). */
      const cancelExit = async (session: BoundSession): Promise<UploadResult> => {
        if (assetId !== undefined) pendingAbandons.push(assetId);
        assetId = undefined;
        link = undefined;
        await flushAbandons(session);
        return fail('cancelled', false);
      };

      /**
       * G-CMD-RETRY-PERSON-1: the person this run was started for may have gone (another person
       * signed in, or a sign-out). The run stops here: nothing is requested, confirmed, freed or
       * retried under whoever holds the session now.
       */
      const personGone = (): UploadResult => fail('cancelled', false);

      const work = async (): Promise<UploadResult> => {
        if (state === 'UPLOADED') return fail('unexpected', false);
        const bound = owner;
        if (state === 'SELECTED_OR_CAPTURED') go('validate');
        else if (state === 'FAILED') go('retry');
        for (;;) {
          if (!bound.current()) return personGone();
          if (isCancelled()) return await cancelExit(bound);
          await flushAbandons(bound);
          if (!bound.current()) return personGone();
          if (!stored) {
            if (link !== undefined && now() >= link.expiresAt.getTime()) {
              const ended = await expire(bound);
              if (ended !== undefined) return ended;
            } else if (link !== undefined && linkFailures >= MAX_FAILURES_PER_LINK) {
              discardLink();
              await flushAbandons(bound);
            }
            if (!bound.current()) return personGone();
            if (link === undefined) {
              if (putAttempts >= MAX_PUT_ATTEMPTS) return fail('attempts_exhausted', false);
              const refused = await requestLink(bound);
              if (refused === 'retry') continue;
              if (refused !== undefined) return refused;
            }
            const current = link;
            if (current === undefined) return fail('unexpected', false);
            if (isCancelled()) return await cancelExit(bound);
            if (putAttempts >= MAX_PUT_ATTEMPTS) return fail('attempts_exhausted', false);
            putAttempts += 1;
            toUploading();
            if (!reportedStart) {
              reportedStart = true;
              funnel('upload_started');
            } else funnel('upload_retried');
            const put: PutOutcome = await putObject({
              link: current,
              body: file.blob,
              transport: deps.transport,
              now,
              signal: abort.signal,
              onProgress: (sent, total) => {
                hooks.onProgress?.(sent, total);
              },
            });
            // the PUT is the long wait of a run: the person may have changed during it
            if (!bound.current()) return personGone();
            if (isCancelled()) return await cancelExit(bound);
            if (put.kind === 'stored' || put.kind === 'exists') {
              stored = true;
            } else if (put.kind === 'expired') {
              putAttempts -= 1;
              const ended = await expire(bound);
              if (ended !== undefined) return ended;
              continue;
            } else if (put.kind === 'mismatch') {
              return fail('unexpected', false);
            } else {
              linkFailures += 1;
              if (!online()) return fail('offline', true);
              if (putAttempts >= MAX_PUT_ATTEMPTS) return fail('storage', false);
              await sleep(250 * putAttempts);
              continue;
            }
          }
          if (!bound.current()) return personGone();
          if (isCancelled()) return await cancelExit(bound);
          toUploading();
          const done = await confirm(bound);
          if (done !== undefined) return done;
        }
      };

      const handle: UploadHandle = {
        get state() {
          return state;
        },
        get assetId() {
          return assetId;
        },
        async discard() {
          if (assetId !== undefined) pendingAbandons.push(assetId);
          assetId = undefined;
          link = undefined;
          await flushAbandons(owner);
        },
        cancel() {
          cancelled = true;
          abort.abort();
        },
        run() {
          // a second press while one run is pending joins it: never two sends of one file
          running ??= enqueue(caseId, work).finally(() => {
            running = undefined;
          });
          return running;
        },
      };
      return handle;
    },
  });
}

export type CaptureFlow = ReturnType<typeof createCaptureFlow>;

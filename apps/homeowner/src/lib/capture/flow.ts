import type {
  ApiClient,
  ApiFailure,
  ApiResult,
  CaptureRequirementsResponse,
  CommandOutcome,
  ConsentStateResponse,
  DiagnosticCaseResponse,
  Intent,
  MediaAssetResponse,
  SubmittedDiagnosticCaseResponse,
  UploadRequestResponse,
} from '@fixora/api-client';
import { isOutcomeUnknown } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { isExpiredAnswer, submitCommand } from '../commands';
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
  | 'too_large'
  | 'type_refused'
  | 'not_editable'
  | 'offline'
  | 'unavailable'
  | 'session'
  | 'storage'
  | 'mismatch'
  | 'attempts_exhausted'
  | 'cancelled'
  /** The file is sent, but no clear answer says whether Fixora took it; asked again with its key. */
  | 'unconfirmed'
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
  /** A lost answer may have left this file a place on the server whose name is not known here. */
  readonly placeUnknown: boolean;
  /**
   * Best effort: frees the unfinished asset of a file the person removes. Answers a safety stop met
   * on the way, for the screen to show.
   */
  discard(): Promise<FailureReason | undefined>;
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

/**
 * Whether an answer proves that no earlier try of the same request went through. A stored success is
 * replayed before the command runs, so a refusal of the command itself is proof. Being turned away
 * before it (too many requests, an ended session) says nothing of an earlier try.
 */
const settlesEarlierTries = (failure: ApiFailure): boolean =>
  failure.kind === 'api' &&
  (failure.code === 'VERSION_CONFLICT' || failure.code.startsWith('DIAGNOSIS_'));

/** The answer for a request that was not sent. */
const notSent = (intent: Intent): { readonly ok: false; readonly failure: ApiFailure } => ({
  ok: false,
  failure: { kind: 'aborted', correlationId: intent.correlationId, notSent: true },
});

/** Nothing is settled by it: the case moved, or the reason says the same step can be asked again. */
const mayAskAgain = (outcome: Extract<CommandOutcome<unknown>, { ok: false }>): boolean =>
  isVersionConflict(outcome) || reasonOf(outcome).retryable;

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
    case 'DIAGNOSIS_MEDIA_LIMIT_EXCEEDED': {
      // B-17: which limit it was. A photo may have a smaller one of its own, which the page does not know before
      const limit = outcome.failure.kind === 'api' ? outcome.failure.details.limit : undefined;
      if (limit === 'SIZE') return { reason: 'too_large', retryable: false };
      if (limit === 'TYPE') return { reason: 'type_refused', retryable: false };
      return { reason: 'limit', retryable: false };
    }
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
  // rate limited: turned away for now; no clear answer: the same step may be asked again with its key
  if (outcome.state === 'rate_limited' || isOutcomeUnknown(outcome.failure)) {
    return { reason: 'unavailable', retryable: true };
  }
  return { reason: 'unexpected', retryable: false };
}

/**
 * A slot of the case that no file needs any more. An unfinished one blocks the send of the case, so
 * it stays known until the server says it is free. Never holds the file itself (D12).
 */
interface Leftover {
  readonly caseId: string;
  assetId?: string;
  /** The link request whose answer was lost: asked again with its key, it names the slot it made. */
  readonly request?: { readonly step: string; readonly body: MediaRequest };
}

interface MediaRequest {
  readonly content_type: string;
  readonly size_bytes: number;
  readonly purpose: ReturnType<typeof purposeOf>;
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
  const enqueue = <T>(line: string, work: () => Promise<T>): Promise<T> => {
    const result = (queues.get(line) ?? Promise.resolve()).then(work, work);
    queues.set(
      line,
      result.catch(() => undefined),
    );
    return result;
  };
  const now = deps.now ?? ((): number => Date.now());
  const online = deps.online ?? ((): boolean => true);
  const sleep = deps.sleep ?? defaultSleep;

  /** The steps that some try, not only the last one, may have carried out without telling us. */
  const unclear = new Set<string>();
  const note = <T>(step: string, answer: ApiResult<T>): ApiResult<T> => {
    if (answer.ok || settlesEarlierTries(answer.failure)) unclear.delete(step);
    else if (isOutcomeUnknown(answer.failure)) unclear.add(step);
    return answer;
  };

  async function run<T>(
    step: string,
    payload: string,
    send: Parameters<typeof submitCommand<T>>[0]['send'],
  ): Promise<CommandOutcome<T>> {
    const known = book.intentFor(step, payload);
    const outcome = await submitCommand<T>({
      session: owner,
      send: async (intent) => note(step, await send(intent)),
      ...(known === undefined ? {} : { intent: known }),
      ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
    });
    book.record(step, payload, outcome);
    return outcome;
  }

  /** The withdrawal of consent that is on its way, if any. */
  let withdrawing: Promise<unknown> | undefined;

  /**
   * A consent given or withdrawn. Doing it twice changes nothing on the server, and a kept key would
   * only repeat the old answer after the consent moved the other way (here, or on another page or
   * device), so its key serves the tries of one press only.
   */
  const runConsent = async (
    step: string,
    payload: string,
    send: Parameters<typeof run<ConsentStateResponse>>[2],
  ): Promise<CommandOutcome<ConsentStateResponse>> => {
    const outcome = await run<ConsentStateResponse>(step, payload, send);
    book.forget(step);
    return outcome;
  };

  const askForLink = (caseId: string, step: string, body: MediaRequest) =>
    run<UploadRequestResponse>(step, JSON.stringify(body), async (intent) => {
      // no place is asked for while a withdrawal is on its way; after it the server refuses one
      if (withdrawing !== undefined) {
        await withdrawing;
        // the person may have changed during that wait
        if (!owner.current()) {
          return notSent(intent);
        }
      }
      return deps.api.call('requestMediaUpload', {
        params: { diagnosticId: caseId },
        body,
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
      });
    });

  const abandonStep = (assetId: string): string => `abandon:${assetId}`;
  const abandonAsset = (caseId: string, assetId: string) =>
    run<MediaAssetResponse>(abandonStep(assetId), '', (intent) =>
      deps.api.call('abandonMediaUpload', {
        params: { diagnosticId: caseId, assetId },
        body: {},
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
      }),
    );

  const leftovers: Leftover[] = [];

  /** Whether the server has settled it: freed, or a refusal that says there is nothing to free. */
  const settled = async (caseId: string, assetId: string): Promise<boolean> => {
    const outcome = await abandonAsset(caseId, assetId);
    if (outcome.ok || outcome.state === 'not_found') return true;
    return !unclear.has(abandonStep(assetId)) && !mayAskAgain(outcome);
  };

  // one at a time per case, so no slot is freed twice at once
  const free = (caseId: string, which: () => readonly Leftover[]): Promise<void> =>
    enqueue(`free:${caseId}`, async () => {
      for (const left of which()) {
        // another person (or none) now: nothing of this person's is freed under their session
        if (!owner.current()) return;
        if (left.assetId === undefined || !leftovers.includes(left)) continue;
        if (await settled(caseId, left.assetId)) leftovers.splice(leftovers.indexOf(left), 1);
      }
    });

  /**
   * Frees the slots whose name is known, then asks for the names of the others and frees those. The
   * two wait in lines of their own, so a known slot never waits for a link request (which may itself
   * wait for a withdrawal). Answers the safety stop when it was met on the way: it concerns the whole
   * page and not only this slot.
   */
  const freeLeftovers = async (caseId: string): Promise<FailureReason | undefined> => {
    const waiting = (named: boolean): readonly Leftover[] =>
      leftovers.filter((left) => left.caseId === caseId && (left.assetId !== undefined) === named);
    await free(caseId, () => waiting(true));
    return enqueue(`name:${caseId}`, async () => {
      let stop: FailureReason | undefined;
      for (const left of waiting(false)) {
        if (!owner.current()) return stop;
        if (left.request === undefined) continue;
        const asked = await askForLink(caseId, left.request.step, left.request.body);
        if (asked.ok) {
          left.assetId = asked.data.asset_id;
          await free(caseId, () => [left]);
        } else {
          if (reasonOf(asked).reason === 'safety_denied') stop = 'safety_denied';
          if (!unclear.has(left.request.step)) leftovers.splice(leftovers.indexOf(left), 1);
        }
      }
      return stop;
    });
  };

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
      const outcome = await runConsent(`consent:${consentType}`, version, (intent) =>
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

    /**
     * Withdraws one media consent; the server then refuses the next upload request (AC-01). It waits
     * for nothing else; until it has an answer, no upload link is asked for.
     */
    async withdrawConsent(consentType: 'media_capture' | 'audio_narration') {
      const sent = runConsent(`withdraw:${consentType}`, '', (intent) =>
        deps.api.call('withdrawConsent', {
          params: { consentType },
          body: {},
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      );
      const ended = sent.then(
        () => undefined,
        () => undefined,
      );
      withdrawing = ended;
      try {
        return await sent;
      } finally {
        if (withdrawing === ended) withdrawing = undefined;
      }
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
    abandon: abandonAsset,

    /** Frees what removed files still hold; answers a safety stop met on the way, if any. */
    freeLeftovers,

    /** How many removed files may still hold a place of the case whose name is not known here. */
    unnamedLeftovers: (caseId: string): number =>
      leftovers.filter((left) => left.caseId === caseId && left.assetId === undefined).length,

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
      /** The link request that had no clear answer: it may have made a slot all the same. */
      let unanswered: Leftover['request'];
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
        if (assetId !== undefined) leftovers.push({ caseId, assetId });
        assetId = undefined;
        link = undefined;
        stored = false;
        linkFailures = 0;
        if (state === 'UPLOADING') {
          go('failed');
          go('retry');
        } else if (state === 'UPLOAD_AUTHORIZED') go('reauthorize');
      };

      /** Hands what this file holds on the server to the leftovers, and frees them. */
      const release = (): Promise<FailureReason | undefined> => {
        if (assetId !== undefined) leftovers.push({ caseId, assetId });
        else if (unanswered !== undefined) leftovers.push({ caseId, request: unanswered });
        assetId = undefined;
        link = undefined;
        unanswered = undefined;
        return freeLeftovers(caseId);
      };

      const requestLink = async (): Promise<UploadResult | 'retry' | undefined> => {
        const body: MediaRequest = {
          content_type: file.contentType,
          size_bytes: file.blob.size,
          purpose: purposeOf(file.contentType),
        };
        const step = `request:${file.localId}:${String(requestSeq)}:${String(conflicts)}`;
        const outcome = await askForLink(caseId, step, body);
        unanswered = unclear.has(step) ? { step, body } : undefined;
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

      const confirm = async (): Promise<UploadResult | undefined> => {
        const id = assetId;
        if (id === undefined) return fail('unexpected', false);
        const step = `confirm:${id}:${String(conflicts)}`;
        const outcome = await run<MediaAssetResponse>(step, '', (intent) =>
          // removed, or consent withdrawn, between two tries: it is not confirmed any more
          isCancelled()
            ? Promise.resolve(notSent(intent))
            : deps.api.call('confirmMediaUpload', {
                params: { diagnosticId: caseId, assetId: id },
                body: {},
                idempotencyKey: intent.idempotencyKey,
                correlationId: intent.correlationId,
              }),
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
          // the file is sent: without a clear answer Fixora may hold it, so it is never "not sent"
          return unclear.has(step) && reason !== 'session' && reason !== 'cancelled'
            ? fail('unconfirmed', true)
            : fail(reason, retryable);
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
      const expire = async (): Promise<UploadResult | undefined> => {
        expiries += 1;
        discardLink();
        const stop = await freeLeftovers(caseId);
        if (stop !== undefined) return fail(stop, false);
        return expiries >= MAX_EXPIRIES ? fail('attempts_exhausted', false) : undefined;
      };

      /** The stop met while freeing, as the result of an upload that has already ended. */
      const stopMet = async (
        freed: Promise<FailureReason | undefined>,
      ): Promise<UploadResult | undefined> => {
        const reason = await freed;
        return reason === undefined ? undefined : { ok: false, reason, retryable: false };
      };

      /** Every cancelled exit frees the asset it holds, so none is left unverified to block the send (N-3). */
      const cancelExit = async (): Promise<UploadResult> => {
        return fail((await release()) ?? 'cancelled', false);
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
          if (isCancelled()) return await cancelExit();
          const stop = await freeLeftovers(caseId);
          if (!bound.current()) return personGone();
          if (stop !== undefined) return fail(stop, false);
          // removed, or consent withdrawn, during that wait: no link is asked for
          if (isCancelled()) return await cancelExit();
          if (!stored) {
            if (link !== undefined && now() >= link.expiresAt.getTime()) {
              const ended = await expire();
              if (ended !== undefined) return ended;
            } else if (link !== undefined && linkFailures >= MAX_FAILURES_PER_LINK) {
              discardLink();
              const met = await freeLeftovers(caseId);
              if (met !== undefined) return fail(met, false);
            }
            if (!bound.current()) return personGone();
            if (link === undefined) {
              if (putAttempts >= MAX_PUT_ATTEMPTS) return fail('attempts_exhausted', false);
              const refused = await requestLink();
              if (refused === 'retry') continue;
              if (refused !== undefined) {
                // removed while the answer was on its way: what was asked for is freed as well
                return (isCancelled() ? await stopMet(release()) : undefined) ?? refused;
              }
            }
            const current = link;
            if (current === undefined) return fail('unexpected', false);
            if (isCancelled()) return await cancelExit();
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
            if (isCancelled()) return await cancelExit();
            if (put.kind === 'stored' || put.kind === 'exists') {
              stored = true;
            } else if (put.kind === 'expired') {
              putAttempts -= 1;
              const ended = await expire();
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
          if (isCancelled()) return await cancelExit();
          toUploading();
          const done = await confirm();
          if (done?.ok === false && done.reason === 'cancelled' && isCancelled()) {
            return (await stopMet(release())) ?? done;
          }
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
        get placeUnknown() {
          return unanswered !== undefined;
        },
        discard: release,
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

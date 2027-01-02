'use client';

import {
  type ApiFailure,
  type ApiResult,
  type ClientState,
  type DiagnosticCaseResponse,
  type EffectiveConsentResponse,
  type SubmittedDiagnosticCaseResponse,
  isUuid,
  photoCopy,
} from '@fixora/api-client';
import { useSearchParams } from 'next/navigation';
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  type DevicePort,
  openCamera,
  openMicrophone,
  recordableType,
  startRecording,
  stopStream,
  type Recording,
} from '../../lib/capture/camera';
import { type FailureReason, type UploadHandle, createCaptureFlow } from '../../lib/capture/flow';
import { type Refusal, allowedFamily, countAssets, validateAsset } from '../../lib/capture/limits';
import type { MediaState } from '../../lib/capture/media-state';
import { previewKind } from '../../lib/capture/preview';
import { canSubmit, consentGranted, currentStep, microphoneAllowed } from '../../lib/capture/steps';
import { xhrTransport } from '../../lib/capture/uploader';
import { useServices } from '../../lib/app-context';
import { createIntakeFlow } from '../../lib/diagnose/flow';
import { createGuard } from '../../lib/diagnose/guard';
import { type OutcomeView, outcomeView } from '../../lib/diagnose/outcome';
import { useAlive } from '../../lib/onboarding-property/use-alive';
import { ROUTES } from '../../lib/routes';
import { useLoad } from '../../lib/use-server';
import { OutcomeScreen, SentView } from '../diagnose/diagnose-views';
import { Protected } from '../protected';
import { StateView, type ViewState } from '../state-view';
import { caseStatusLabel } from '../../lib/diagnose/outcome';
import {
  type CaptureDevice,
  CaptureView,
  ConsentView,
  DeclinedView,
  type ItemView,
  PeopleView,
  SentResult,
  UnavailableView,
  refusalText,
  withoutRefusals,
} from './capture-views';
import { CaseState } from '../diagnose/case-state';
import { type FileStage, FileWindow } from './file-preview';

/** The capture and upload screen (FIX-HO-005 D3 to D9): thin glue over the flow and the views. */

interface Item {
  readonly id: string;
  /** The file and its upload; let go of once the file was removed. */
  blob: Blob | undefined;
  handle: UploadHandle | undefined;
  kind: keyof typeof LABEL;
  size: number;
  state: MediaState;
  progress: number | undefined;
  reason: FailureReason | undefined;
  retryable: boolean;
  /** What is still running for this file; a send waits for it, even when the file was removed. */
  work?: Promise<unknown>;
  /** The server's asset when the file was removed, to find out whether the removal came too late. */
  removedAsset?: string | undefined;
}

interface Problem {
  readonly state: ViewState;
  readonly failure: ApiFailure | undefined;
  readonly retry: (() => void) | undefined;
}

function subscribeOnline(notify: () => void): () => void {
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  return () => {
    window.removeEventListener('online', notify);
    window.removeEventListener('offline', notify);
  };
}

function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

/** What the window of a file may say and offer: only a confirmed upload counts as received (D7). */
function stageOf(
  { state, reason }: { readonly state: MediaState; readonly reason: FailureReason | undefined },
  sending: boolean,
): FileStage {
  if (state === 'UPLOADED') return 'received';
  if (state === 'FAILED') return reason === 'unconfirmed' ? 'unconfirmed' : 'failed';
  return state === 'SELECTED_OR_CAPTURED' && !sending ? 'device' : 'sending';
}

const LABEL = { photo: 'Photo', video: 'Video', audio: 'Narration' } as const;

/** What is left to know after a withdrawal that did not get through; the files are already gone. */
const NOT_WITHDRAWN =
  'We could not confirm that your consent was withdrawn. You can withdraw it again below. Files that Fixora had not received were removed from this page.';

/** Every view of this page has one `h1`; it takes the focus when its step replaced another. */
function focusPageHeading(): void {
  const heading = document.querySelector<HTMLElement>('main h1');
  if (heading === null) return;
  heading.tabIndex = -1;
  heading.focus();
}

const sizeText = (bytes: number): string =>
  bytes >= 1_000_000
    ? `${(bytes / 1_000_000).toFixed(1)} MB`
    : `${String(Math.max(1, Math.round(bytes / 1000)))} KB`;

function CaptureScreen({ caseId }: { readonly caseId: string }) {
  const { api, session, reporter, settings } = useServices();
  const alive = useAlive();
  const online = useOnline();
  const loadedCase = useLoad(
    (correlationId) =>
      api.call('getDiagnosticCase', { params: { diagnosticId: caseId }, correlationId }),
    `case:${caseId}`,
  );
  const loadedRequirements = useLoad(
    (correlationId) =>
      api.call('getCaptureRequirements', { params: { diagnosticId: caseId }, correlationId }),
    `capture:${caseId}`,
  );
  const loadedQuestions = useLoad(
    (correlationId) =>
      api.call('getIntakeQuestions', { params: { diagnosticId: caseId }, correlationId }),
    `questions:${caseId}`,
  );
  const loadedConsents = useLoad(
    (correlationId) => api.call('getEffectiveConsent', { correlationId }),
    'consents',
  );
  const flow = useMemo(
    () =>
      createCaptureFlow(
        {
          api,
          session,
          reporter,
          transport: xhrTransport,
          online: () => navigator.onLine,
        },
        () => window.location.pathname,
      ),
    [api, session, reporter],
  );
  const intake = useMemo(
    () => createIntakeFlow({ api, session, reporter }, () => window.location.pathname),
    [api, session, reporter],
  );

  const guard = useRef(createGuard());
  const [latestCase, setLatestCase] = useState<DiagnosticCaseResponse | undefined>(undefined);
  const [latestConsents, setLatestConsents] = useState<
    EffectiveConsentResponse['consents'] | undefined
  >(undefined);
  const [safety, setSafety] = useState<OutcomeView | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [items, setItems] = useState<readonly Item[]>([]);
  const [notes, setNotes] = useState<readonly string[]>([]);
  const [device, setDevice] = useState<CaptureDevice>('idle');
  const [narrating, setNarrating] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingNow = useRef(false);
  /** Why a send stopped when a removed file turned out to be with Fixora already. */
  const [keptNote, setKeptNote] = useState<string | undefined>(undefined);
  /** The file whose window is open. */
  const [opened, setOpened] = useState<string | undefined>(undefined);
  const [sent, setSent] = useState<SubmittedDiagnosticCaseResponse | undefined>(undefined);
  const [removedOrphans, setRemovedOrphans] = useState<readonly string[]>([]);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | undefined>(undefined);
  const recordingRef = useRef<Recording | undefined>(undefined);
  const narrationStream = useRef<MediaStream | undefined>(undefined);
  const narrationRecording = useRef<Recording | undefined>(undefined);
  const itemCounter = useRef(0);
  // the same objects as `items`, updated at once, so a multi-file selection counts every file (m-5)
  const itemsRef = useRef<readonly Item[]>([]);
  // set by a withdrawal: nothing new is accepted until consent is granted again (M-2)
  const blocked = useRef(false);
  /** The files being made ready, one after the other; a send waits for them. */
  const taking = useRef<Promise<void>>(Promise.resolve());
  const [preparing, setPreparing] = useState(0);
  /** Counts the withdrawals: a file chosen before one is not taken in after it. */
  const round = useRef(0);
  const [emptyConfirmed, setEmptyConfirmed] = useState(false);
  const checked = useRef(false);
  const [orphanIds, setOrphanIds] = useState<ReadonlySet<string> | undefined>(undefined);

  const serverCase = loadedCase.result.phase === 'success' ? loadedCase.result.data : undefined;
  // the unfinished assets found at load cannot be resumed (the file is gone with the page)
  if (serverCase !== undefined && orphanIds === undefined) {
    setOrphanIds(
      new Set(
        serverCase.media
          .filter((asset) => !asset.verified && asset.processing_status !== 'REJECTED')
          .map((asset) => asset.asset_id),
      ),
    );
  }
  const current =
    serverCase !== undefined && latestCase !== undefined && latestCase.version >= serverCase.version
      ? latestCase
      : serverCase;
  const requirements =
    loadedRequirements.result.phase === 'success' ? loadedRequirements.result.data : undefined;
  const questions =
    loadedQuestions.result.phase === 'success' ? loadedQuestions.result.data : undefined;
  const consents =
    latestConsents ??
    (loadedConsents.result.phase === 'success' ? loadedConsents.result.data.consents : undefined);

  // `itemsRef` is the one list; an item is changed in place and the state gets a new array, so the
  // render and the counts of a multi-file selection read the same objects (m-5)
  const patch = useCallback((id: string, change: Partial<Item>): void => {
    const found = itemsRef.current.find((item) => item.id === id);
    // a file the person removed stays removed, whatever its stopped upload still reports
    if (found === undefined || found.state === 'REMOVED') return;
    Object.assign(found, change);
    setItems([...itemsRef.current]);
  }, []);

  // The server safety check before anything opens (A-18): once per page load, whatever way the
  // person arrived. The stop is the server's; this screen decides nothing about danger.
  useEffect(() => {
    if (checked.current || current?.status !== 'DRAFT' || questions === undefined) return;
    checked.current = true;
    void guard.current.run(async () => {
      const result = await intake.checkSafety(caseId, questions.outcome_notices);
      if (!alive()) return;
      if (!result.ok) {
        setProblem({
          state: result.outcome.state,
          failure: result.outcome.failure,
          retry: () => {
            checked.current = false;
            setProblem(undefined);
            setSafety(undefined);
            loadedCase.retry();
          },
        });
        return;
      }
      setSafety(result.view);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per load, on the first readable draft
  }, [current?.status, questions]);

  // a step that takes the place of the one before it: the pressed button is gone with it, so the new
  // heading has the focus and is in view (never on a page load)
  const stage: string | undefined =
    sent !== undefined
      ? 'sent'
      : current === undefined || requirements === undefined || consents === undefined
        ? undefined
        : currentStep({
            requirements,
            storageConfigured: settings.storageOrigin !== undefined,
            consents,
            answers: current.intake_answers,
          });
  const shownStage = stage === 'consent' && declined ? 'declined' : stage;
  // what is true now, for the work that goes on while the page is drawn again
  const now = useRef({ media: current?.media, stage });
  useEffect(() => {
    now.current = { media: current?.media, stage };
  });
  const stageBefore = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (shownStage === undefined) return;
    const before = stageBefore.current;
    stageBefore.current = shownStage;
    if (before !== undefined && before !== shownStage) focusPageHeading();
  }, [shownStage]);

  // files not sent yet live in this page only, so the browser asks before they are lost
  const unsent =
    sent === undefined &&
    items.some((item) => item.state !== 'UPLOADED' && item.state !== 'REMOVED');
  useEffect(() => {
    if (!unsent) return;
    const ask = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', ask);
    return () => {
      window.removeEventListener('beforeunload', ask);
    };
  }, [unsent]);

  // a stream is stopped when the screen goes away
  useEffect(
    () => () => {
      stopStream(streamRef.current);
      stopStream(narrationStream.current);
    },
    [],
  );
  useEffect(() => {
    if (device !== 'live' && device !== 'recording') return;
    const video = videoRef.current;
    if (video !== null && streamRef.current !== undefined) video.srcObject = streamRef.current;
  }, [device]);

  const refreshCase = useCallback(async (): Promise<DiagnosticCaseResponse | undefined> => {
    const fresh = await flow.readCase(caseId);
    if (!alive()) return undefined;
    if (fresh.ok) {
      setLatestCase(fresh.data);
      return fresh.data;
    }
    return undefined;
  }, [flow, caseId, alive]);

  /** Reads the consents again; no answer when the screen is gone. */
  const refreshConsents = useCallback(async (): Promise<
    ApiResult<EffectiveConsentResponse> | undefined
  > => {
    const fresh = await session.withRenewal(
      () => api.call('getEffectiveConsent', {}),
      (answer) => !answer.ok && answer.failure.kind === 'api' && answer.failure.status === 401,
    );
    if (!alive()) return undefined;
    if (fresh.ok) setLatestConsents(fresh.data.consents);
    return fresh;
  }, [api, session, alive]);

  if (
    [loadedCase, loadedRequirements, loadedQuestions, loadedConsents].some(
      (part) => part.result.phase === 'loading',
    )
  ) {
    return <StateView state="loading" />;
  }
  for (const part of [loadedCase, loadedRequirements, loadedQuestions, loadedConsents]) {
    if (part.result.phase === 'error') {
      return (
        <CaseState
          state={part.result.state}
          reference={part.result.failure.correlationId}
          onRetry={() => {
            loadedCase.retry();
            loadedRequirements.retry();
            loadedQuestions.retry();
            loadedConsents.retry();
          }}
          pageHeading="Add photos or video"
        />
      );
    }
  }
  if (
    current === undefined ||
    requirements === undefined ||
    questions === undefined ||
    consents === undefined
  ) {
    return <StateView state="loading" />;
  }
  if (sent !== undefined) {
    const view = outcomeView(sent, questions.outcome_notices);
    return (
      <SentResult
        kind={view.kind}
        outcome={view.kind === 'neutral' ? undefined : view.outcome}
        notice={view.kind === 'neutral' ? undefined : view.notice}
        statusHref={ROUTES.diagnoseStatus(caseId)}
      />
    );
  }
  if (current.status !== 'DRAFT') return <SentView statusLabel={caseStatusLabel(current.status)} />;
  if (problem !== undefined) {
    return (
      <StateView
        state={problem.state}
        {...(problem.failure === undefined ? {} : { reference: problem.failure.correlationId })}
        {...(problem.retry === undefined ? {} : { onRetry: problem.retry, alwaysRetry: true })}
        pageHeading="Add photos or video"
      />
    );
  }
  if (safety === undefined) return <StateView state="loading" />;
  if (safety.kind === 'stop' || safety.kind === 'neutral') {
    return <OutcomeScreen view={safety} />;
  }

  const limits = requirements.media_limits;
  const step = currentStep({
    requirements,
    storageConfigured: settings.storageOrigin !== undefined,
    consents,
    answers: current.intake_answers,
  });
  const fail = (state: ClientState, failure: ApiFailure, retry?: () => void): void => {
    setProblem({ state, failure, retry });
  };

  const grant = async (narration: boolean): Promise<void> => {
    await guard.current.run(async () => {
      setBusy(true);
      const media = await flow.grantConsent('media_capture', requirements);
      const audio =
        media.ok && narration ? await flow.grantConsent('audio_narration', requirements) : media;
      if (!alive()) return;
      setBusy(false);
      if (!media.ok) {
        fail(media.state, media.failure, () => {
          setProblem(undefined);
        });
        return;
      }
      if (!audio.ok) {
        fail(audio.state, audio.failure, () => {
          setProblem(undefined);
        });
        return;
      }
      blocked.current = false;
      await refreshConsents();
    });
  };

  const confirmPeople = async (): Promise<void> => {
    await guard.current.run(async () => {
      setBusy(true);
      const outcome = await flow.confirmPeople(
        caseId,
        current.version,
        requirements.people_in_frame.confirmation_key,
      );
      if (!alive()) return;
      setBusy(false);
      if (!outcome.ok) {
        if (outcome.state === 'conflict') loadedCase.retry();
        fail(outcome.state, outcome.failure, () => {
          setProblem(undefined);
        });
        return;
      }
      setLatestCase(outcome.data);
    });
  };

  /** Shows removed files again that Fixora had already received: they are part of the case. */
  const keep = (late: readonly Item[]): void => {
    const here = late.filter((item) => itemsRef.current.includes(item));
    if (here.length === 0) return;
    for (const item of here) {
      Object.assign(item, { state: 'UPLOADED', progress: undefined, reason: undefined });
    }
    setItems([...itemsRef.current]);
    setKeptNote(
      'A file you removed had already reached Fixora, so it could not be removed. It is shown again above, and your case was not sent.',
    );
  };

  /** What a refusal means for the whole page, whatever became of the file it was about. */
  const heed = async (reason: FailureReason): Promise<void> => {
    if (reason === 'consent_required') await refreshConsents();
    if (reason === 'safety_denied') {
      // the server refused the link on a deny: the server's own wording, no way on
      setSafety(
        outcomeView(
          { safety_check: { outcome: 'deny', allows_result: false, reason_codes: [] } },
          questions.outcome_notices,
        ),
      );
    }
  };

  const upload = async (item: Item): Promise<boolean> => {
    patch(item.id, { reason: undefined, retryable: false, progress: 0 });
    const run = item.handle?.run();
    if (run === undefined) return false;
    item.work = run;
    const result = await run;
    if (!alive()) return false;
    // removed on its way: the send stops here, and a removal that came too late is said out loud
    if (item.state === 'REMOVED') {
      if (result.ok) {
        keep([item]);
        await refreshCase();
      } else await heed(result.reason);
      return false;
    }
    if (result.ok) {
      patch(item.id, { state: 'UPLOADED', progress: undefined });
      await refreshCase();
      return true;
    }
    patch(item.id, {
      state: item.handle?.state ?? 'FAILED',
      reason: result.reason,
      retryable: result.retryable,
    });
    await heed(result.reason);
    return false;
  };

  /**
   * Sends every file still on the device, one after the other, those added meanwhile included;
   * false as soon as one did not arrive or was removed on its way.
   */
  const uploadReady = async (): Promise<boolean> => {
    setOpened(undefined);
    setKeptNote(undefined);
    // a file removed just before this may still be arriving
    const removed = itemsRef.current.filter((item) => item.state === 'REMOVED');
    await Promise.allSettled(removed.map((item) => item.work ?? Promise.resolve()));
    if (!alive() || removed.some((item) => item.state !== 'REMOVED')) return false;
    // a removal without a clear answer is asked again: an unfinished slot would stop the send
    const stop = await flow.freeLeftovers(caseId);
    if (!alive()) return false;
    if (stop !== undefined) {
      await heed(stop);
      return false;
    }
    for (;;) {
      await taking.current; // a photo chosen just before this may still be made ready
      if (!alive() || blocked.current) return false;
      const next = itemsRef.current.find((item) => item.state === 'SELECTED_OR_CAPTURED');
      if (next === undefined) break;
      if (!(await upload(next))) return false;
    }
    return alive() && !blocked.current;
  };

  const handleFor = (id: string, blob: Blob, contentType: string): UploadHandle =>
    flow.createUpload(
      caseId,
      { localId: `${id}.${String(itemCounter.current)}`, blob, contentType },
      {
        onState: (state) => {
          patch(id, { state });
        },
        onProgress: (sent, total) => {
          patch(id, { progress: total === 0 ? 0 : Math.round((sent / total) * 100) });
        },
      },
    );

  const unclean = (file: Blob): Refusal =>
    previewKind(file.type) === 'photo' ? 'details' : 'film';

  /** Puts an edited or different file in the place of one still on the device; says why when refused. */
  const exchange = async (id: string, file: Blob): Promise<string | undefined> => {
    const check = (next: Blob) => {
      const item = itemsRef.current.find((entry) => entry.id === id);
      if (limits === null || blocked.current || item?.state !== 'SELECTED_OR_CAPTURED') {
        return 'This file can no longer be changed here.';
      }
      const verdict = validateAsset(next, existingCount() - 1, limits);
      return verdict.ok ? verdict : refusalText(verdict.reason);
    };
    const before = check(file);
    if (typeof before === 'string') return before;
    const blob = await photoCopy(file, limits?.allowed_content_types ?? []);
    if (!alive()) return undefined;
    if (blob === undefined) return refusalText(unclean(file));
    const verdict = check(blob);
    if (typeof verdict === 'string') return verdict;
    // a new handle, and a new local name for its keys: the file before it was never sent
    itemCounter.current += 1;
    patch(id, {
      blob,
      handle: handleFor(id, blob, verdict.contentType),
      kind: previewKind(blob.type),
      size: blob.size,
    });
    return undefined;
  };

  /** What the case holds and what is still here; a file the case may already hold counts once. */
  const existingCount = (): number => {
    const others = new Set(orphanIds);
    const files: { assetId?: string | undefined; placeUnknown?: boolean | undefined }[] = [];
    for (const { state, handle, removedAsset } of itemsRef.current) {
      if (state === 'REMOVED') {
        if (removedAsset !== undefined) others.add(removedAsset);
      } else if (state !== 'UPLOADED') {
        files.push({ assetId: handle?.assetId, placeUnknown: handle?.placeUnknown });
      }
    }
    return countAssets(
      now.current.media ?? current.media,
      files,
      others,
      flow.unnamedLeftovers(caseId),
    );
  };

  const addBlob = async (file: Blob, chosenIn: number, madeHere: boolean): Promise<void> => {
    const refuse = (reason: Refusal): void => {
      setNotes((previous) => [...previous, refusalText(reason)]);
    };
    const check = (next: Blob) => {
      // nothing is taken in once consent is withdrawn, nor when the capture step is not the one shown
      if (limits === null || blocked.current || round.current !== chosenIn) return undefined;
      if (!alive() || now.current.stage !== 'capture') return undefined;
      const verdict = validateAsset(next, existingCount(), limits);
      if (verdict.ok) return verdict;
      refuse(verdict.reason);
      return undefined;
    };
    if (check(file) === undefined) return;
    // from here on only the copy without the phone's own details exists for this page; a recording
    // that this page made holds no place and no phone details
    const blob = madeHere ? file : await photoCopy(file, limits?.allowed_content_types ?? []);
    if (blob === undefined) {
      if (alive() && round.current === chosenIn) refuse(unclean(file));
      return;
    }
    const verdict = check(blob);
    if (verdict === undefined) return;
    itemCounter.current += 1;
    const id = `f${String(itemCounter.current)}`;
    const handle = handleFor(id, blob, verdict.contentType);
    const item: Item = {
      id,
      blob,
      handle,
      kind: previewKind(blob.type),
      size: blob.size,
      state: 'SELECTED_OR_CAPTURED',
      progress: undefined,
      reason: undefined,
      retryable: false,
    };
    itemsRef.current = [...itemsRef.current, item];
    setItems(itemsRef.current);
  };

  /** What the person adds now; a file refused before is no longer spoken of. */
  const takeIn = (blobs: readonly Blob[], madeHere = false): void => {
    setNotes(withoutRefusals);
    const chosenIn = round.current;
    setPreparing((n) => n + blobs.length);
    for (const blob of blobs) {
      taking.current = taking.current.then(async () => {
        try {
          await addBlob(blob, chosenIn, madeHere);
        } catch {
          // one file that fails never stops the files and the send after it
          if (alive() && round.current === chosenIn) {
            setNotes((previous) => [...previous, refusalText('failed')]);
          }
        }
        if (alive()) setPreparing((n) => n - 1);
      });
    }
  };

  const device_ = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
  const port: DevicePort | undefined =
    device_ === undefined ? undefined : { getUserMedia: (c) => device_.getUserMedia(c) };

  const startCamera = async (): Promise<void> => {
    setDevice('requesting');
    const opened = await openCamera(port);
    if (!alive()) {
      if (opened.ok) stopStream(opened.stream);
      return;
    }
    if (!opened.ok) {
      setDevice(opened.reason);
      if (opened.reason === 'denied') {
        reporter.report({
          kind: 'funnel',
          name: 'capture_permission_denied',
          route: window.location.pathname,
          state: 'camera',
        });
      }
      return;
    }
    streamRef.current = opened.stream;
    setDevice('live');
  };

  const closeCamera = (): void => {
    stopStream(streamRef.current);
    streamRef.current = undefined;
    setDevice('idle');
  };

  const videoTypes = limits === null ? [] : allowedFamily(limits, 'video');
  const audioTypes = limits === null ? [] : allowedFamily(limits, 'audio');
  const canRecordVideo =
    typeof MediaRecorder !== 'undefined' &&
    port !== undefined &&
    recordableType(videoTypes, 'video', (type) => MediaRecorder.isTypeSupported(type)) !==
      undefined;
  const canRecordAudio =
    typeof MediaRecorder !== 'undefined' &&
    port !== undefined &&
    recordableType(audioTypes, 'audio', (type) => MediaRecorder.isTypeSupported(type)) !==
      undefined;

  const record = (): void => {
    const stream = streamRef.current;
    const type = recordableType(videoTypes, 'video', (t) => MediaRecorder.isTypeSupported(t));
    if (stream === undefined || type === undefined || limits === null) return;
    recordingRef.current = startRecording({
      stream,
      type,
      maxSeconds: limits.max_duration_seconds,
      onDone: (blob) => {
        recordingRef.current = undefined; // it holds the recording as well
        if (!alive()) return;
        closeCamera();
        takeIn([blob], true);
      },
    });
    setDevice('recording');
  };

  const narrate = async (): Promise<void> => {
    if (limits === null) return;
    const type = recordableType(audioTypes, 'audio', (t) => MediaRecorder.isTypeSupported(t));
    if (type === undefined) return;
    // the microphone is asked for only with the audio narration consent in hand (AC-02)
    const opened = await openMicrophone(port, microphoneAllowed(consents));
    // a send that started while the browser was asking goes without a narration
    if (!alive() || sendingNow.current) {
      if (opened.ok) stopStream(opened.stream);
      return;
    }
    if (!opened.ok) {
      if (opened.reason === 'denied') {
        reporter.report({
          kind: 'funnel',
          name: 'capture_permission_denied',
          route: window.location.pathname,
          state: 'microphone',
        });
      }
      setNotes((previous) => [...previous, 'The microphone could not be used here.']);
      return;
    }
    narrationStream.current = opened.stream;
    narrationRecording.current = startRecording({
      stream: opened.stream,
      type,
      maxSeconds: limits.max_duration_seconds,
      onDone: (blob) => {
        narrationRecording.current = undefined;
        stopStream(narrationStream.current);
        narrationStream.current = undefined;
        if (!alive()) return;
        setNarrating(false);
        takeIn([blob], true);
      },
    });
    setNarrating(true);
  };

  const unfinished = current.media
    .filter(
      (asset) =>
        !asset.verified &&
        asset.processing_status !== 'REJECTED' &&
        orphanIds?.has(asset.asset_id) === true &&
        !removedOrphans.includes(asset.asset_id),
    )
    .map((asset) => ({ id: asset.asset_id }));

  const removeOrphan = async (assetId: string): Promise<void> => {
    const outcome = await flow.abandon(caseId, assetId);
    if (!alive()) return;
    if (outcome.ok || outcome.state === 'not_found') {
      setRemovedOrphans((previous) => [...previous, assetId]);
      await refreshCase();
      return;
    }
    fail(outcome.state, outcome.failure, () => {
      setProblem(undefined);
    });
  };

  /**
   * The files first, then the case. The uploads run outside the guard, so a withdrawal is never
   * skipped while a file is on its way; a file that did not arrive stops the send, and the person
   * decides what happens next.
   */
  const send = async (): Promise<void> => {
    if (sendingNow.current) return;
    sendingNow.current = true;
    setSending(true);
    try {
      if (await uploadReady()) await submitCase();
    } finally {
      sendingNow.current = false;
      if (alive()) setSending(false);
    }
  };

  const uploadNow = async (): Promise<void> => {
    if (sendingNow.current) return;
    sendingNow.current = true;
    setSending(true);
    try {
      await uploadReady();
    } finally {
      sendingNow.current = false;
      if (alive()) setSending(false);
    }
  };

  const submitCase = async (): Promise<void> => {
    await guard.current.run(async () => {
      // the version of the case now, because every confirmed asset moved it
      const fresh = await refreshCase();
      if (!alive()) return;
      if (fresh === undefined) {
        // what the case holds could not be read, so it is not sent on a guess
        setProblem({
          state: 'unavailable',
          failure: undefined,
          retry: () => {
            setProblem(undefined);
          },
        });
        return;
      }
      // the server has the last word on what the case holds: nothing removed goes out unseen
      const late = itemsRef.current.filter(
        (item) =>
          item.state === 'REMOVED' &&
          fresh.media.some((asset) => asset.verified && asset.asset_id === item.removedAsset),
      );
      if (late.length > 0) {
        keep(late);
        return;
      }
      await taking.current;
      if (!alive()) return;
      // a file that came in at the last moment is not left behind: the person sends again
      if (itemsRef.current.some((item) => item.state === 'SELECTED_OR_CAPTURED')) return;
      // a case that became empty meanwhile needs its own confirmation first
      if (!emptyConfirmed && !fresh.media.some((asset) => asset.verified)) return;
      const outcome = await flow.submit(caseId, fresh.version);
      if (!alive()) return;
      if (!outcome.ok) {
        if (outcome.state === 'conflict') await refreshCase();
        fail(outcome.state, outcome.failure, () => {
          setProblem(undefined);
        });
        return;
      }
      stopStream(streamRef.current);
      setSent(outcome.data);
    });
  };

  /**
   * Lets go of a removed file, so its picture does not stay in the memory of the page (D12). Only
   * the server's name for it stays: a send must still find out that the removal came too late.
   */
  const forget = async (item: Item): Promise<void> => {
    await item.work;
    if (item.state !== 'REMOVED') return;
    item.blob = undefined;
    item.handle = undefined;
    // React keeps what the last drawing was given; one more drawing lets go of the picture there too
    if (alive()) setItems([...itemsRef.current]);
  };

  /** Frees what a removed file held on the server; a safety stop met on the way is still shown. */
  const free = async (item: Item): Promise<void> => {
    const stop = await item.handle?.discard();
    if (stop !== undefined && alive()) await heed(stop);
  };

  const withdraw = async (): Promise<void> => {
    await guard.current.run(async () => {
      // stop what is in flight first: a recording, a narration, every upload not yet stored (M-2)
      blocked.current = true;
      round.current += 1;
      recordingRef.current?.stop();
      narrationRecording.current?.stop();
      stopStream(narrationStream.current);
      narrationStream.current = undefined;
      setNarrating(false);
      closeCamera();
      const stopped = itemsRef.current.filter(
        (item) => item.state !== 'UPLOADED' && item.state !== 'REMOVED',
      );
      for (const item of stopped) {
        // they stay known as removed, so one that arrived all the same is shown before a later send
        item.removedAsset = item.handle?.assetId;
        item.handle?.cancel();
        patch(item.id, { state: 'REMOVED' });
      }
      // the withdrawal goes out first and waits for nothing: not for a slow upload to end, nor for
      // what the stopped files held, which is freed next to it
      const withdrawal = flow.withdrawConsent('media_capture');
      for (const item of stopped) {
        // one never sent has nothing to free
        if (item.work !== undefined) item.work = Promise.allSettled([item.work, free(item)]);
        void forget(item);
      }
      const outcome = await withdrawal;
      if (!alive()) return;
      // read again in either case: a withdrawal without a clear answer may have worked
      const fresh = await refreshConsents();
      if (!alive()) return;
      // what the server holds now has the last word, also over an answer that said it worked
      const withdrawn =
        fresh?.ok === true ? !consentGranted(fresh.data.consents, 'media_capture') : outcome.ok;
      if (!withdrawn) {
        blocked.current = false;
        setNotes((previous) => [
          ...previous.filter((text) => text !== NOT_WITHDRAWN),
          NOT_WITHDRAWN,
        ]);
        if (!outcome.ok) {
          fail(outcome.state, outcome.failure, () => {
            setProblem(undefined);
            void refreshConsents();
          });
        }
        return;
      }
      setNotes([]);
      // if the consents cannot be read again the person sees a retryable state, not a page that
      // silently ignores files
      if (fresh?.ok === false) {
        fail('unavailable', fresh.failure, () => {
          setProblem(undefined);
          void refreshConsents();
        });
      }
    });
  };

  const remove = (id: string): void => {
    const item = items.find((entry) => entry.id === id);
    if (item === undefined) return;
    // a file still being sent is stopped, then freed on the server
    item.removedAsset = item.handle?.assetId;
    item.handle?.cancel();
    // one never sent has nothing to stop or to free
    if (item.work !== undefined) {
      item.work = Promise.allSettled([item.work, free(item)]);
    }
    patch(id, { state: 'REMOVED' });
    void forget(item);
  };

  const live = items.filter((item) => item.state !== 'REMOVED');
  const shown = live.find((item) => item.id === opened);
  const views: ItemView[] = live.map((item, index) => ({
    id: item.id,
    ...(item.blob === undefined ? {} : { blob: item.blob }),
    label: `${LABEL[item.kind]} ${String(index + 1)}`,
    sizeText: sizeText(item.size),
    state: item.state,
    progress: item.progress,
    reason: item.reason,
    retryable: item.retryable,
  }));
  const verifiedCount = current.media.filter((asset) => asset.verified).length;
  const ready = live.filter((item) => item.state === 'SELECTED_OR_CAPTURED');
  const needsEmptyConfirm = verifiedCount === 0 && ready.length === 0;
  // a recording still running would be left out of the case
  const recordingNow = device === 'recording' || narrating;
  const allowSend =
    !recordingNow &&
    (!needsEmptyConfirm || emptyConfirmed) &&
    canSubmit({
      // files still on the device are sent as the first part of the send
      states: live.filter((item) => !ready.includes(item)).map((item) => item.state),
      unfinishedOnServer: unfinished.length,
      online,
      submitting: sending,
      submitted: false,
    });

  const notice = (
    <section className="card form-page" data-testid="safety-notice" data-outcome={safety.outcome}>
      <h2>Please read this</h2>
      <p data-testid="outcome-notice">{safety.notice}</p>
    </section>
  );

  if (step === 'unavailable' || limits === null) {
    return <UnavailableView />;
  }
  if (declined && step === 'consent') {
    return (
      <DeclinedView
        notice={requirements.declined_notice}
        onChange={() => {
          setDeclined(false);
        }}
      />
    );
  }
  if (step === 'consent') {
    return (
      <>
        {notice}
        <ConsentView
          requirements={requirements}
          busy={busy}
          onGrant={(narration) => {
            void grant(narration);
          }}
          onDecline={() => {
            setDeclined(true);
          }}
        />
      </>
    );
  }
  if (step === 'people') {
    return (
      <>
        {notice}
        <PeopleView
          text={requirements.people_in_frame.text}
          busy={busy}
          onConfirm={() => {
            void confirmPeople();
          }}
        />
      </>
    );
  }
  return (
    <>
      {notice}
      <CaptureView
        requirements={requirements}
        items={views}
        unfinished={unfinished}
        notes={notes}
        preparing={preparing > 0}
        device={device}
        videoRef={videoRef}
        videoOffered={canRecordVideo}
        narrationOffered={canRecordAudio && microphoneAllowed(consents)}
        narrating={narrating}
        online={online}
        canSend={allowSend}
        {...(needsEmptyConfirm ? { noEvidenceText: requirements.no_evidence_notice } : {})}
        noEvidenceConfirmed={emptyConfirmed}
        onNoEvidenceChange={setEmptyConfirmed}
        sending={sending}
        recordingNow={recordingNow}
        keptNote={keptNote}
        accept={limits.allowed_content_types.join(',')}
        onStartCamera={() => {
          void startCamera();
        }}
        onRecord={record}
        onStopRecording={() => {
          recordingRef.current?.stop();
        }}
        onCloseCamera={closeCamera}
        onNarrate={() => {
          void narrate();
        }}
        onStopNarration={() => {
          narrationRecording.current?.stop();
        }}
        onFiles={(files) => {
          takeIn(Array.from(files));
        }}
        onOpen={setOpened}
        onUploadNow={() => {
          void uploadNow();
        }}
        onRetry={(id) => {
          const item = items.find((entry) => entry.id === id);
          if (item !== undefined) void upload(item);
        }}
        onRemove={remove}
        onRemoveUnfinished={(id) => {
          void removeOrphan(id);
        }}
        onSend={() => {
          void send();
        }}
        onWithdraw={() => {
          void withdraw();
        }}
      />
      {shown?.blob === undefined ? null : (
        <FileWindow
          key={shown.id}
          blob={shown.blob}
          label={views.find((entry) => entry.id === shown.id)?.label ?? 'Your file'}
          stage={stageOf(shown, sending)}
          accept={limits.allowed_content_types.join(',')}
          onChange={(blob) => exchange(shown.id, blob)}
          onRemove={() => {
            remove(shown.id);
            setOpened(undefined);
            // the row and its buttons are gone: the place the person was at takes the focus
            document.getElementById('your-files')?.focus();
          }}
          onClose={() => {
            setOpened(undefined);
          }}
        />
      )}
    </>
  );
}

function CaptureEntry() {
  const caseId = useSearchParams().get('case');
  if (caseId === null || !isUuid(caseId))
    return <CaseState state="not_found" pageHeading="Add photos or video" />;
  return <CaptureScreen caseId={caseId} />;
}

export function CapturePage() {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <CaptureEntry />
      </Suspense>
    </Protected>
  );
}

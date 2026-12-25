import { randomUUID } from 'node:crypto';

import { WORKER_ACTOR } from '../diagnosis-actors.js';
import { ADDRESS } from '../home-api.js';
import type { LoadRecorder } from './measure.js';
import type { LoadWorld } from './world.js';

/**
 * The pilot journeys as load scenarios (FIX-PROD-003 Part 1, plan section 4). `homeJob` walks one
 * synthetic home through them in the order a real job has: diagnose, book and match, technician
 * execution, scope change, Digital Twin update. Each step is one real request by the person who may
 * make it, timed under its journey, or a wait for the worker's own work, timed as `worker: ...`.
 * `aiAnalysis` and `statusStream` stand alone. A step that is refused fails its run; nothing retries.
 */
export const JOURNEYS = Object.freeze({
  diagnose: 'diagnose',
  aiAnalysis: 'diagnose, AI double',
  bookMatch: 'book and match',
  execution: 'technician execution',
  scopeChange: 'scope change',
  twin: 'digital twin update',
  stream: 'status stream',
});

const usd = (minor: number) => ({ amount_minor: minor, currency: 'USD' });
/** Test amounts: every scope version must carry a price (FIX-TECH-021). */
const price = (minor: number) => ({
  total: usd(minor),
  lines: [{ kind: 'LABOR', amount: usd(minor) }],
});
const HOUR = 3_600_000;

/** A new synthetic home, readable by its household once the worker has granted it. */
async function newHome(w: LoadWorld): Promise<string> {
  const j = JOURNEYS.diagnose;
  const made = await w.step(j, 'createProperty', 'POST', '/properties', w.owner, {
    household_id: w.diagnosis.householdId,
    address: ADDRESS,
  });
  const propertyId = String(made.data.property_id);
  await w.until(j, 'the household may read the new home', async () => {
    const read = await w.api.call({
      operationId: 'getProperty',
      method: 'GET',
      path: `/api/v1/properties/${propertyId}`,
      principal: w.owner,
    });
    return read.status === 200 ? true : undefined;
  });
  return propertyId;
}

/** Intake to submit, as the homeowner: the questions, the safety check, one upload, the submit. */
async function submittedCase(
  w: LoadWorld,
  journey: string,
  propertyId: string,
): Promise<{ caseId: string; version: number }> {
  const D = '/diagnostics';
  const made = await w.step(journey, 'createDiagnosticCase', 'POST', D, w.owner, {
    property_id: propertyId,
  });
  const caseId = String(made.data.diagnostic_case_id);
  let version = Number(made.data.version);
  const questions = await w.step(
    journey,
    'getIntakeQuestions',
    'GET',
    `${D}/${caseId}/intake-questions`,
    w.owner,
  );
  for (const { question_key } of questions.data.questions as { question_key: string }[]) {
    const answered = await w.step(
      journey,
      'recordIntakeAnswer',
      'POST',
      `${D}/${caseId}/intake-answers`,
      w.owner,
      { expected_version: version, question_key, answer: 'no' },
    );
    version = Number(answered.data.version);
  }
  await w.step(journey, 'checkCaseSafety', 'POST', `${D}/${caseId}/safety-check`, w.owner);
  const asked = await w.step(
    journey,
    'requestMediaUpload',
    'POST',
    `${D}/${caseId}/media/upload-requests`,
    w.owner,
    { content_type: 'video/mp4', size_bytes: 500, purpose: 'diagnostic_original' },
  );
  const assetId = String(asked.data.asset_id);
  // the storage double: the phone's own upload
  w.api.diagnosis.store.put(`diagnostics/${caseId}/original/${assetId}`, {
    contentType: 'video/mp4',
    sizeBytes: 500,
  });
  await w.step(
    journey,
    'confirmMediaUpload',
    'POST',
    `${D}/${caseId}/media/${assetId}/confirm`,
    w.owner,
  );
  const read = await w.step(journey, 'getDiagnosticCase', 'GET', `${D}/${caseId}`, w.owner);
  const sent = await w.step(
    journey,
    'submitDiagnosticCase',
    'POST',
    `${D}/${caseId}/submit`,
    w.owner,
    { expected_version: read.data.version },
  );
  return { caseId, version: Number(sent.data.version) };
}

/** What the media pipeline leaves on a verified upload, then the first worker command. */
async function mediaProcessed(w: LoadWorld, caseId: string, version: number): Promise<number> {
  await w.sql(
    "UPDATE diagnosis.media_assets SET processing_status = 'PROCESSED' WHERE owner_entity_id = $1",
    [caseId],
  );
  const started = await w.inTx((tx) =>
    w.api.diagnosis.application.commands.startMediaProcessing(tx, {
      actor: WORKER_ACTOR,
      operationId: randomUUID(),
      caseId,
      expectedVersion: version,
    }),
  );
  return started.data.version;
}

/** Diagnose as the pilot has it today: the case is held for a person, who writes the result. */
async function diagnose(w: LoadWorld, propertyId: string): Promise<string> {
  const j = JOURNEYS.diagnose;
  const M = '/manage';
  const { caseId, version } = await submittedCase(w, j, propertyId);
  const held = await mediaProcessed(w, caseId, version);
  const routed = await w.step(
    j,
    'routeHeldCaseToReview',
    'POST',
    `${M}/diagnostics/${caseId}/route-to-review`,
    w.reviewer,
    { expected_version: held },
  );
  const review = `${M}/diagnostic-reviews/${String(routed.data.review_id)}`;
  const started = await w.step(j, 'startHumanReview', 'POST', `${review}/start`, w.reviewer, {
    expected_version: routed.data.version,
  });
  await w.step(
    j,
    'concludeHeldCaseWithResult',
    'POST',
    `${review}/conclude-with-result`,
    w.reviewer,
    {
      expected_version: Number(started.data.case_version),
      recommendation_code: 'TEST_INSPECT_BLOWER',
      scope_content: { summary: 'Load fixture result.' },
      trade_code: 'PLUMBING',
    },
  );
  await w.step(j, 'getPreliminaryResult', 'GET', `/diagnostics/${caseId}/result`, w.owner);
  return caseId;
}

interface Visit {
  readonly technicianId: string;
  readonly workOrderId: string;
  version: number;
}

async function bookAndMatch(
  w: LoadWorld,
  propertyId: string,
  caseId: string,
  iteration: number,
): Promise<Visit> {
  const j = JOURNEYS.bookMatch;
  const offer = await w.step(
    j,
    'getBookingOffer',
    'GET',
    `/booking/offer?property_id=${propertyId}&diagnostic_case_id=${caseId}`,
    w.owner,
  );
  const blocks =
    (
      offer.data.booking_offer as {
        allowed_windows: { starts_at: string; ends_at: string }[];
      } | null
    )?.allowed_windows ?? [];
  const window = blocks[iteration % Math.max(blocks.length, 1)];
  if (window === undefined) throw new Error(`${j}: no offered visit block`);
  const booked = await w.step(j, 'createServiceRequest', 'POST', '/service-requests', w.owner, {
    property_id: propertyId,
    diagnostic_case_id: caseId,
    trade_code: 'PLUMBING',
    urgency: 'STANDARD',
    availability_windows: [{ starts_at: window.starts_at, ends_at: window.ends_at }],
  });
  const requestId = (booked.data.request as { id: string }).id;
  // staff match in Production: the worker's own matching is refused there (FIX-FUL-009 D-2)
  const staff = `/manage/service-requests/${requestId}`;
  await w.step(j, 'startMatching', 'POST', `${staff}/start-matching`, w.agent);
  await w.step(j, 'generateMatchCandidates', 'POST', `${staff}/generate-candidates`, w.agent);
  const offered = await w.step(j, 'offerJob', 'POST', `${staff}/offer`, w.agent);
  const offerId = (offered.data.offer as { id: string }).id;
  const [row] = await w.sql<{ technician_id: string }>(
    'SELECT technician_id FROM fulfillment.job_offers WHERE id = $1',
    [offerId],
  );
  const technicianId = row?.technician_id ?? '';
  const t = w.technician(technicianId);
  await w.step(j, 'acceptJobOffer', 'POST', `/technician/job-offers/${offerId}/accept`, t);
  const scheduled = await w.step(
    j,
    'scheduleAppointment',
    'POST',
    `/technician/service-requests/${requestId}/appointment`,
    t,
    {
      starts_at: window.starts_at,
      ends_at: new Date(Date.parse(window.starts_at) + 2 * HOUR).toISOString(),
    },
  );
  const visit = `/technician/appointments/${(scheduled.data.appointment as { id: string }).id}`;
  await w.step(j, 'markTechnicianEnRoute', 'POST', `${visit}/en-route`, t);
  await w.step(j, 'markTechnicianArrived', 'POST', `${visit}/arrived`, t);
  const order = await w.until(j, 'the work order of the assignment', async () => {
    const [made] = await w.sql<{ id: string; version: number }>(
      'SELECT id, version FROM service.work_orders WHERE service_request_id = $1',
      [requestId],
    );
    return made;
  });
  return { technicianId, workOrderId: order.id, version: order.version };
}

/** A technician command on the visit's work order, carrying and advancing its version. */
async function work(
  w: LoadWorld,
  journey: string,
  visit: Visit,
  operationId: string,
  suffix: string,
  body: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const done = await w.step(
    journey,
    operationId,
    'POST',
    `/technician/work-orders/${visit.workOrderId}${suffix}`,
    w.technician(visit.technicianId),
    { expected_version: visit.version, ...body },
  );
  visit.version = (done.data.work_order as { version: number }).version;
  return done.data;
}

async function startWork(w: LoadWorld, visit: Visit): Promise<string> {
  const j = JOURNEYS.execution;
  await work(w, j, visit, 'acceptWorkOrder', '/accept');
  await work(w, j, visit, 'recordTechnicianFinding', '/findings', {
    description: 'Load fixture finding.',
    observed_at: new Date().toISOString(),
  });
  const confirmed = await work(w, j, visit, 'confirmScopeV2', '/scope/confirm/v2', {
    work_description: 'Load fixture scope.',
    price: price(12_550),
  });
  await work(w, j, visit, 'startWork', '/start');
  return (confirmed.scope_version as { id: string }).id;
}

/** The technician proposes a changed scope and the homeowner approves it. */
async function changeScope(w: LoadWorld, visit: Visit): Promise<string> {
  const j = JOURNEYS.scopeChange;
  const asked = await work(w, j, visit, 'requestScopeChangeV2', '/scope-changes/v2', {
    work_description: 'Load fixture changed scope.',
    price: price(15_050),
  });
  const change = asked.scope_change as { id: string; version: number };
  const proposed = (asked.scope_version as { id: string }).id;
  const order = `/work-orders/${visit.workOrderId}`;
  await w.step(j, 'getCustomerApprovalStatus', 'GET', `${order}/approval-status`, w.owner);
  const approved = await w.step(
    j,
    'approveScopeChange',
    'POST',
    `${order}/scope-changes/${change.id}/approve`,
    w.owner,
    { expected_version: change.version, proposed_scope_version_id: proposed },
  );
  visit.version = (approved.data.work_order as { version: number }).version;
  return proposed;
}

async function completeWork(w: LoadWorld, visit: Visit, scopeVersionId: string): Promise<void> {
  const j = JOURNEYS.execution;
  const t = w.technician(visit.technicianId);
  const base = `/technician/work-orders/${visit.workOrderId}`;
  await work(w, j, visit, 'recordWorkTask', '/tasks', {
    scope_version_id: scopeVersionId,
    description: 'Load fixture task.',
    completed_at: new Date().toISOString(),
  });
  await work(w, j, visit, 'recordInstalledPart', '/parts', {
    description: 'Load fixture part',
    quantity: 1,
    installed_at: new Date().toISOString(),
  });
  const asked = await w.step(j, 'requestCompletionEvidenceUpload', 'POST', `${base}/evidence`, t, {
    evidence_kind: 'AFTER',
    content_type: 'image/jpeg',
    size_bytes: 10,
  });
  const evidenceId = (asked.data.evidence as { id: string }).id;
  w.store.put(`work-orders/${visit.workOrderId}/after/${evidenceId}`, {
    contentType: 'image/jpeg',
    sizeBytes: 10,
  });
  await w.step(j, 'attachCompletionEvidence', 'POST', `${base}/evidence/${evidenceId}/attach`, t);
  const ready = await w.step(j, 'getCompletionEvidence', 'GET', `${base}/evidence`, t);
  visit.version = Number(ready.data.work_order_version);
  await work(w, j, visit, 'completeWork', '/complete');
}

/** The completed job reaches the home's own record through the worker, and the homeowner reads it. */
async function twinUpdated(w: LoadWorld, propertyId: string, visit: Visit): Promise<void> {
  const j = JOURNEYS.twin;
  await w.until(j, 'the completed job in the home record', async () => {
    const [row] = await w.sql<{ parts: number }>(
      `SELECT (SELECT count(*)::int FROM home.installed_part_projections p
                WHERE p.work_order_id = e.work_order_id) AS parts
         FROM home.service_history_entries e WHERE e.work_order_id = $1`,
      [visit.workOrderId],
    );
    return row !== undefined && row.parts > 0 ? true : undefined;
  });
  const history = await w.step(
    j,
    'listServiceHistory',
    'GET',
    `/properties/${propertyId}/service-history`,
    w.owner,
  );
  const entries = history.data.entries as { work_order_id: string }[];
  if (!entries.some((entry) => entry.work_order_id === visit.workOrderId))
    throw new Error(`${j}: the homeowner does not see the completed job`);
}

/** One home, from the first question to the taught home record. */
export async function homeJob(w: LoadWorld, iteration: number): Promise<void> {
  const propertyId = await newHome(w);
  const caseId = await diagnose(w, propertyId);
  const visit = await bookAndMatch(w, propertyId, caseId, iteration);
  await startWork(w, visit);
  const scopeVersionId = await changeScope(w, visit);
  await completeWork(w, visit, scopeVersionId);
  await twinUpdated(w, propertyId, visit);
}

/**
 * The AI path over a stand-in `allow` and a scripted analysis: the same application commands the AI
 * worker runs. No model is called and no recommendation reaches a homeowner (that code list is open).
 */
export async function aiAnalysis(w: LoadWorld): Promise<void> {
  const j = JOURNEYS.aiAnalysis;
  const { caseId, version } = await submittedCase(w, j, w.diagnosis.propertyId);
  const c = w.api.diagnosis.application.commands;
  const processing = await mediaProcessed(w, caseId, version);
  const base = () => ({ actor: WORKER_ACTOR, operationId: randomUUID(), caseId });
  const plan = () =>
    w.api.diagnosis.application.queries.getOrchestrationPlan({ actor: WORKER_ACTOR, caseId });
  await w.api.diagnosis.consent.readMediaConsent((await plan()).owner_user_id);
  await w.step(j, 'getAnalysisStatus', 'GET', `/diagnostics/${caseId}/analysis-status`, w.owner);
  await w.inTx((tx) => c.startAnalysis(tx, { ...base(), expectedVersion: processing }));
  const current = await plan();
  const v = w.versions;
  await w.inTx((tx) =>
    c.recordAIAnalysis(tx, {
      ...base(),
      expectedVersion: current.version,
      analysis: {
        kind: 'output',
        output: {
          outcome: 'RESULT_READY',
          providerKey: v.providerKey,
          modelVersionId: v.modelVersionId,
          promptVersionId: v.promptVersionId,
          ruleVersionId: v.ruleVersionId,
          inputReferences: current.evidence.media.map((m) => ({
            kind: 'media_asset',
            id: m.asset_id,
          })),
          propertyContextVersion: current.property_context_version,
          confidence: 0.8,
        },
      },
    }),
  );
  const after = await w.step(
    j,
    'getAnalysisStatus',
    'GET',
    `/diagnostics/${caseId}/analysis-status`,
    w.owner,
  );
  if (after.data.status !== 'PRELIMINARY_RESULT_READY')
    throw new Error(`${j}: the analysis ended in ${String(after.data.status)}`);
}

/** The first `count` events of an open stream, or a failure after five seconds. */
function streamEvents(body: ReadableStream<Uint8Array>): (count: number) => Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  return async (count) => {
    const deadline = Date.now() + 5_000;
    while ((text.match(/^event: /gm) ?? []).length < count) {
      const left = deadline - Date.now();
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${JOURNEYS.stream}: no event ${String(count)} within 5 s`));
        }, left);
      });
      try {
        const { done, value } = await Promise.race([reader.read(), late]);
        if (done) throw new Error(`${JOURNEYS.stream}: the stream ended early`);
        text += decoder.decode(value, { stream: true });
      } finally {
        clearTimeout(timer);
      }
    }
  };
}

/** A case is watched over the server-sent event stream while another request changes it. */
export async function statusStream(w: LoadWorld, recorder: LoadRecorder): Promise<void> {
  const j = JOURNEYS.stream;
  const made = await w.step(j, 'createOpsCase', 'POST', '/manage/ops/cases', w.agent, {
    case_kind: 'DISPATCH',
    subject_type: 'SERVICE_REQUEST',
    subject_id: randomUUID(),
  });
  const { id, version } = made.data.case as { id: string; version: number };
  const controller = new AbortController();
  try {
    const seen = await recorder.time(j, 'stream: open to first event', async () => {
      const response = await fetch(`${w.api.base}/api/v1/manage/ops/cases/${id}/events`, {
        headers: { accept: 'text/event-stream', authorization: `Bearer ${w.agent.token}` },
        signal: controller.signal,
      });
      if (response.status !== 200 || response.body === null)
        throw new Error(`${j}: the stream answered ${String(response.status)}`);
      const read = streamEvents(response.body);
      await read(1);
      return read;
    });
    await recorder.time(j, 'stream: change to notice', async () => {
      await w.step(j, 'addOpsCaseNote', 'POST', `/manage/ops/cases/${id}/notes`, w.agent, {
        body_text: 'Load fixture note.',
        expected_version: version,
      });
      await seen(2);
    });
  } finally {
    controller.abort();
  }
}

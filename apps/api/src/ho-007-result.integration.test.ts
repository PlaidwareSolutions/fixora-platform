import { randomUUID } from 'node:crypto';

import { createLogger } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  ALLOW_CHECK,
  DENY_CHECK,
  type DiagnosisActors,
  UNRESOLVED_POLICY,
  addProcessedMedia,
  mediaProcessingCase,
  otherHouseholdProperty,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';

/**
 * FIX-HO-007 (A-45, A-46) over HTTP, the real pipeline, PostgreSQL and the real `Authorizer`: the
 * household reads the governed words with the result; a stranger and another household read
 * nothing (404, the same as an unknown case); a stopped case is never served a result, whatever
 * else is stored; a read writes nothing; no wording or reviewer prose reaches a log line.
 */
const D = '/api/v1/diagnostics';
const M = '/api/v1/manage';
const PROSE = 'needle-reviewer-prose-about-the-blower';

describe('FIX-HO-007: the result and the stop over HTTP', () => {
  let api: IdentityApi | undefined;
  let fixtures: DiagnosisActors | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const f = (): DiagnosisActors => {
    if (fixtures === undefined) throw new Error('fixtures not set up');
    return fixtures;
  };
  const who = (kind: 'owner' | 'member' | 'stranger' | 'reviewer'): Principal => {
    const principal = f().actors[kind].principal;
    if (principal === undefined) throw new Error(`no ${kind}`);
    return principal;
  };

  beforeAll(async () => {
    api = await startIdentityApi({});
    fixtures = await setUpDiagnosisActors(a());
  });
  afterAll(async () => {
    await api?.close();
  });

  const result = (caseId: string, principal?: Principal) =>
    a().call({
      operationId: 'getPreliminaryResult',
      method: 'GET',
      path: `${D}/${caseId}/result`,
      ...(principal === undefined ? {} : { principal }),
    });
  const status = (caseId: string, principal: Principal) =>
    a().call({
      operationId: 'getAnalysisStatus',
      method: 'GET',
      path: `${D}/${caseId}/analysis-status`,
      principal,
    });
  const post = (operationId: string, path: string, principal: Principal, body: unknown) =>
    a().call({ operationId, method: 'POST', path, principal, body });

  /** A held case routed, reviewed and either concluded with a result or closed with guidance. */
  async function reviewed(end: 'result' | 'close') {
    const held = await mediaProcessingCase(a(), f(), UNRESOLVED_POLICY());
    await addProcessedMedia(a(), held.caseId);
    const reviewer = who('reviewer');
    const routed = await post(
      'routeHeldCaseToReview',
      `${M}/diagnostics/${held.caseId}/route-to-review`,
      reviewer,
      { expected_version: held.version },
    );
    const reviewId = String(routed.data.review_id);
    const started = await post(
      'startHumanReview',
      `${M}/diagnostic-reviews/${reviewId}/start`,
      reviewer,
      { expected_version: routed.data.version },
    );
    const version = Number(started.data.case_version);
    const done =
      end === 'result'
        ? await post(
            'concludeHeldCaseWithResult',
            `${M}/diagnostic-reviews/${reviewId}/conclude-with-result`,
            reviewer,
            {
              expected_version: version,
              recommendation_code: 'TEST_INSPECT_BLOWER',
              scope_content: { summary: PROSE },
            },
          )
        : await post(
            'closeWithSafetyGuidance',
            `${M}/diagnostic-reviews/${reviewId}/close-with-safety-guidance`,
            reviewer,
            { expected_version: version, guidance_id: 'TEST_GUIDANCE', guidance_version: 1 },
          );
    expect(done.status).toBe(200);
    return { caseId: held.caseId, reviewId };
  }

  const counts = async (): Promise<Record<string, number>> => {
    const out: Record<string, number> = {};
    for (const name of [
      'platform.audit_events',
      'platform.outbox_events',
      'diagnosis.safety_checks',
      'diagnosis.case_operations',
      'diagnosis.recommendations',
      'diagnosis.human_reviews',
    ]) {
      const [row] = await a().admin.rows<{ n: string }>(`SELECT count(*)::text AS n FROM ${name}`);
      out[name] = Number(row?.n ?? '0');
    }
    return out;
  };

  test('AC-01, AC-05: the household reads the governed words; a stranger and another household get the answer for an unknown case; a read writes nothing', async () => {
    const c = await reviewed('result');
    const other = await otherHouseholdProperty(a());
    const before = await counts();
    const owner = await result(c.caseId, who('owner'));
    const member = await result(c.caseId, who('member'));
    expect([owner.status, member.status]).toEqual([200, 200]);
    expect(member.data).toEqual(owner.data);
    expect(owner.data).toMatchObject({
      label: 'PRELIMINARY',
      technician_confirmed: false,
      status: 'CUSTOMER_DECISION',
      recommendations: [{ source_type: 'HUMAN_REVIEWED', confidence: null }],
    });
    const presentation = owner.data.presentation as Record<string, unknown>;
    expect(presentation.release_status).toBe('NOT_FOR_RELEASE');
    expect(String(presentation.safety_instruction)).toMatch(
      /^If something feels unsafe.* \(Placeholder\)$/,
    );
    expect(presentation.reviewed_notice).toBe('A person on our team reviewed this result.');
    // the raw code is not the words the household reads
    const recs = owner.data.recommendations as { text: string; recommendation_code: string }[];
    expect(recs[0]?.text).toMatch(/^We have a result for this case\./);

    const stranger = await result(c.caseId, who('stranger'));
    const otherHousehold = await result(c.caseId, other.principal);
    const unknown = await result(randomUUID(), who('stranger'));
    for (const denied of [stranger, otherHousehold]) {
      expect([denied.status, denied.code]).toEqual([404, 'DIAGNOSIS_CASE_NOT_FOUND']);
      expect(denied.data).toEqual(unknown.data);
    }
    expect((await result(c.caseId)).status).toBe(401);
    expect(await counts()).toEqual(before);
  });

  test('AC-02: a case closed with safety guidance is the stop, and the result read refuses it', async () => {
    const c = await reviewed('close');
    const read = await result(c.caseId, who('owner'));
    expect([read.status, read.code]).toEqual([409, 'DIAGNOSIS_RESULT_NOT_READY']);
    const state = await status(c.caseId, who('owner'));
    expect(state.data).toMatchObject({ step: 'STOPPED', status: 'CLOSED' });
    expect(String(state.data.safety_notice)).toMatch(
      /^We cannot continue an online assessment for this problem\./,
    );
    // the refusal carries no wording of a result
    expect(JSON.stringify(read.data)).not.toMatch(/placeholder|unsafe|presentation/i);
  });

  test('A-46: a result whose case later holds a stop is refused, and the status agrees', async () => {
    const c = await reviewed('result');
    expect((await result(c.caseId, who('owner'))).status).toBe(200);
    await a().admin.rows(
      `INSERT INTO diagnosis.safety_checks
         (diagnostic_case_id, operation_id, policy_name, policy_version, decision_id, outcome, allows_result, reason_codes)
       VALUES ($1, $2, 'diagnosis.safety-check', 9, $3, 'deny', false, ARRAY['TEST_REASON'])`,
      [c.caseId, randomUUID(), randomUUID()],
    );
    const refused = await result(c.caseId, who('owner'));
    expect([refused.status, refused.code]).toEqual([409, 'DIAGNOSIS_RESULT_NOT_READY']);
    expect((await status(c.caseId, who('owner'))).data).toMatchObject({ step: 'STOPPED' });
  });

  test('a case still in processing or review answers not ready, as a normal state', async () => {
    const held = await mediaProcessingCase(a(), f(), ALLOW_CHECK);
    const read = await result(held.caseId, who('owner'));
    expect([read.status, read.code]).toEqual([409, 'DIAGNOSIS_RESULT_NOT_READY']);
    const denied = await mediaProcessingCase(a(), f(), DENY_CHECK);
    expect((await result(denied.caseId, who('owner'))).status).toBe(409);
  });

  test('no wording, reviewer prose or recommendation code reaches a log line (positive control through the real logger)', async () => {
    const c = await reviewed('result');
    const read = await result(c.caseId, who('owner'));
    expect(read.status).toBe(200);
    const logged = JSON.stringify(a().sink.records);
    expect(logged.length).toBeGreaterThan(0);
    const values = [
      PROSE,
      '(Placeholder)',
      'TEST_INSPECT_BLOWER',
      (read.data.presentation as { safety_instruction: string }).safety_instruction,
    ];
    for (const value of values) {
      expect(logged, `a log line contains ${value.slice(0, 24)}`).not.toContain(value);
    }
    const line = a()
      .sink.records.filter((r) => r.message === 'api request')
      .find((l) => l.operation_id === 'getPreliminaryResult');
    expect(line).toMatchObject({ status: 200 });
    const probe = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: a().sink,
      level: 'debug',
    });
    for (const value of [PROSE, '(Placeholder)']) probe.info('positive control', { detail: value });
    const afterProbe = JSON.stringify(a().sink.records);
    expect(afterProbe).toContain(PROSE);
    expect(afterProbe).toContain('(Placeholder)');
  });
});

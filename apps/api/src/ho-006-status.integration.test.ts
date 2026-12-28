import { randomUUID } from 'node:crypto';

import { createLogger } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  ALLOW_CHECK,
  DENY_CHECK,
  type DiagnosisActors,
  UNRESOLVED_POLICY,
  mediaProcessingCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';

/**
 * FIX-HO-006 (A-32, A-33) over HTTP, the real pipeline, PostgreSQL and the real `Authorizer`: the
 * status read is read-only, content-free and invisible to a stranger; the open-case list is scoped
 * by the property's permission; and no wording, answer or case content reaches a log line.
 */
const D = '/api/v1/diagnostics';
const ANSWER = 'needle-intake-answer-leaking-pipe';

describe('FIX-HO-006: the status and the open cases over HTTP', () => {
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

  const read = (caseId: string, principal?: Principal) =>
    a().call({
      operationId: 'getAnalysisStatus',
      method: 'GET',
      path: `${D}/${caseId}/analysis-status`,
      ...(principal === undefined ? {} : { principal }),
    });
  const counts = async (): Promise<Record<string, number>> => {
    const out: Record<string, number> = {};
    for (const name of [
      'platform.audit_events',
      'platform.outbox_events',
      'diagnosis.safety_checks',
      'diagnosis.case_operations',
      'diagnosis.diagnostic_cases',
      'diagnosis.human_reviews',
    ]) {
      const [row] = await a().admin.rows<{ n: string }>(`SELECT count(*)::text AS n FROM ${name}`);
      out[name] = Number(row?.n ?? '0');
    }
    return out;
  };

  test('the read answers the household, hides the case from a stranger, and writes nothing', async () => {
    const held = await mediaProcessingCase(a(), f(), UNRESOLVED_POLICY());
    const before = await counts();
    const owner = await read(held.caseId, who('owner'));
    const member = await read(held.caseId, who('member'));
    expect([owner.status, member.status]).toEqual([200, 200]);
    expect(owner.data).toMatchObject({ step: 'PROCESSING', status: 'MEDIA_PROCESSING' });
    expect(member.data).toEqual(owner.data);
    const stranger = await read(held.caseId, who('stranger'));
    const unknown = await read(randomUUID(), who('stranger'));
    const anonymous = await read(held.caseId);
    expect([stranger.status, stranger.code]).toEqual([404, 'DIAGNOSIS_CASE_NOT_FOUND']);
    expect([unknown.status, unknown.code]).toEqual([404, 'DIAGNOSIS_CASE_NOT_FOUND']);
    expect(anonymous.status).toBe(401);
    // a stranger's answer for a real case is the answer for an unknown one
    expect(stranger.data).toEqual(unknown.data);
    // a read is a read: no audit row, no event, no check, no operation, no new case or review
    expect(await counts()).toEqual(before);
  });

  test('the read returns the contract fields and no content', async () => {
    const held = await mediaProcessingCase(a(), f(), DENY_CHECK);
    const answer = await read(held.caseId, who('owner'));
    expect(Object.keys(answer.data).sort()).toEqual(
      [
        'diagnostic_case_id',
        'latest_analysis_outcome',
        'notice',
        'release_status',
        'review_status',
        'safety_notice',
        'status',
        'step',
        'stuck',
        'stuck_notice',
        'turnaround_notice',
        'version',
        'wording_set_id',
        'wording_version',
      ].sort(),
    );
    expect(answer.data).toMatchObject({ step: 'STOPPED', stuck: false, turnaround_notice: null });
    // the step's sentence carries the draft mark, so the notice beside it does not repeat it
    expect(String(answer.data.safety_notice)).toMatch(
      /^We cannot continue an online assessment for this problem\./,
    );
    expect(String(answer.data.safety_notice)).not.toContain('(Placeholder)');
    expect((answer.data.notice as { text: string }).text).toMatch(/ \(Placeholder\)$/);
    // the household's own answers, the policy name and the reasons are not in it
    expect(JSON.stringify(answer.data)).not.toMatch(/diagnosis\.safety-check|TEST_REASON|reason/);
  });

  test('the list is scoped by the permission on the property and holds only open cases', async () => {
    const list = (principal: Principal | undefined, query: string) =>
      a().call({
        operationId: 'listDiagnosticCases',
        method: 'GET',
        path: `${D}${query}`,
        ...(principal === undefined ? {} : { principal }),
      });
    const mine = await mediaProcessingCase(a(), f(), ALLOW_CHECK);
    const query = `?property_id=${f().propertyId}`;
    const owner = await list(who('owner'), query);
    const member = await list(who('member'), query);
    expect([owner.status, member.status]).toEqual([200, 200]);
    const ids = (owner.data.cases as { diagnostic_case_id: string }[]).map(
      (c) => c.diagnostic_case_id,
    );
    expect(ids).toContain(mine.caseId);
    expect(member.data).toEqual(owner.data);
    // someone with no right to the property is refused, and a missing or bad id is a bad request
    expect((await list(who('stranger'), query)).status).toBe(403);
    expect((await list(who('reviewer'), query)).status).toBe(403);
    expect((await list(undefined, query)).status).toBe(401);
    expect((await list(who('owner'), '')).status).toBe(400);
    expect((await list(who('owner'), '?property_id=nope')).status).toBe(400);
    // cancel the case: it leaves the list
    await a().admin.rows(
      "UPDATE diagnosis.diagnostic_cases SET status = 'CANCELLED' WHERE id = $1",
      [mine.caseId],
    );
    const after = await list(who('owner'), query);
    expect(
      (after.data.cases as { diagnostic_case_id: string }[]).map((c) => c.diagnostic_case_id),
    ).not.toContain(mine.caseId);
  });

  test('a log line carries no wording, answer or case content (positive control through the real logger)', async () => {
    const owner = who('owner');
    const made = await a().call({
      operationId: 'createDiagnosticCase',
      method: 'POST',
      path: D,
      principal: owner,
      body: { property_id: f().propertyId },
    });
    const caseId = String(made.data.diagnostic_case_id);
    await a().call({
      operationId: 'recordIntakeAnswer',
      method: 'POST',
      path: `${D}/${caseId}/intake-answers`,
      principal: owner,
      body: { expected_version: made.data.version, question_key: 'room', answer: ANSWER },
    });
    const answer = await read(caseId, owner);
    expect(answer.status).toBe(200);
    const wording = [
      (answer.data.safety_notice as string | null) ?? '',
      (answer.data.notice as { title: string }).title,
    ];
    const logged = JSON.stringify(a().sink.records);
    expect(logged.length).toBeGreaterThan(0);
    for (const value of [ANSWER, '(Placeholder)', ...wording.filter((w) => w !== '')]) {
      expect(logged, `a log line contains ${value.slice(0, 24)}`).not.toContain(value);
    }
    // the line for this read names the operation and the status, nothing about the case's state
    const line = a()
      .sink.records.filter((r) => r.message === 'api request')
      .find((l) => l.operation_id === 'getAnalysisStatus');
    expect(line).toMatchObject({ status: 200 });
    // positive control: the same values sent through the real logger are found by the same scan
    const probe = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: a().sink,
      level: 'debug',
    });
    for (const value of [ANSWER, '(Placeholder)'])
      probe.info('positive control', { detail: value });
    const afterProbe = JSON.stringify(a().sink.records);
    expect(afterProbe).toContain(ANSWER);
    expect(afterProbe).toContain('(Placeholder)');
  });
});

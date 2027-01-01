import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ACTOR_OPERATION,
  EXTRA_MUTATIONS,
  StaffCallError,
  TOKEN_ENVIRONMENT_VARIABLE,
  TOKEN_VARIABLE,
  checkSessionEnvironment,
  main,
  apiOrigin,
  auditRecord,
  buildRequest,
  checkToken,
  defaultAuditFile,
  fillPath,
  isAllowed,
  loadOperations,
  parseBody,
  parsePairs,
  readAnswer,
  runCall,
  selectOperation,
} from './staff-call.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'staff-call.mjs');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SESSION = 'canary-session-value-0123456789';
const ACTOR = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';

const code = (run) => {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof StaffCallError, String(error));
    return error.code;
  }
  return 'NO_ERROR';
};

/** A repository root with a three-operation contract and a Staging edge file. */
function fixtureRoot(operations) {
  const root = mkdtempSync(join(tmpdir(), 'staff-call-'));
  mkdirSync(join(root, 'contracts/generated/api'), { recursive: true });
  mkdirSync(join(root, 'deploy/cloudflare'), { recursive: true });
  writeFileSync(
    join(root, 'contracts/generated/api/operations.json'),
    JSON.stringify({
      operations: operations ?? [
        op('getCurrentUserContext', 'GET', '/api/v1/me'),
        op('approveTechnician', 'POST', '/api/v1/manage/technicians/{technicianId}/approve', true),
        op('listHeldCases', 'GET', '/api/v1/manage/diagnostics/held'),
        op('createProperty', 'POST', '/api/v1/properties', true),
        op('failNotificationForDrill', 'POST', '/api/v1/manage/notifications/delivery-drill', true),
      ],
    }),
  );
  writeFileSync(
    join(root, 'deploy/cloudflare/staging.json'),
    JSON.stringify({ hosts: { 'fixora-api': 'api.staging.example.test' } }),
  );
  return root;
}

function op(operationId, method, path, idempotent = false, extra = {}) {
  return {
    operationId,
    method,
    path,
    security: ['bearerAuth'],
    idempotent,
    stream: false,
    ...extra,
  };
}

/** Effects for `runCall`: a scripted API, a counter for identifiers, captured output and records. */
function harness({ answers, token = SESSION, confirm = true, auditFails = [] } = {}) {
  const calls = [];
  const lines = [];
  const records = [];
  const order = [];
  const slept = [];
  let clock = 1_700_000_000_000;
  let n = 0;
  const queue = [...(answers ?? [])];
  return {
    calls,
    lines,
    records,
    order,
    slept,
    deps: {
      fetch: async (url, init) => {
        calls.push({ url, init });
        order.push(`fetch:${init.method}`);
        const next = queue.shift();
        if (next === undefined || next === 'throw') throw new Error(`network down ${SESSION}`);
        return { status: next.status, text: async () => JSON.stringify(next.body) };
      },
      uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
      now: () => clock,
      sleep: async (ms) => {
        slept.push(ms);
        clock += ms;
      },
      print: (line) => lines.push(line),
      audit: (record) => {
        order.push(`audit:${record.phase}`);
        if (auditFails.includes(record.phase)) throw new Error(`disk full ${SESSION}`);
        records.push(record);
      },
      confirm: async () => confirm,
      readToken: async () => token,
    },
  };
}

const ME = { status: 200, body: { data: { registered: true, user_id: ACTOR }, meta: {} } };

describe('what the script may call', () => {
  const operations = loadOperations(ROOT);

  test('every operation under /api/v1/manage/ is allowed, and the actor read exists', () => {
    const manage = [...operations.values()].filter((o) => o.path.startsWith('/api/v1/manage/'));
    assert.ok(manage.length >= 50);
    // FIX-RISK-014 D-8: the policy preview is a POST that takes no idempotency key, and the script
    // sends no mutation without one, so it stays off the script (a Management screen reads it).
    // FIX-ID-009 (adopted under the owner's standing rule of 2026-11-30; the owner may reopen): the
    // email lookup and the contact reveal are non-idempotent POSTs, not callable through the generic
    // script: a reason or an email address is a body the script would hash (G-ID-009-2)
    // FIX-MGMT-013 D-4: the audit reveal is a non-idempotent POST with a reason, as the contact reveal
    // FIX-OPSW-003 D-1: the operational search is a non-idempotent POST whose body is the search text,
    // as the email lookup (the `/ops/search` screen is its path)
    // FIX-COM-002 Part 11: the payee onboarding start is a non-idempotent POST with a reason whose
    // answer carries the provider's hosted onboarding address (never stored); a Management call
    // G-COM-002-9: settling a customer record calls the provider itself and takes no idempotency key
    const CLOSED = new Set([
      'startPayeeOnboarding',
      'renewPayeeOnboardingAddress',
      'recoverCustomerRecord',
      'recoverPayeeAccount',
      'previewPolicy',
      'findUsersByEmail',
      'revealUserContactDetails',
      'revealAuditEvent',
      'searchOperationalEntities',
      // FIX-OPSW-014: a status stream is not a call with one answer; the script reads none
      'streamOpsQueueEvents',
      'streamOpsCaseEvents',
    ]);
    for (const operation of manage) {
      const expected = !CLOSED.has(operation.operationId);
      assert.equal(isAllowed(operation), expected, operation.operationId);
    }
    assert.equal(operations.get(ACTOR_OPERATION)?.path, '/api/v1/me');
  });

  test('OD-W6-08: the runbook names every payment and payout command, the refused ones as well', () => {
    const runbook = readFileSync(join(ROOT, 'docs/runbooks/staff-script.md'), 'utf8');
    const section = runbook.split('\n## Payments and payouts\n')[1]?.split('\n## ')[0] ?? '';
    const [table, refused = ''] = section.split('**The script refuses');
    const money = [...operations.values()].filter((o) =>
      /^\/api\/v1\/manage\/(payments|payouts|payees|reconciliation-items)\b/.test(o.path),
    );
    assert.ok(money.length >= 25);
    for (const operation of money) {
      const where = isAllowed(operation) ? table : refused;
      assert.ok(where.includes(`\`${operation.operationId}\``), operation.operationId);
    }
  });

  test('FIX-SUP-006: staff can create trades and skills, list them and revise a reviewed technician skills; the technician self availability write is not a script operation', () => {
    for (const [operationId, method, path] of [
      ['listTradesWithSkills', 'GET', '/api/v1/manage/trades'],
      ['createTrade', 'POST', '/api/v1/manage/trades'],
      ['createSkill', 'POST', '/api/v1/manage/trades/{tradeId}/skills'],
      ['reviseTechnicianSkills', 'POST', '/api/v1/manage/technicians/{technicianId}/skills'],
    ]) {
      const operation = selectOperation(operations, operationId);
      assert.deepEqual([operation.method, operation.path], [method, path], operationId);
      if (method === 'POST') assert.equal(operation.idempotent, true, operationId);
    }
    // the technician saves their own availability on the Availability page, never through the script
    assert.equal(
      code(() => selectOperation(operations, 'setMyAvailability')),
      'STAFF_OPERATION_NOT_ALLOWED',
    );
  });

  test('G-TECH-009-1: staff list the rejection paths awaiting confirmation and confirm one, with no change to this script', () => {
    for (const [operationId, method, path] of [
      ['listUnconfirmedRejectionPaths', 'GET', '/api/v1/manage/unconfirmed-rejection-paths'],
      ['getRejectionPath', 'GET', '/api/v1/manage/work-orders/{workOrderId}/rejection-path'],
      [
        'confirmRejectionPath',
        'POST',
        '/api/v1/manage/work-orders/{workOrderId}/rejection-path/confirm',
      ],
    ]) {
      const operation = selectOperation(operations, operationId);
      assert.deepEqual([operation.method, operation.path], [method, path], operationId);
      if (method === 'POST') assert.equal(operation.idempotent, true, operationId);
    }
  });

  test('G-FUL-002-1: staff list the jobs only they can move on and end such a visit, with no change to this script', () => {
    for (const [operationId, method, path] of [
      ['listVisitsForStaff', 'GET', '/api/v1/manage/visits-for-staff'],
      ['endVisitUnderWay', 'POST', '/api/v1/manage/service-requests/{requestId}/end-visit'],
      [
        'recordHomeownerContact',
        'POST',
        '/api/v1/manage/service-requests/{requestId}/homeowner-contacts',
      ],
      [
        'closeServiceRequestBeforeWork',
        'POST',
        '/api/v1/manage/service-requests/{requestId}/close-before-work',
      ],
      ['askHomeowner', 'POST', '/api/v1/manage/service-requests/{requestId}/homeowner-question'],
    ]) {
      const operation = selectOperation(operations, operationId);
      assert.deepEqual([operation.method, operation.path], [method, path], operationId);
      if (method === 'POST') assert.equal(operation.idempotent, true, operationId);
    }
  });

  test('the named extra mutations exist in the contract and are mutations outside the staff prefix', () => {
    for (const extra of EXTRA_MUTATIONS) {
      const operation = operations.get(extra.operationId);
      assert.ok(operation, extra.operationId);
      assert.equal(operation.method, extra.method);
      assert.equal(operation.path, extra.path);
      assert.equal(isAllowed(operation), true);
      assert.notEqual(operation.method, 'GET');
      assert.equal(operation.path.startsWith('/api/v1/manage/'), false);
    }
  });

  test('the named list is exactly the four pinned operations', () => {
    assert.deepEqual(
      EXTRA_MUTATIONS.map((extra) => extra.operationId),
      [
        'inviteToOrganization',
        'revokeOrganizationInvitation',
        'createTechnicianProfile',
        'submitTechnicianProfile',
      ],
    );
  });

  test('no other mutation is allowed: only reads, the staff prefix and the named list', () => {
    for (const operation of operations.values()) {
      if (!isAllowed(operation)) continue;
      assert.ok(
        operation.method === 'GET' ||
          operation.path.startsWith('/api/v1/manage/') ||
          EXTRA_MUTATIONS.some((extra) => extra.operationId === operation.operationId),
        operation.operationId,
      );
      assert.equal(operation.stream, false);
      assert.equal(operation.bearer, true);
    }
    assert.equal(
      code(() => selectOperation(operations, 'createProperty')),
      'STAFF_OPERATION_NOT_ALLOWED',
    );
    assert.equal(
      code(() => selectOperation(operations, 'noSuchOperation')),
      'STAFF_OPERATION_UNKNOWN',
    );
  });

  test('a streaming or unauthenticated operation is never allowed, even under the staff prefix', () => {
    assert.equal(
      isAllowed({ ...op('x', 'GET', '/api/v1/manage/x'), stream: true, bearer: true }),
      false,
    );
    assert.equal(
      isAllowed({ ...op('x', 'GET', '/api/v1/manage/x'), stream: false, bearer: false }),
      false,
    );
  });

  test('an unreadable or malformed contract index is refused', () => {
    assert.equal(
      code(() => loadOperations(mkdtempSync(join(tmpdir(), 'none-')))),
      'STAFF_CONTRACT_UNREADABLE',
    );
    assert.equal(
      code(() =>
        loadOperations(
          fixtureRoot([{ operationId: 'x', method: 'GET', path: 'https://elsewhere' }]),
        ),
      ),
      'STAFF_CONTRACT_UNREADABLE',
    );
  });
});

describe('where it sends', () => {
  test('the origin is the committed API host of Development and Staging, over https', () => {
    for (const environment of ['development', 'staging']) {
      const origin = apiOrigin(ROOT, environment);
      const edge = JSON.parse(
        readFileSync(join(ROOT, 'deploy/cloudflare', `${environment}.json`), 'utf8'),
      );
      assert.equal(origin, `https://${edge.hosts['fixora-api']}`);
    }
  });

  test('production, any other name and a missing or malformed host are refused', () => {
    for (const environment of ['production', 'prod', '', 'staging/../production', undefined]) {
      assert.equal(
        code(() => apiOrigin(ROOT, environment)),
        'STAFF_ENVIRONMENT_REFUSED',
      );
    }
    const root = fixtureRoot();
    assert.equal(
      code(() => apiOrigin(root, 'development')),
      'STAFF_ORIGIN_UNREADABLE',
    );
    for (const host of [
      null,
      '',
      'evil.test/path',
      'user@evil.test',
      'evil.test:8443',
      'localhost',
    ]) {
      writeFileSync(
        join(root, 'deploy/cloudflare/staging.json'),
        JSON.stringify({ hosts: { 'fixora-api': host } }),
      );
      assert.equal(
        code(() => apiOrigin(root, 'staging')),
        'STAFF_ORIGIN_UNREADABLE',
        String(host),
      );
    }
  });
});

describe('the request', () => {
  const approve = Object.freeze({
    operationId: 'approveTechnician',
    method: 'POST',
    path: '/api/v1/manage/technicians/{technicianId}/approve',
    idempotent: true,
    stream: false,
    bearer: true,
  });
  const keys = { idempotencyKey: KEY, correlationId: ACTOR };

  test('path parameters are required, plain and never unused', () => {
    assert.equal(
      fillPath(approve.path, { technicianId: 'abc-123' }),
      '/api/v1/manage/technicians/abc-123/approve',
    );
    assert.equal(
      code(() => fillPath(approve.path, {})),
      'STAFF_USAGE',
    );
    assert.equal(
      code(() => fillPath(approve.path, { technicianId: 'a', other: 'b' })),
      'STAFF_USAGE',
    );
    for (const pair of [
      'technicianId=../../me',
      'technicianId=a/b',
      'technicianId=a?b=c',
      'technicianId=',
      '=x',
      'x',
      'a b=c',
    ]) {
      assert.equal(
        code(() => parsePairs([pair], '--param')),
        'STAFF_USAGE',
        pair,
      );
    }
    assert.equal(
      code(() => parsePairs(['a=1', 'a=2'], '--param')),
      'STAFF_USAGE',
    );
    assert.deepEqual(parsePairs(['policyName=diagnosis.safety-check'], '--param'), {
      policyName: 'diagnosis.safety-check',
    });
  });

  test('a mutation body is a JSON object (default {}); a read takes none', () => {
    assert.deepEqual(parseBody(approve, undefined), {});
    assert.deepEqual(parseBody(approve, '{"expected_version":3}'), { expected_version: 3 });
    for (const text of ['[1]', '"x"', 'null', '3', '{']) {
      assert.equal(
        code(() => parseBody(approve, text)),
        'STAFF_USAGE',
        text,
      );
    }
    assert.equal(parseBody({ ...approve, method: 'GET' }, undefined), undefined);
    assert.equal(
      code(() => parseBody({ ...approve, method: 'GET' }, '{}')),
      'STAFF_USAGE',
    );
  });

  test('the session is sent as the bearer only, redirects are errors, and a mutation carries its key', () => {
    const request = buildRequest({
      operation: approve,
      origin: 'https://api.staging.example.test',
      params: { technicianId: 'abc' },
      query: {},
      body: { expected_version: 3 },
      token: SESSION,
      keys,
    });
    assert.equal(
      request.url,
      'https://api.staging.example.test/api/v1/manage/technicians/abc/approve',
    );
    assert.equal(request.init.redirect, 'error');
    assert.equal(request.init.headers.authorization, `Bearer ${SESSION}`);
    assert.equal(request.init.headers['idempotency-key'], KEY);
    assert.equal(request.init.headers['x-correlation-id'], ACTOR);
    assert.equal(request.init.body, '{"expected_version":3}');
    const copy = structuredClone(request);
    delete copy.init.headers.authorization;
    assert.equal(JSON.stringify(copy).includes(SESSION), false);
  });

  test('an empty, spaced or oversized session is refused without being quoted', () => {
    for (const value of [undefined, '', '   ', 'two words', 'x'.repeat(8193), 'line\nbreak']) {
      let message = '';
      try {
        checkToken(value);
      } catch (error) {
        assert.equal(error.code, 'STAFF_SESSION_MISSING');
        message = error.message;
      }
      assert.notEqual(message, '');
      if (typeof value === 'string' && value.trim() !== '')
        assert.equal(message.includes(value), false);
    }
    assert.equal(checkToken(`  ${SESSION}\n`), SESSION);
  });
});

describe('the answer and the record', () => {
  test('only a well-formed error code and id are kept from an answer', () => {
    assert.deepEqual(
      { ...readAnswer(403, '{"error":{"code":"AUTH_SESSION_TOO_OLD"}}'), json: undefined },
      {
        status: 403,
        ok: false,
        json: undefined,
        errorCode: 'AUTH_SESSION_TOO_OLD',
        responseId: null,
      },
    );
    assert.equal(readAnswer(403, '{"error":{"code":"not a code <b>"}}').errorCode, null);
    assert.equal(readAnswer(201, '{"data":{"id":"abc-1"}}').responseId, 'abc-1');
    assert.equal(readAnswer(201, '{"data":{"id":"a b\\n"}}').responseId, null);
    assert.equal(readAnswer(502, '<html>').json, null);
  });

  test('the record holds key names and a hash of the body, never its values, the session or the answer', () => {
    const operation = { operationId: 'createContractor', method: 'POST', idempotent: true };
    const record = auditRecord({
      at: '2026-11-22T00:00:00.000Z',
      environment: 'staging',
      origin: 'https://api.staging.example.test',
      actorId: ACTOR,
      operation,
      path: '/api/v1/manage/contractors',
      query: {},
      body: { legal_name: 'Body Value Canary LLC' },
      keys: { idempotencyKey: KEY, correlationId: ACTOR },
      answer: readAnswer(201, '{"data":{"id":"c-1","legal_name":"Body Value Canary LLC"}}'),
      durationMs: 12,
    });
    assert.deepEqual(record.body_keys, ['legal_name']);
    assert.match(record.body_sha256, /^[0-9a-f]{64}$/);
    assert.equal(record.status, 201);
    assert.equal(record.response_id, 'c-1');
    assert.equal(JSON.stringify(record).includes('Canary'), false);
    assert.equal(
      auditRecord({
        at: 'x',
        environment: 'staging',
        origin: 'o',
        actorId: ACTOR,
        operation,
        path: '/p',
        query: {},
        body: {},
        keys: { idempotencyKey: KEY, correlationId: ACTOR },
        answer: null,
        durationMs: 1,
      }).error_code,
      'STAFF_CALL_NO_ANSWER',
    );
  });

  test('the default audit file is per environment under the home state directory', () => {
    assert.equal(
      defaultAuditFile('staging', '/home/x'),
      '/home/x/.local/state/fixora-staff/audit-staging.jsonl',
    );
  });
});

describe('one call, end to end with a scripted API', () => {
  const base = {
    environment: 'staging',
    operationId: 'approveTechnician',
    params: ['technicianId=t-1'],
    bodyText: '{"expected_version":2}',
  };

  test('reads the actor first, confirms, sends once, records once', async () => {
    const h = harness({ answers: [ME, { status: 200, body: { data: { id: 't-1' }, meta: {} } }] });
    const exit = await runCall({ ...base, root: fixtureRoot() }, h.deps);
    assert.equal(exit, 0);
    assert.deepEqual(
      h.calls.map((c) => `${c.init.method} ${new URL(c.url).pathname}`),
      ['GET /api/v1/me', 'POST /api/v1/manage/technicians/t-1/approve'],
    );
    assert.equal(h.calls[0].init.headers['idempotency-key'], undefined);
    // the intent is on record before the mutation leaves, the outcome after
    assert.deepEqual(h.order, ['fetch:GET', 'audit:intent', 'fetch:POST', 'audit:outcome']);
    assert.deepEqual(
      h.records.map((r) => r.phase),
      ['intent', 'outcome'],
    );
    assert.equal(h.records[0].status, undefined);
    assert.equal(h.records[0].idempotency_key, h.records[1].idempotency_key);
    assert.equal(h.records[1].actor_id, ACTOR);
    assert.equal(h.records[1].operation_id, 'approveTechnician');
    assert.equal(h.records[1].status, 200);
    assert.equal(h.records[1].correlation_id, h.calls[1].init.headers['x-correlation-id']);
    assert.notEqual(
      h.calls[0].init.headers['x-correlation-id'],
      h.calls[1].init.headers['x-correlation-id'],
    );
    assert.ok(h.lines.includes(`actor: ${ACTOR}`));
  });

  test('the session reaches neither the terminal output nor the record, on success, refusal or failure', async () => {
    for (const answers of [
      [ME, { status: 200, body: { data: {} } }],
      [ME, { status: 403, body: { error: { code: 'AUTH_SESSION_TOO_OLD' } } }],
      [ME, 'throw'],
      ['throw'],
      [{ status: 401, body: { error: { code: 'AUTH_CREDENTIAL_INVALID' } } }],
    ]) {
      const h = harness({ answers });
      await runCall({ ...base, root: fixtureRoot() }, h.deps);
      assert.equal(JSON.stringify([h.lines, h.records]).includes(SESSION), false);
    }
  });

  test('a refused answer exits 1 with its code recorded', async () => {
    const h = harness({
      answers: [ME, { status: 403, body: { error: { code: 'AUTH_MULTI_FACTOR_REQUIRED' } } }],
    });
    assert.equal(await runCall({ ...base, root: fixtureRoot() }, h.deps), 1);
    assert.equal(h.records[1].error_code, 'AUTH_MULTI_FACTOR_REQUIRED');
    assert.ok(h.lines.includes('status: 403 AUTH_MULTI_FACTOR_REQUIRED'));
  });

  test('a session the API does not accept as a registered user sends nothing and records nothing', async () => {
    for (const me of [
      { status: 401, body: { error: { code: 'AUTH_CREDENTIAL_INVALID' } } },
      { status: 200, body: { data: { registered: false } } },
      'throw',
    ]) {
      const h = harness({ answers: [me] });
      assert.equal(await runCall({ ...base, root: fixtureRoot() }, h.deps), 1);
      assert.equal(h.calls.length, 1);
      assert.equal(h.records.length, 0);
    }
  });

  test('without the typed confirmation a mutation is not sent; --yes and reads skip the question', async () => {
    const declined = harness({ answers: [ME], confirm: false });
    assert.equal(await runCall({ ...base, root: fixtureRoot() }, declined.deps), 2);
    assert.equal(declined.calls.length, 1);
    assert.equal(declined.records.length, 0);

    const forced = harness({ answers: [ME, { status: 200, body: { data: {} } }], confirm: false });
    assert.equal(await runCall({ ...base, root: fixtureRoot(), yes: true }, forced.deps), 0);

    const read = harness({ answers: [ME, { status: 200, body: { data: [] } }], confirm: false });
    assert.equal(
      await runCall(
        { root: fixtureRoot(), environment: 'staging', operationId: 'listHeldCases' },
        read.deps,
      ),
      0,
    );
    assert.equal(read.records[1].idempotency_key, null);
  });

  test('no answer to a mutation is recorded as unknown and names the key to repeat with', async () => {
    const h = harness({ answers: [ME, 'throw'] });
    assert.equal(await runCall({ ...base, root: fixtureRoot(), idempotencyKey: KEY }, h.deps), 1);
    assert.equal(h.records[1].status, null);
    assert.equal(h.records[1].error_code, 'STAFF_CALL_NO_ANSWER');
    assert.equal(h.calls[1].init.headers['idempotency-key'], KEY);
    assert.ok(h.lines.some((line) => line.includes(`--idempotency-key ${KEY}`)));
  });

  const NOT_READY = {
    status: 409,
    body: { error: { code: 'ENGAGEMENT_DELIVERY_DRILL_NOT_READY' } },
  };
  const drill = { environment: 'staging', operationId: 'failNotificationForDrill' };
  const again = {
    repeatOn: 'ENGAGEMENT_DELIVERY_DRILL_NOT_READY',
    repeatFor: '3',
    idempotencyKey: KEY,
  };

  test('--repeat-on asks again under one key while the API answers that code, confirms once and records every pass', async () => {
    let asked = 0;
    const h = harness({ answers: [ME, NOT_READY, NOT_READY, { status: 200, body: { data: {} } }] });
    h.deps.confirm = async () => {
      asked += 1;
      return true;
    };
    assert.equal(await runCall({ ...drill, ...again, root: fixtureRoot() }, h.deps), 0);
    assert.equal(asked, 1);
    assert.deepEqual(h.slept, [1000, 1000]);
    assert.deepEqual(
      h.calls.slice(1).map((c) => c.init.headers['idempotency-key']),
      [KEY, KEY, KEY],
    );
    assert.deepEqual(
      h.records.map((r) => [r.phase, r.status]),
      [
        ['intent', undefined],
        ['outcome', 409],
        ['intent', undefined],
        ['outcome', 409],
        ['intent', undefined],
        ['outcome', 200],
      ],
    );
  });

  test('--repeat-on ends at its time, at any other answer, at no answer and at an unwritten record', async () => {
    const late = harness({ answers: [ME, ...Array.from({ length: 9 }, () => NOT_READY)] });
    assert.equal(await runCall({ ...drill, ...again, root: fixtureRoot() }, late.deps), 1);
    assert.equal(late.calls.length - 1, 4); // at 0, 1, 2 and 3 seconds
    for (const next of [{ status: 422, body: { error: { code: 'X_REFUSED' } } }, 'throw']) {
      const h = harness({ answers: [ME, NOT_READY, next, NOT_READY] });
      assert.equal(await runCall({ ...drill, ...again, root: fixtureRoot() }, h.deps), 1);
      assert.equal(h.calls.length - 1, 2);
    }
    const unwritten = harness({ answers: [ME, NOT_READY, NOT_READY], auditFails: ['outcome'] });
    assert.equal(await runCall({ ...drill, ...again, root: fixtureRoot() }, unwritten.deps), 1);
    assert.equal(unwritten.calls.length - 1, 1);
    // without the option the same answer is never asked again
    const once = harness({ answers: [ME, NOT_READY, NOT_READY] });
    assert.equal(await runCall({ ...drill, root: fixtureRoot() }, once.deps), 1);
    assert.equal(once.calls.length - 1, 1);
  });

  test('--repeat-on needs --repeat-for, 1 to 120 seconds, and the delivery drill with its one code', async () => {
    const code = 'ENGAGEMENT_DELIVERY_DRILL_NOT_READY';
    for (const call of [
      { ...drill, repeatOn: code },
      { ...drill, repeatFor: '3' },
      { ...drill, repeatOn: code, repeatFor: '0' },
      { ...drill, repeatOn: code, repeatFor: '121' },
      { ...drill, repeatOn: code, repeatFor: '1.5' },
      // another code, and another staff change or read with the drill's code
      { ...drill, repeatOn: 'VERSION_CONFLICT', repeatFor: '3' },
      { ...base, repeatOn: code, repeatFor: '3' },
      { environment: 'staging', operationId: 'listHeldCases', repeatOn: code, repeatFor: '3' },
    ]) {
      const h = harness({ answers: [ME] });
      await assert.rejects(
        runCall({ ...call, root: fixtureRoot() }, h.deps),
        (error) => error.code === 'STAFF_USAGE',
      );
      assert.equal(h.calls.length, 0);
    }
  });

  test('an audit file that cannot be written stops the call before the mutation is sent', async () => {
    const h = harness({
      answers: [ME, { status: 200, body: { data: {} } }],
      auditFails: ['intent'],
    });
    let refusal;
    try {
      await runCall({ ...base, root: fixtureRoot(), yes: true }, h.deps);
    } catch (error) {
      refusal = error;
    }
    assert.equal(refusal?.code, 'STAFF_AUDIT_UNWRITABLE');
    assert.equal(refusal.message.includes(SESSION), false);
    assert.deepEqual(h.order, ['fetch:GET', 'audit:intent']);
  });

  test('an outcome line that cannot be written after sending is said aloud, the answer is still shown, exit 1', async () => {
    const h = harness({
      answers: [
        ME,
        { status: 201, body: { data: { id: 'x-1', acceptance_link: '/accept#token=one-time' } } },
      ],
      auditFails: ['outcome'],
    });
    assert.equal(await runCall({ ...base, root: fixtureRoot(), yes: true }, h.deps), 1);
    assert.deepEqual(h.order, ['fetch:GET', 'audit:intent', 'fetch:POST', 'audit:outcome']);
    assert.ok(
      h.lines.some((line) => line.startsWith('SENT, but the outcome line could not be appended')),
    );
    assert.ok(
      h.lines.some((line) => line.includes('"phase":"outcome"') && line.includes('"status":201')),
    );
    assert.ok(h.lines.some((line) => line.includes('one-time')));
    assert.equal(JSON.stringify(h.lines).includes(SESSION), false);
  });

  test('an actor id that is not a UUID is not accepted as the actor', async () => {
    const h = harness({
      answers: [
        { status: 200, body: { data: { registered: true, user_id: '\u001b[31mnot-an-id' } } },
      ],
    });
    assert.equal(await runCall({ ...base, root: fixtureRoot(), yes: true }, h.deps), 1);
    assert.equal(h.calls.length, 1);
    assert.equal(h.records.length, 0);
    assert.equal(JSON.stringify(h.lines).includes('not-an-id'), false);
  });

  test('a parameter of dots cannot move the call to another route', async () => {
    for (const value of ['.', '..', '...']) {
      const h = harness();
      await assert.rejects(
        runCall(
          { ...base, params: [`technicianId=${value}`], root: fixtureRoot(), dryRun: true },
          h.deps,
        ),
        StaffCallError,
      );
    }
    assert.equal(
      code(() =>
        buildRequest({
          operation: {
            operationId: 'x',
            method: 'GET',
            path: '/api/v1/manage/a/{id}/b',
            idempotent: false,
          },
          origin: 'https://api.staging.example.test',
          params: { id: '..' },
          query: {},
          body: undefined,
          token: '-',
          keys: { idempotencyKey: KEY, correlationId: ACTOR },
        }),
      ),
      'STAFF_USAGE',
    );
  });

  test('a contract that names another path under an allowed id, or a mutation without a key, is not allowed', () => {
    assert.equal(
      isAllowed({
        ...op('inviteToOrganization', 'POST', '/api/v1/me/deletion-request', true),
        bearer: true,
      }),
      false,
    );
    assert.equal(isAllowed({ ...op('x', 'POST', '/api/v1/manage/x', false), bearer: true }), false);
    assert.equal(isAllowed({ ...op('x', 'POST', '/api/v1/manage/x', true), bearer: true }), true);
  });

  test('a dry run prints the request and reads no session', async () => {
    const h = harness();
    h.deps.readToken = async () => {
      throw new Error('the session must not be read');
    };
    assert.equal(await runCall({ ...base, root: fixtureRoot(), dryRun: true }, h.deps), 0);
    assert.equal(h.calls.length, 0);
    assert.ok(
      h.lines[0].startsWith(
        'POST https://api.staging.example.test/api/v1/manage/technicians/t-1/approve',
      ),
    );
  });

  test('a malformed call is refused before the session is read', async () => {
    for (const options of [
      { ...base, params: [] },
      { ...base, operationId: 'createProperty', params: [] },
      { ...base, environment: 'production' },
      { ...base, idempotencyKey: 'not-a-uuid' },
      { ...base, queries: ['a=b'] },
      { ...base, bodyText: '[]' },
    ]) {
      const h = harness();
      h.deps.readToken = async () => {
        throw new Error('the session must not be read');
      };
      await assert.rejects(runCall({ ...options, root: fixtureRoot() }, h.deps), StaffCallError);
      assert.equal(h.calls.length, 0);
    }
  });
});

describe('the command line', () => {
  const run = (args, env = {}) =>
    spawnSync(process.execPath, [SCRIPT, ...args], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: mkdtempSync(join(tmpdir(), 'home-')), ...env },
    });

  test('list prints the allowed operations of the real contract', () => {
    const out = execFileSync(process.execPath, [SCRIPT, 'list'], { encoding: 'utf8' });
    assert.match(out, /POST {2}createContractor {2}\/api\/v1\/manage\/contractors/);
    assert.match(out, /GET {3}getCurrentUserContext {2}\/api\/v1\/me/);
    assert.equal(out.includes('createProperty'), false);
  });

  test('describe prints the parameters and the body schema of an allowed operation only', () => {
    const out = execFileSync(process.execPath, [SCRIPT, 'describe', 'approveTechnician'], {
      encoding: 'utf8',
    });
    assert.match(out, /POST \/api\/v1\/manage\/technicians\/\{technicianId\}\/approve/);
    assert.match(out, /--param technicianId=\.\.\./);
    assert.match(out, /"expected_version"/);
    assert.equal(out.includes('Idempotency-Key'), false);
    assert.equal(run(['describe', 'createProperty']).status, 2);
  });

  test('describe shows the reviewer the bookable trade of a result and the pilot codes (FIX-DIAG-010)', () => {
    const out = execFileSync(process.execPath, [SCRIPT, 'describe', 'concludeHeldCaseWithResult'], {
      encoding: 'utf8',
    });
    assert.match(out, /"trade_code"/);
    for (const code of ['HVAC', 'PLUMBING', 'ELECTRICAL']) assert.match(out, new RegExp(code));
  });

  test('the session is not an argument: --token and --session are refused and never echoed', () => {
    for (const flag of ['--token', '--session']) {
      const result = run([
        'call',
        'listHeldCases',
        '--environment',
        'staging',
        `${flag}=${SESSION}`,
      ]);
      assert.equal(result.status, 2);
      assert.equal((result.stdout + result.stderr).includes(SESSION), false);
    }
  });

  test('usage errors and refusals exit 2; a dry run exits 0 with no session and no audit file', () => {
    assert.equal(run([]).status, 2);
    assert.equal(run(['call', 'listHeldCases']).status, 2);
    assert.equal(run(['call', 'listHeldCases', '--environment', 'production']).status, 2);
    assert.equal(run(['call', 'createProperty', '--environment', 'staging']).status, 2);
    const dry = run(['call', 'listHeldCases', '--environment', 'staging', '--dry-run']);
    assert.equal(dry.status, 0);
    assert.match(dry.stdout, /dry run: nothing was sent/);
  });

  test('there is no --root option: the contract and the host come from this repository only', () => {
    const result = run([
      'call',
      'listHeldCases',
      '--environment',
      'staging',
      '--dry-run',
      '--root',
      '/tmp',
    ]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /STAFF_USAGE/);
  });

  test('without a terminal and without the variable the session is refused, not prompted for', () => {
    const result = run(['call', 'listHeldCases', '--environment', 'staging']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, new RegExp(`STAFF_SESSION_MISSING.*${TOKEN_VARIABLE}`));
  });

  test('the audit file is created private', async () => {
    const home = mkdtempSync(join(tmpdir(), 'home-'));
    const file = join(home, 'state', 'audit.jsonl');
    chmodSync(home, 0o755);
    const homeMode = statSync(home).mode & 0o777;
    // the sink is the module's own: drive main() with a fetch stand-in through a child process
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { main } from ${JSON.stringify(SCRIPT)};
         let n = 0;
         globalThis.fetch = async () => ({ status: 200, text: async () => JSON.stringify(n++ === 0 ? { data: { registered: true, user_id: ${JSON.stringify(ACTOR)} } } : { data: [] }) });
         process.exitCode = await main(['call', 'listHeldCases', '--environment', 'staging', '--audit-file', ${JSON.stringify(file)}], { ${TOKEN_VARIABLE}: ${JSON.stringify(SESSION)} });`,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(child.status, 0, child.stderr);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(file)).mode & 0o777, 0o700);
    // an existing folder is left as it is: only a folder this script creates is made private
    assert.equal(statSync(home).mode & 0o777, homeMode);
    const records = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      records.map((r) => [r.phase, r.operation_id]),
      [
        ['intent', 'listHeldCases'],
        ['outcome', 'listHeldCases'],
      ],
    );
    assert.equal(readFileSync(file, 'utf8').includes(SESSION), false);
    assert.equal(child.stdout.includes(SESSION), false);
  });
});

describe('the environment the session was signed in to', () => {
  test('another environment is refused; the same one, or none named, is not', () => {
    const env = { [TOKEN_ENVIRONMENT_VARIABLE]: 'staging' };
    assert.throws(() => checkSessionEnvironment(env, 'development'), {
      code: 'STAFF_SESSION_ENVIRONMENT',
    });
    checkSessionEnvironment(env, 'staging');
    checkSessionEnvironment({}, 'development');
  });

  test('main refuses before the session is read or anything is sent', async () => {
    const reads = [];
    const env = new Proxy(
      { [TOKEN_ENVIRONMENT_VARIABLE]: 'staging', [TOKEN_VARIABLE]: 'canary' },
      {
        get: (target, name) => {
          reads.push(name);
          return target[name];
        },
      },
    );
    assert.equal(await main(['call', 'listPolicies', '--environment', 'development'], env), 2);
    assert.ok(!reads.includes(TOKEN_VARIABLE));
  });
});

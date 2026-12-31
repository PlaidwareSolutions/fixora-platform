import { randomUUID } from 'node:crypto';

import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import { type Company, type Person, SupplyWorld } from './test-support/supply-world.js';

/**
 * G-ID-009-4, step 1, through the real pipeline, permissions and PostgreSQL: who gets the question to the
 * homeowner and whose answer counts. Placeholders are accepted, as in Staging. The rules of the commands
 * themselves are proven in Fulfillment's `homeowner-question.integration.test.ts`; the refusal of
 * Production is in `close-before-work.integration.test.ts`.
 */
describe('G-ID-009-4: the question to the homeowner, through the API', { timeout: 120_000 }, () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let staff: Person;
  let company: Company;
  let owner: { principal: Principal; userId: string; householdId: string };
  let propertyId = '';

  beforeAll(async () => {
    api = await startIdentityApi({
      declared: createDeclaredPolicies([
        {
          definition: technicianCompliancePolicy,
          contextSchema: technicianComplianceContextSchema,
        },
        ...FULFILLMENT_POLICY_DEFINITIONS,
      ]),
      fulfillmentReal: { acceptPlaceholderValues: true },
    });
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
    company = await world.company();
    owner = await homeowner(a());
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  const call = (
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    principal: Principal,
    body?: unknown,
    key: string = randomUUID(),
  ) =>
    a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      principal,
      ...(method === 'POST' ? { key, body: body ?? {} } : {}),
    });
  const waiting = async (): Promise<string> => {
    const requestId = randomUUID();
    await world.sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'MANUAL_DISPATCH')`,
      [requestId, owner.userId, propertyId, randomUUID()],
    );
    return requestId;
  };
  const ask = (requestId: string, who: Principal, body?: unknown) =>
    call(
      'askHomeowner',
      'POST',
      `/manage/service-requests/${requestId}/homeowner-question`,
      who,
      body,
    );
  const read = (requestId: string, who: Principal) =>
    call('getServiceRequest', 'GET', `/service-requests/${requestId}`, who);
  const answer = (requestId: string, who: Principal, body: unknown, key?: string) =>
    call(
      'answerHomeownerQuestion',
      'POST',
      `/service-requests/${requestId}/homeowner-question/answer`,
      who,
      body,
      key,
    );
  const questionOf = async (requestId: string): Promise<string> => {
    const found = await read(requestId, owner.principal);
    return (found.data.question as { question_id: string }).question_id;
  };
  const member = async (role: 'owner' | 'member'): Promise<Person> => {
    const person = await homeowner(a());
    await world.sql(
      'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3)',
      [owner.householdId, person.userId, role],
    );
    return person;
  };
  const stateOf = async (requestId: string) => ({
    ...(
      await world.sql<Record<string, unknown>>(
        `SELECT state, version::text AS version,
                (SELECT count(*)::int FROM fulfillment.dispatch_attempts d WHERE d.service_request_id = r.id) AS attempts
           FROM fulfillment.service_requests r WHERE id = $1`,
        [requestId],
      )
    )[0],
  });

  test('staff ask, the requester says yes, staff see it; the same key again changes nothing', async () => {
    const requestId = await waiting();
    const asked = await ask(requestId, staff.principal);
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    expect(asked.data).toMatchObject({
      request: { id: requestId, state: 'MANUAL_DISPATCH' },
      homeowner_question: { answered_at: null, open: true },
    });
    const body = { question_id: await questionOf(requestId), answer: 'KEEP_LOOKING' };
    const key = randomUUID();
    const first = await answer(requestId, owner.principal, body, key);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.data).toMatchObject({ request: { id: requestId, state: 'MANUAL_DISPATCH' } });
    const after = await stateOf(requestId);
    for (const again of [key, randomUUID()]) {
      expect((await answer(requestId, owner.principal, body, again)).status).toBe(200);
    }
    expect(await stateOf(requestId)).toEqual(after);
    expect((await read(requestId, owner.principal)).data).not.toHaveProperty('question');
    const seen = await call(
      'getDispatchRequest',
      'GET',
      `/manage/service-requests/${requestId}`,
      staff.principal,
    );
    expect(seen.data).toMatchObject({
      homeowner_wish: 'WANTS_TO_GO_ON',
      homeowner_contacts: [],
      homeowner_question: { answered_at: expect.any(String) as string, open: false },
    });
    // the staff read names nobody: neither who asked nor who answered
    expect(JSON.stringify(seen.body)).not.toContain(owner.userId);
    expect(JSON.stringify(seen.body)).not.toContain(staff.userId);
  });

  test('a second owner and a member of the home, another customer, the company and staff get neither the question nor an answer', async () => {
    const requestId = await waiting();
    await ask(requestId, staff.principal);
    const question = await questionOf(requestId);
    const secondOwner = await member('owner');
    const others = {
      'second owner': [secondOwner, 200],
      member: [await member('member'), 200],
      'another customer': [await homeowner(a()), 403],
      technician: [await world.member(company.id, 'technician'), 403],
      'company admin': [await world.member(company.id, 'contractor_admin'), 403],
      staff: [staff, 403],
    } as const;
    const before = await stateOf(requestId);
    for (const [who, [person, status]] of Object.entries(others)) {
      const found = await read(requestId, person.principal);
      expect(found.status, who).toBe(status);
      expect(JSON.stringify(found.body), who).not.toContain('question');
      const tried = await answer(requestId, person.principal, {
        question_id: question,
        answer: 'KEEP_LOOKING',
      });
      expect(tried.status, who).toBe(403);
      if (person !== staff) expect((await ask(requestId, person.principal)).status, who).toBe(403);
    }
    // the second owner gets past the permission, so it is the command that says whose request it is
    expect(
      (
        await answer(requestId, secondOwner.principal, {
          question_id: randomUUID(),
          answer: 'KEEP_LOOKING',
        })
      ).code,
    ).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
    expect(await stateOf(requestId)).toEqual(before);
    expect(await questionOf(requestId)).toBe(question);
  });

  test('no free text in either direction, and no answer, question or person in the logs', async () => {
    const requestId = await waiting();
    a().sink.clear();
    for (const body of [{ message: 'please call me' }, { expected_version: 1 }]) {
      expect((await ask(requestId, staff.principal, body)).code).toBe(
        'FULFILLMENT_REQUEST_INVALID',
      );
    }
    await ask(requestId, staff.principal);
    const question_id = await questionOf(requestId);
    for (const body of [
      { question_id },
      { question_id, answer: 'CLOSE_IT' },
      { question_id: 'nonsense', answer: 'KEEP_LOOKING' },
      { question_id, answer: 'KEEP_LOOKING', note: 'after 5 pm' },
    ]) {
      const refused = await answer(requestId, owner.principal, body);
      expect([refused.status, refused.code], JSON.stringify(body)).toEqual([
        400,
        'FULFILLMENT_REQUEST_INVALID',
      ]);
    }
    expect(
      (await answer(requestId, owner.principal, { question_id, answer: 'KEEP_LOOKING' })).status,
    ).toBe(200);
    // every command names its actor in one field of the log; nothing more than that
    const lines = JSON.stringify(a().sink.records.map((record) => ({ ...record, actor_id: null })));
    expect(lines).toContain('AnswerHomeownerQuestion');
    for (const never of [
      'KEEP_LOOKING',
      'please call me',
      'after 5 pm',
      question_id,
      owner.userId,
    ]) {
      expect(lines, never).not.toContain(never);
    }
  });
});

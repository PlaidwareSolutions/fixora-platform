import type { AuditEventInput } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import type { Outbox } from '@fixora/platform-outbox';
import { describe, expect, test } from 'vitest';

import type { EligibilityBlockAggregate } from '../../domain/aggregates/eligibility-block.js';
import type { EligibilityBlockRepository } from '../../domain/aggregates/eligibility-block-repository.js';
import { USER } from '../../domain/value-objects/fixtures.test-support.js';
import { createCreateEligibilityBlock } from './create-eligibility-block.js';
import { observed } from './operations.test-support.js';

/*
 * FIX-RISK-014 decisions D-3 and D-5 over a stub repository, outbox and audit writer, so every
 * refusing branch is tested without a database (the FIX-RISK-008 review MINOR-2 lesson): a person
 * must give a reason, checked after the actor and before any read or write; the reason reaches the
 * audit row and nothing else; a replay writes nothing; the system consumer needs no reason.
 */

const TX = Object.freeze({ query: () => Promise.reject(new Error('no query')) }) as Transaction;
const SUBJECT_ID = '3a3a3a3a-3a4b-4c5d-8e6f-7a8b9c0d1e2f';
const BLOCK_ID = '4b4b4b4b-3a4b-4c5d-8e6f-7a8b9c0d1e2f';
const OPERATION_ID = '5c5c5c5c-3a4b-4c5d-8e6f-7a8b9c0d1e2f';
const CONSUMER_ID = systemActorId('trust-risk.credential-expired', SYSTEM_ACTORS);
const REASON = 'Reported by the homeowner; under review';

interface Seen {
  readonly creates: unknown[];
  readonly audits: AuditEventInput[];
  readonly appends: unknown[];
}

function stored(input: {
  readonly reasonCode: string;
  readonly createdBy: { readonly type: 'user' | 'system'; readonly id: string };
}): EligibilityBlockAggregate {
  const at = new Date('2026-11-28T10:00:00.000Z');
  return Object.freeze({
    id: BLOCK_ID,
    subject: Object.freeze({ type: 'technician' as const, id: SUBJECT_ID }),
    reasonCode: input.reasonCode,
    sourceEvent: null,
    causeId: null,
    operationId: OPERATION_ID,
    status: 'ACTIVE',
    createdBy: input.createdBy,
    clear: null,
    version: 1,
    createdAt: at,
    updatedAt: at,
  }) as unknown as EligibilityBlockAggregate;
}

function command(replayed = false) {
  const seen: Seen = { creates: [], audits: [], appends: [] };
  const blocks = {
    create: (_tx: Transaction, input: Parameters<EligibilityBlockRepository['create']>[1]) => {
      seen.creates.push(input);
      return Promise.resolve({ block: stored(input), replayed });
    },
    clear: () => Promise.reject(new Error('unused')),
    load: () => Promise.reject(new Error('unused')),
    listForSubject: () => Promise.reject(new Error('unused')),
  } as unknown as EligibilityBlockRepository;
  const outbox: Outbox = {
    append: (_tx, event) => {
      seen.appends.push(event);
      return Promise.resolve(undefined as never);
    },
  };
  const view = observed();
  const create = createCreateEligibilityBlock({
    logger: view.logger,
    telemetry: view.telemetry,
    outbox,
    blocks,
    audit: (_tx, input) => {
      seen.audits.push(input);
      return Promise.resolve();
    },
  });
  return { create, seen, view };
}

const manual = (change: Record<string, unknown> = {}) => ({
  subject: { type: 'technician', id: SUBJECT_ID },
  reasonCode: 'MANUAL_STAFF_BLOCK',
  operationId: OPERATION_ID,
  actor: USER,
  reason: REASON,
  ...change,
});

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('FIX-RISK-014 CreateEligibilityBlock: a person records a reason (D-3)', () => {
  test('a person with a reason: one block, one audit row carrying the reason, one event', async () => {
    const { create, seen, view } = command();
    const result = await create.handle(TX, manual());
    expect(result.replayed).toBe(false);
    expect(seen.creates).toHaveLength(1);
    expect(seen.audits).toHaveLength(1);
    expect(seen.audits[0]).toMatchObject({
      action: 'risk.eligibility-block.create',
      actor: { type: 'user', id: USER.id },
      resource: { type: 'eligibility_block', id: BLOCK_ID },
      reason: REASON,
    });
    expect(seen.appends).toHaveLength(1);
    // the reason is in the audit row only
    expect(JSON.stringify(result)).not.toContain(REASON);
    expect(JSON.stringify(seen.appends)).not.toContain(REASON);
    expect(JSON.stringify(seen.creates)).not.toContain(REASON);
    expect(JSON.stringify(view.sink.records)).not.toContain(REASON);
  });

  test.each([
    ['no reason', undefined, 'missing'],
    ['an empty reason', '', 'missing'],
    ['a blank reason', '  \t ', 'missing'],
    ['a reason that is not text', 7, 'missing'],
    ['a reason over 1,000 code points', 'x'.repeat(1001), 'too-long'],
    ['a reason with a control character', 'one\u0000two', 'control-character'],
  ])(
    'a person with %s is RISK_TRANSITION_REASON_REQUIRED, before any read or write',
    async (_label, reason, fault) => {
      const { create, seen } = command();
      try {
        await create.handle(TX, manual({ reason }));
        throw new Error('expected a refusal');
      } catch (error) {
        if (!isAppError(error)) throw error;
        expect(error.code).toBe('RISK_TRANSITION_REASON_REQUIRED');
        expect(error.details).toEqual({ reason: fault });
      }
      expect(seen.creates).toEqual([]);
      expect(seen.audits).toEqual([]);
      expect(seen.appends).toEqual([]);
    },
  );

  test('the actor and reason code are checked first: a person with a credential code and no reason is RISK_ACTOR_NOT_PERMITTED', async () => {
    const { create, seen } = command();
    expect(
      await codeOf(
        create.handle(TX, manual({ reasonCode: 'CREDENTIAL_EXPIRED', reason: undefined })),
      ),
    ).toBe('RISK_ACTOR_NOT_PERMITTED');
    expect(seen.creates).toEqual([]);
  });

  test('the credential consumer needs no reason; its audit row has none', async () => {
    const { create, seen } = command();
    await create.handle(
      TX,
      manual({
        reasonCode: 'CREDENTIAL_EXPIRED',
        causeId: '6d6d6d6d-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
        actor: { type: 'system', id: CONSUMER_ID },
        reason: undefined,
      }),
    );
    expect(seen.audits).toHaveLength(1);
    expect(seen.audits[0]?.reason).toBeUndefined();
  });

  test('a reason the consumer gives is checked the same way', async () => {
    const { create, seen } = command();
    expect(
      await codeOf(
        create.handle(
          TX,
          manual({
            reasonCode: 'CREDENTIAL_EXPIRED',
            causeId: '6d6d6d6d-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
            actor: { type: 'system', id: CONSUMER_ID },
            reason: ' ',
          }),
        ),
      ),
    ).toBe('RISK_TRANSITION_REASON_REQUIRED');
    expect(seen.creates).toEqual([]);
  });

  test('a replay writes no audit row and appends no event', async () => {
    const { create, seen } = command(true);
    const result = await create.handle(TX, manual());
    expect(result.replayed).toBe(true);
    expect(seen.audits).toEqual([]);
    expect(seen.appends).toEqual([]);
  });
});

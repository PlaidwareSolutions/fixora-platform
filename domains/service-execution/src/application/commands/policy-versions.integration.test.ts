import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { noActiveVersionError } from '@fixora/platform-policy';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type ServiceApplication,
  type ServicePolicyDecision,
  type ServicePolicyPort,
  completionEvidencePolicy,
} from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/service.test-support.js';
import {
  type CompletionValues,
  type Party,
  type World,
  composeFor,
  newWorld,
  op,
  seedAssignment,
} from './application.test-support.js';
import { type Readers, codeOf, fingerprint, inTxOf, stagesOf } from './proving.test-support.js';

/**
 * FIX-SVC-005 plan D-6 (requirement step 2; acceptance criterion 2): the completion evidence policy
 * of OD-W5-08 through the REAL `service.completion-evidence` definition, over a stand-in for Trust &
 * Risk that keeps versions and stamps each decision with the version it used. No active version, an
 * unreadable source, an unknown answer (a `review`, a deny reason the definition does not name, a
 * version label that is not `v<n>`, a decision about another policy, values that cannot be read)
 * each refuse and write nothing; a version activated later governs only later completions, the
 * earlier ones keep their own; and the conditions applied are the DECIDED version's, never a version
 * activated after the decision. The values are test values: OD-W5-08's list is not supplied.
 */
type Shape =
  | 'normal'
  | 'unreadable'
  | 'review'
  | 'unknownDenyReason'
  | 'malformedVersion'
  | 'foreignPolicy'
  | 'valuesUnreadable';

class VersionedPolicy implements ServicePolicyPort {
  readonly versions = new Map<string, CompletionValues>();
  active: string | null = null;
  shape: Shape = 'normal';
  /** Runs after a decision is made and before its values are read (a version activated in between). */
  between: (() => void) | undefined;
  readonly decisions: ServicePolicyDecision[] = [];
  readonly valuesAsked: string[] = [];

  activate(label: string, values: CompletionValues): void {
    this.versions.set(label, values);
    this.active = label;
  }

  evaluate(request: { readonly policyName: string; readonly context: unknown }) {
    if (this.shape === 'unreadable') return Promise.reject(new Error('trust and risk down'));
    if (this.active === null) return Promise.reject(noActiveVersionError());
    const values = this.versions.get(this.active);
    if (values === undefined) throw new Error('no such version');
    const evaluation = completionEvidencePolicy.evaluate(request.context as never, values);
    const decision: ServicePolicyDecision = {
      decisionId: randomUUID(),
      policyName:
        this.shape === 'foreignPolicy' ? 'fulfillment.booking-window' : request.policyName,
      policyVersion: this.shape === 'malformedVersion' ? 'latest' : this.active,
      outcome: this.shape === 'review' ? 'review' : evaluation.outcome,
      reasonCodes:
        this.shape === 'unknownDenyReason' ? ['A_REASON_NOBODY_NAMED'] : [...evaluation.reasons],
    };
    const shaped: ServicePolicyDecision =
      this.shape === 'unknownDenyReason' ? { ...decision, outcome: 'deny' } : decision;
    this.decisions.push(shaped);
    this.between?.();
    return Promise.resolve(shaped);
  }

  valuesOf(decision: Pick<ServicePolicyDecision, 'policyName' | 'policyVersion'>) {
    this.valuesAsked.push(decision.policyVersion);
    if (this.shape === 'valuesUnreadable') return Promise.reject(new Error('values unreadable'));
    const values = this.versions.get(decision.policyVersion);
    return values === undefined
      ? Promise.reject(new Error('no such version'))
      : Promise.resolve(values as never);
  }
}

const AFTER = (n: number): CompletionValues => ({
  minimumBeforeCount: 0,
  minimumAfterCount: n,
  minimumScopeChangeCount: 0,
  minimumCompletionCount: 0,
});

describe('FIX-SVC-005: policy versions of the completion evidence conditions fail closed', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = inTxOf(db);
  const STAFF = op();
  const readers: Readers = {
    audit: (actorId) => readAuditEvents(db(), { actorId }),
    outbox: (aggregateId) => readOutboxEvents(db(), { aggregateId }),
  };
  let world: World;
  let app: ServiceApplication;
  let policy: VersionedPolicy;
  const fresh = () => {
    world = newWorld(createMemoryObjectStore({ ttlSeconds: 900 }));
    policy = new VersionedPolicy();
    app = composeFor(db(), world, { policy });
  };
  const { stage, tech } = stagesOf({
    app: () => app,
    world: () => world,
    inTx,
    staffUserId: STAFF,
  });

  /** A work order in progress with `photos` verified AFTER photos. */
  async function ready(photos: number): Promise<{ party: Party; id: string }> {
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const { workOrderId: id } = await stage(party, 'IN_PROGRESS');
    for (let i = 0; i < photos; i += 1) {
      const asked = await inTx((tx) =>
        app.commands.requestCompletionEvidenceUpload(
          tx,
          tech(party, id, { evidenceKind: 'AFTER', contentType: 'image/jpeg', sizeBytes: 10 }),
        ),
      );
      const evidenceId = (asked.data.evidence as { id: string }).id;
      world.store.put(`work-orders/${id}/after/${evidenceId}`, {
        contentType: 'image/jpeg',
        sizeBytes: 10,
      });
      await inTx((tx) =>
        app.commands.attachCompletionEvidence(tx, tech(party, id, { evidenceId })),
      );
    }
    return { party, id };
  }
  const complete = (party: Party, id: string) =>
    codeOf(inTx((tx) => app.commands.completeWork(tx, tech(party, id))));
  const print = (party: Party, id: string) =>
    fingerprint(db, readers, id, [party.technicianUserId, STAFF]);
  /** The completion audit row of a work order: the policy name, version and decision it recorded. */
  const completionAudit = async (party: Party, id: string) =>
    (await readAuditEvents(db(), { actorId: party.technicianUserId }))
      .filter((r) => r.resource_id === id && r.action === 'work-order.complete')
      .map((r) => r.after_summary as Record<string, unknown>);

  /** Every shape that must refuse, the code it must answer, and that nothing is written. */
  const REFUSALS: readonly [string, (p: VersionedPolicy) => void, string][] = [
    [
      'no active version (OD-W5-08 list not supplied)',
      () => undefined,
      'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED',
    ],
    [
      'an unreadable Trust & Risk',
      (p) => {
        p.activate('v1', AFTER(1));
        p.shape = 'unreadable';
      },
      'SERVICE_PORT_UNAVAILABLE',
    ],
    [
      'a review outcome (the definition never answers one: unknown)',
      (p) => {
        p.activate('v1', AFTER(1));
        p.shape = 'review';
      },
      'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED',
    ],
    [
      'a deny with a reason the definition does not name',
      (p) => {
        p.activate('v1', AFTER(1));
        p.shape = 'unknownDenyReason';
      },
      'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED',
    ],
    [
      'a version that requires nothing (CONDITIONS_EMPTY)',
      (p) => {
        p.activate('v1', AFTER(0));
      },
      'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED',
    ],
    [
      'a version whose values are invalid (VALUES_INVALID)',
      (p) => {
        p.activate('v1', { ...AFTER(1), minimumBeforeCount: -1 });
      },
      'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED',
    ],
    [
      'a version label that is not v<n>',
      (p) => {
        p.activate('v1', AFTER(1));
        p.shape = 'malformedVersion';
      },
      'SERVICE_PORT_UNAVAILABLE',
    ],
    [
      'F-3: an allow about ANOTHER policy',
      (p) => {
        p.activate('v1', AFTER(1));
        p.shape = 'foreignPolicy';
      },
      'SERVICE_PORT_UNAVAILABLE',
    ],
    [
      'an allow whose decided values cannot be read',
      (p) => {
        p.activate('v1', AFTER(1));
        p.shape = 'valuesUnreadable';
      },
      'SERVICE_PORT_UNAVAILABLE',
    ],
  ];

  for (const [name, arrange, code] of REFUSALS) {
    test(`${name}: ${code}, the work order stays IN_PROGRESS and nothing is written`, async () => {
      fresh();
      const { party, id } = await ready(1);
      arrange(policy);
      const before = await print(party, id);
      expect(await complete(party, id)).toBe(code);
      expect(await print(party, id)).toBe(before);
      expect(await completionAudit(party, id)).toEqual([]);
    });
  }

  test('a shortfall under the active version names the kinds and writes nothing (NOT_MET, not unconfigured)', async () => {
    fresh();
    policy.activate('v1', AFTER(2));
    const { party, id } = await ready(1);
    const before = await print(party, id);
    expect(await complete(party, id)).toBe('SERVICE_COMPLETION_CONDITIONS_NOT_MET');
    expect(await print(party, id)).toBe(before);
  });

  test('a changed version: completions before it keep v1, completions after it are judged and recorded under v2', async () => {
    fresh();
    policy.activate('v1', AFTER(1));
    const first = await ready(1);
    expect(await complete(first.party, first.id)).toBe('OK');
    policy.activate('v2', AFTER(2));
    const second = await ready(1);
    // one photo met v1, it does not meet v2
    expect(await complete(second.party, second.id)).toBe('SERVICE_COMPLETION_CONDITIONS_NOT_MET');
    const third = await ready(2);
    expect(await complete(third.party, third.id)).toBe('OK');
    const decided = policy.decisions.filter((d) => d.outcome === 'allow');
    expect(decided.map((d) => d.policyVersion)).toEqual(['v1', 'v2']);
    expect(await completionAudit(first.party, first.id)).toEqual([
      expect.objectContaining({
        policy_name: 'service.completion-evidence',
        policy_version: 1,
        policy_decision_id: decided[0]?.decisionId,
      }),
    ]);
    expect(await completionAudit(third.party, third.id)).toEqual([
      expect.objectContaining({ policy_version: 2, policy_decision_id: decided[1]?.decisionId }),
    ]);
  });

  test('stale values: a version activated between the decision and the read of its values is not the one applied; the decided version is', async () => {
    fresh();
    policy.activate('v1', AFTER(1));
    const { party, id } = await ready(1);
    // v2 would refuse one photo; it becomes active after v1 decided
    policy.between = () => {
      policy.activate('v2', AFTER(5));
    };
    expect(await complete(party, id)).toBe('OK');
    expect(policy.valuesAsked).toEqual(['v1']);
    expect(await completionAudit(party, id)).toEqual([
      expect.objectContaining({ policy_version: 1 }),
    ]);
  });

  test('a work order that cannot complete asks no decision at all (the state is checked first)', async () => {
    fresh();
    policy.activate('v1', AFTER(1));
    const party = seedAssignment(world, { appointmentState: 'ARRIVED' });
    const { workOrderId } = await stage(party, 'TECH_REVIEW');
    expect(
      await codeOf(inTx((tx) => app.commands.completeWork(tx, tech(party, workOrderId)))),
    ).toBe('SERVICE_INVALID_STATE_TRANSITION');
    expect(policy.decisions).toEqual([]);
  });

  test('the actor of the decision is the technician, the subject the work order, the context counts only', async () => {
    fresh();
    policy.activate('v1', AFTER(1));
    const asked: unknown[] = [];
    const original = policy.evaluate.bind(policy);
    policy.evaluate = (request) => {
      asked.push(request);
      return original(request);
    };
    const { party, id } = await ready(1);
    expect(await complete(party, id)).toBe('OK');
    expect(asked).toEqual([
      expect.objectContaining({
        policyName: 'service.completion-evidence',
        subject: { type: 'work_order', id },
        actor: { type: 'user', id: party.technicianUserId },
        context: {
          work_order_id: id,
          before_count: 0,
          after_count: 1,
          scope_change_count: 0,
          completion_count: 0,
        },
      }),
    ]);
  });
});

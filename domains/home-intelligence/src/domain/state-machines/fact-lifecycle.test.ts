import { describe, expect, test } from 'vitest';

import type { Fact, PropertyAggregate } from '../aggregates/property.js';
import {
  FACT_STATUSES,
  type FactStatus,
  SOURCE_TYPES,
  type SourceType,
  confirmationRank,
  factCategory,
  factStatusChange,
} from '../value-objects/provenance.js';
import {
  confirmFact,
  disputeFact,
  identifyEquipment,
  recordFact,
  supersedeFact,
} from './fact-operations.js';
import { type OperationResult, provenanceOf } from './operation-support.js';
import {
  ANONYMOUS_ACTOR,
  MARKERS,
  TEST_JOB_ACTOR,
  TEST_REGISTRY,
  T1,
  UNREGISTERED_SYSTEM_ACTOR,
  fixture,
  newId,
  refusal,
  reload,
  thrown,
  userActor,
  withFactAt,
} from './operations.test-support.js';
import { addEquipment, addPropertySystem } from './property-operations.js';

/**
 * FIX-HOME-003 AC-02, AC-05, AC-07 and AC-09 over the pure fact operations (decisions D3 to D8):
 * the 7 x 7 in-place table, the 9 x 7 creation pairs, `SUPERSEDED` as final, precedence, the
 * confirmation actor rule, a homeowner's statement never reading as anything else, and
 * identification as supersession.
 */

const user = userActor();
const userAssertion = { sourceType: 'USER_PROVIDED', observedAt: T1 } as const;

/** The status of `factId` in a result's next state. */
function statusIn(result: OperationResult, factId: string): FactStatus | undefined {
  return result.state.facts.find((fact) => fact.id === factId)?.status;
}

/** Every operation that could move a stored property fact, as a user would ask for it. */
function movesOf(
  aggregate: PropertyAggregate,
  fact: Fact,
): Readonly<Record<string, () => OperationResult>> {
  return {
    disputeFact: () => disputeFact(aggregate, { factId: fact.id, disputedAt: T1 }, user),
    supersedeFact: () =>
      supersedeFact(
        aggregate,
        {
          factId: fact.id,
          successor: { factId: newId(), value: 'next', assertion: userAssertion },
        },
        user,
      ),
    confirmHuman: () =>
      confirmFact(
        aggregate,
        { factId: fact.id, successorId: newId(), sourceType: 'HUMAN_REVIEWED', observedAt: T1 },
        user,
      ),
    confirmTechnicianCorrected: () =>
      confirmFact(
        aggregate,
        {
          factId: fact.id,
          successorId: newId(),
          sourceType: 'TECHNICIAN_CONFIRMED',
          observedAt: T1,
          value: 'corrected',
        },
        user,
      ),
  };
}

/** The statuses a stored fact in `from` can end in through any operation. */
function reachable(from: FactStatus): ReadonlySet<FactStatus> {
  const { aggregate: base } = fixture();
  const { aggregate, fact } = withFactAt(base, from);
  const reached = new Set<FactStatus>([from]);
  for (const move of Object.values(movesOf(aggregate, fact))) {
    try {
      const status = statusIn(move(), fact.id);
      if (status !== undefined) reached.add(status);
    } catch {
      // refused: the fact stays where it is
    }
  }
  return reached;
}

describe('AC-02: the 7 x 7 in-place table (D4)', () => {
  const LIVE: readonly FactStatus[] = [
    'EXPECTED_TEMPLATE',
    'INFERRED',
    'REPORTED',
    'HUMAN_REVIEWED',
    'TECHNICIAN_CONFIRMED',
  ];
  function expectedKind(from: FactStatus, to: FactStatus): string {
    if (from === to) return 'unchanged';
    if (from === 'SUPERSEDED') return 'refused';
    if (to === 'SUPERSEDED') return 'supersede';
    if (to === 'DISPUTED' && LIVE.includes(from)) return 'dispute';
    return 'refused';
  }

  for (const from of FACT_STATUSES) {
    for (const to of FACT_STATUSES) {
      test(`${from} -> ${to}: ${expectedKind(from, to)}`, () => {
        const kind = expectedKind(from, to);
        expect(factStatusChange(from, to) ?? 'refused').toBe(kind);
        if (from === to) return;
        const { aggregate: base } = fixture();
        const { aggregate, fact } = withFactAt(base, from);
        const snapshot = structuredClone(aggregate);
        if (to === 'DISPUTED' || to === 'SUPERSEDED') {
          const moves = movesOf(aggregate, fact);
          const move =
            to === 'DISPUTED'
              ? moves.disputeFact
              : confirmationRank(fact.provenance.status) === 0
                ? moves.supersedeFact
                : moves.confirmTechnicianCorrected;
          if (move === undefined) throw new Error('no move');
          if (kind === 'refused') {
            const error = refusal(move);
            expect(error.code).toBe('HOME_FACT_TRANSITION_INVALID');
            expect(error.details?.current_status).toBe(from);
          } else {
            expect(statusIn(move(), fact.id)).toBe(to);
          }
        } else {
          // no operation moves a stored fact to any other status
          expect(reachable(from).has(to)).toBe(false);
        }
        expect(aggregate).toEqual(snapshot);
      });
    }
  }
});

describe('AC-02: creation over 9 sources x 7 statuses (D4)', () => {
  const ALLOWED: Readonly<Record<SourceType, readonly FactStatus[]>> = {
    USER_PROVIDED: ['REPORTED'],
    DOCUMENT_EXTRACTED: ['EXPECTED_TEMPLATE', 'INFERRED'],
    BUILDER_TEMPLATE: ['EXPECTED_TEMPLATE'],
    MANUFACTURER_DATA: ['EXPECTED_TEMPLATE', 'INFERRED'],
    PARTNER_DATA: ['EXPECTED_TEMPLATE', 'INFERRED'],
    AI_INFERRED: ['EXPECTED_TEMPLATE', 'INFERRED'],
    HUMAN_REVIEWED: ['HUMAN_REVIEWED'],
    TECHNICIAN_CONFIRMED: ['TECHNICIAN_CONFIRMED'],
    SYSTEM_DERIVED: ['EXPECTED_TEMPLATE', 'INFERRED'],
  };
  const CONFIRMING: readonly SourceType[] = ['HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED'];
  const { aggregate } = fixture();
  const record = (sourceType: SourceType, status: FactStatus, actor: unknown) =>
    recordFact(
      aggregate,
      {
        factId: newId(),
        subject: { type: 'property' },
        attribute: 'probe',
        value: 1,
        assertion: { sourceType, status, observedAt: T1 },
      },
      actor,
      { registry: TEST_REGISTRY },
    );

  for (const sourceType of SOURCE_TYPES) {
    for (const status of FACT_STATUSES) {
      const allowed = ALLOWED[sourceType].includes(status);
      test(`${sourceType} asserting ${status}: ${allowed ? 'created at that status' : 'HOME_FACT_SOURCE_INVALID'}`, () => {
        if (allowed) {
          const result = record(sourceType, status, user);
          const fact = result.state.facts.at(-1);
          expect(fact?.status).toBe(status);
          expect(fact?.provenance.status).toBe(status);
          expect(result.transition.facts).toEqual([{ factId: fact?.id, from: null, to: status }]);
        } else {
          expect(refusal(() => record(sourceType, status, user)).code).toBe(
            'HOME_FACT_SOURCE_INVALID',
          );
        }
        // a non-user actor: a confirming source is never attributed to it; otherwise D15
        expect(refusal(() => record(sourceType, status, TEST_JOB_ACTOR)).code).toBe(
          CONFIRMING.includes(sourceType)
            ? 'HOME_FACT_CONFIRMATION_ACTOR_INVALID'
            : 'HOME_ACTOR_INVALID',
        );
      });
    }
  }

  test('the status defaults to the source usual initial status', () => {
    const at = (sourceType: SourceType) =>
      recordFact(
        aggregate,
        {
          factId: newId(),
          subject: { type: 'property' },
          attribute: 'probe',
          value: 1,
          assertion: { sourceType, observedAt: T1 },
        },
        user,
      ).state.facts.at(-1)?.status;
    expect(at('USER_PROVIDED')).toBe('REPORTED');
    expect(at('BUILDER_TEMPLATE')).toBe('EXPECTED_TEMPLATE');
    expect(at('AI_INFERRED')).toBe('INFERRED');
    expect(at('TECHNICIAN_CONFIRMED')).toBe('TECHNICIAN_CONFIRMED');
  });
});

describe('SUPERSEDED is final', () => {
  test('every operation on a superseded fact is HOME_FACT_TRANSITION_INVALID', () => {
    const { aggregate: base } = fixture();
    const { aggregate, fact } = withFactAt(base, 'SUPERSEDED');
    for (const [name, move] of Object.entries(movesOf(aggregate, fact))) {
      const error = refusal(move);
      expect(error.code, name).toBe('HOME_FACT_TRANSITION_INVALID');
      expect(error.details).toEqual({
        current_status: 'SUPERSEDED',
        operation: name.startsWith('confirm') ? 'confirmFact' : name,
      });
    }
  });

  test('identifyEquipment supersedes the current identifier, never a superseded one', () => {
    const { aggregate, ids } = fixture();
    const first = identifyEquipment(
      aggregate,
      {
        equipmentId: ids.equipmentId,
        identifierType: 'serial',
        value: 'SN-2',
        factId: newId(),
        assertion: userAssertion,
      },
      user,
    );
    const saved = reload(aggregate, first.state);
    const second = identifyEquipment(
      saved,
      {
        equipmentId: ids.equipmentId,
        identifierType: 'serial',
        value: 'SN-3',
        factId: newId(),
        assertion: userAssertion,
      },
      user,
    );
    const firstNew = first.transition.facts.at(-1)?.factId;
    expect(second.transition.facts).toEqual([
      { factId: firstNew, from: 'REPORTED', to: 'SUPERSEDED' },
      { factId: second.transition.facts.at(-1)?.factId, from: null, to: 'REPORTED' },
    ]);
    expect(statusIn(second, ids.serialFactId)).toBe('SUPERSEDED');
  });
});

describe('AC-02: precedence (D8; OD-HOME-003-03 safe default)', () => {
  test('supersedeFact on a fact asserted as confirmed is refused, disputed or not', () => {
    for (const status of ['HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED'] as const) {
      const { aggregate: base } = fixture();
      const { aggregate, fact } = withFactAt(base, status);
      expect(refusal(movesOf(aggregate, fact).supersedeFact ?? (() => 0)).code).toBe(
        'HOME_FACT_TRANSITION_INVALID',
      );
      const disputed = disputeFact(aggregate, { factId: fact.id, disputedAt: T1 }, user);
      const saved = reload(aggregate, disputed.state);
      const stored = saved.facts.find((item) => item.id === fact.id);
      if (stored === undefined) throw new Error('fixture');
      expect(stored.status).toBe('DISPUTED');
      expect(refusal(movesOf(saved, stored).supersedeFact ?? (() => 0)).code).toBe(
        'HOME_FACT_TRANSITION_INVALID',
      );
    }
  });

  test('confirmFact ranks: above the target, or equal with a corrected value', () => {
    const { aggregate: base } = fixture();
    const human = withFactAt(base, 'HUMAN_REVIEWED');
    const technician = withFactAt(base, 'TECHNICIAN_CONFIRMED');
    const confirm = (
      aggregate: PropertyAggregate,
      factId: string,
      sourceType: SourceType,
      value?: string,
    ) =>
      confirmFact(
        aggregate,
        {
          factId,
          successorId: newId(),
          sourceType,
          observedAt: T1,
          ...(value === undefined ? {} : { value }),
        },
        user,
      );
    // below the target's rank
    expect(
      refusal(() => confirm(technician.aggregate, technician.fact.id, 'HUMAN_REVIEWED', 'x')).code,
    ).toBe('HOME_FACT_TRANSITION_INVALID');
    // equal rank without a correction, or with the same value
    expect(refusal(() => confirm(human.aggregate, human.fact.id, 'HUMAN_REVIEWED')).code).toBe(
      'HOME_FACT_TRANSITION_INVALID',
    );
    expect(
      refusal(() => confirm(human.aggregate, human.fact.id, 'HUMAN_REVIEWED', MARKERS.value)).code,
    ).toBe('HOME_FACT_TRANSITION_INVALID');
    // equal rank with a correction, and above the target's rank
    expect(
      statusIn(confirm(human.aggregate, human.fact.id, 'HUMAN_REVIEWED', 'fixed'), human.fact.id),
    ).toBe('SUPERSEDED');
    expect(
      statusIn(confirm(human.aggregate, human.fact.id, 'TECHNICIAN_CONFIRMED'), human.fact.id),
    ).toBe('SUPERSEDED');
    expect(
      statusIn(
        confirm(technician.aggregate, technician.fact.id, 'TECHNICIAN_CONFIRMED', 'fixed'),
        technician.fact.id,
      ),
    ).toBe('SUPERSEDED');
  });

  test('identifyEquipment over a confirmed identifier by a weaker source is refused', () => {
    const { aggregate: base, ids } = fixture();
    const confirmed = confirmFact(
      base,
      {
        factId: ids.serialFactId,
        successorId: newId(),
        sourceType: 'TECHNICIAN_CONFIRMED',
        observedAt: T1,
      },
      user,
    );
    const saved = reload(base, confirmed.state);
    const error = refusal(() =>
      identifyEquipment(
        saved,
        {
          equipmentId: ids.equipmentId,
          identifierType: 'serial',
          value: 'SN-9',
          factId: newId(),
          assertion: { sourceType: 'AI_INFERRED', observedAt: T1 },
        },
        user,
      ),
    );
    expect(error.code).toBe('HOME_FACT_TRANSITION_INVALID');
    expect(error.details).toEqual({
      current_status: 'TECHNICIAN_CONFIRMED',
      operation: 'identifyEquipment',
    });
  });
});

describe('AC-05: inference never becomes confirmed truth except through a user confirmation', () => {
  const { aggregate, ids } = fixture();

  test('an AI_INFERRED fact reaches no confirmed status in place', () => {
    const reached = reachable('INFERRED');
    expect(reached.has('HUMAN_REVIEWED')).toBe(false);
    expect(reached.has('TECHNICIAN_CONFIRMED')).toBe(false);
  });

  test('a confirming successor outside confirmFact is HOME_FACT_SOURCE_INVALID', () => {
    for (const sourceType of ['HUMAN_REVIEWED', 'TECHNICIAN_CONFIRMED'] as const) {
      expect(
        refusal(() =>
          supersedeFact(
            aggregate,
            {
              factId: ids.yearFactId,
              successor: {
                factId: newId(),
                value: 2001,
                assertion: { sourceType, observedAt: T1 },
              },
            },
            user,
          ),
        ).code,
      ).toBe('HOME_FACT_SOURCE_INVALID');
      // the model identifier exists (DOCUMENT_EXTRACTED), so this is a supersession
      expect(
        refusal(() =>
          identifyEquipment(
            aggregate,
            {
              equipmentId: ids.equipmentId,
              identifierType: 'model',
              value: 'M-2',
              factId: newId(),
              assertion: { sourceType, observedAt: T1 },
            },
            user,
          ),
        ).code,
      ).toBe('HOME_FACT_SOURCE_INVALID');
    }
  });

  test('confirmFact by anonymous or any system actor is HOME_FACT_CONFIRMATION_ACTOR_INVALID, on an archived property too', () => {
    const archived = fixture({ status: 'ARCHIVED' });
    for (const [target, factId] of [
      [aggregate, ids.yearFactId],
      [archived.aggregate, archived.ids.yearFactId],
    ] as const) {
      for (const actor of [ANONYMOUS_ACTOR, TEST_JOB_ACTOR, UNREGISTERED_SYSTEM_ACTOR, null]) {
        const error = refusal(() =>
          confirmFact(
            target,
            { factId, successorId: newId(), sourceType: 'HUMAN_REVIEWED', observedAt: T1 },
            actor,
            { registry: TEST_REGISTRY },
          ),
        );
        expect(error.code).toBe('HOME_FACT_CONFIRMATION_ACTOR_INVALID');
      }
    }
  });

  test('recordFact or identifyEquipment with a confirming source from a non-user is refused the same', () => {
    for (const actor of [ANONYMOUS_ACTOR, TEST_JOB_ACTOR, UNREGISTERED_SYSTEM_ACTOR]) {
      const assertion = { sourceType: 'TECHNICIAN_CONFIRMED', observedAt: T1 } as const;
      expect(
        refusal(() =>
          recordFact(
            aggregate,
            {
              factId: newId(),
              subject: { type: 'property' },
              attribute: 'probe',
              value: 1,
              assertion,
            },
            actor,
            { registry: TEST_REGISTRY },
          ),
        ).code,
      ).toBe('HOME_FACT_CONFIRMATION_ACTOR_INVALID');
    }
  });

  test('confirmFact by a user: a successor with the confirming source and the user, superseding the target', () => {
    const reviewer = userActor();
    const successorId = newId();
    const result = confirmFact(
      aggregate,
      {
        factId: ids.yearFactId,
        successorId,
        sourceType: 'HUMAN_REVIEWED',
        observedAt: T1,
        confidence: 0.4,
      },
      reviewer,
    );
    const successor = result.state.facts.find((fact) => fact.id === successorId);
    expect(successor).toEqual({
      id: successorId,
      subject: { type: 'property' },
      attribute: 'year_built',
      value: 1998,
      status: 'HUMAN_REVIEWED',
      provenance: {
        sourceType: 'HUMAN_REVIEWED',
        sourceReference: null,
        observedAt: T1,
        confidence: 0.4,
        status: 'HUMAN_REVIEWED',
        createdBy: reviewer,
        supersedesFactId: ids.yearFactId,
      },
    });
    expect(statusIn(result, ids.yearFactId)).toBe('SUPERSEDED');
    expect(result.transition).toEqual({
      operation: 'confirmFact',
      propertyId: aggregate.property.id,
      versionRead: 3,
      propertyStatus: { from: 'ACTIVE', to: 'ACTIVE' },
      facts: [
        { factId: ids.yearFactId, from: 'INFERRED', to: 'SUPERSEDED' },
        { factId: successorId, from: null, to: 'HUMAN_REVIEWED' },
      ],
      sourceType: 'HUMAN_REVIEWED',
      actor: reviewer,
    });
    // the stored target is untouched: a confirmation is a new fact (invariant 2)
    expect(aggregate.facts.find((fact) => fact.id === ids.yearFactId)?.status).toBe('INFERRED');
  });

  test('confirmFact with a non-confirming source is HOME_FACT_SOURCE_INVALID', () => {
    for (const sourceType of ['USER_PROVIDED', 'AI_INFERRED'] as const) {
      expect(
        refusal(() =>
          confirmFact(
            aggregate,
            { factId: ids.yearFactId, successorId: newId(), sourceType, observedAt: T1 },
            user,
          ),
        ).code,
      ).toBe('HOME_FACT_SOURCE_INVALID');
    }
  });

  test('confirmFact of an identifier copies its identifier, or records the corrected one', () => {
    const kept = confirmFact(
      aggregate,
      {
        factId: ids.serialFactId,
        successorId: newId(),
        sourceType: 'TECHNICIAN_CONFIRMED',
        observedAt: T1,
      },
      user,
    );
    expect(kept.state.identifiers.at(-1)).toMatchObject({
      equipmentId: ids.equipmentId,
      identifierType: 'serial',
      value: MARKERS.serial,
    });
    expect(kept.state.facts.at(-1)?.value).toBeNull();
    const fixed = confirmFact(
      aggregate,
      {
        factId: ids.serialFactId,
        successorId: newId(),
        sourceType: 'TECHNICIAN_CONFIRMED',
        observedAt: T1,
        value: 'SN-CORRECTED',
      },
      user,
    );
    expect(fixed.state.identifiers.at(-1)?.value).toBe('SN-CORRECTED');
    // the stored identifier row stays
    expect(fixed.state.identifiers.filter((item) => item.value === MARKERS.serial)).toHaveLength(1);
  });

  test('confirmFact of an unknown fact is HOME_FACT_NOT_FOUND', () => {
    expect(
      refusal(() =>
        confirmFact(
          aggregate,
          { factId: newId(), successorId: newId(), sourceType: 'HUMAN_REVIEWED', observedAt: T1 },
          user,
        ),
      ).code,
    ).toBe('HOME_FACT_NOT_FOUND');
  });
});

describe('AC-07: a homeowner statement never reads as confirmed, inferred or template', () => {
  test('USER_PROVIDED facts start REPORTED and assert nothing else', () => {
    const { aggregate } = fixture();
    const recorded = recordFact(
      aggregate,
      {
        factId: newId(),
        subject: { type: 'property' },
        attribute: 'stories',
        value: 2,
        assertion: userAssertion,
      },
      user,
    );
    expect(recorded.state.facts.at(-1)?.status).toBe('REPORTED');
    for (const status of FACT_STATUSES.filter((item) => item !== 'REPORTED')) {
      expect(
        refusal(() =>
          recordFact(
            aggregate,
            {
              factId: newId(),
              subject: { type: 'property' },
              attribute: 'stories',
              value: 2,
              assertion: { ...userAssertion, status },
            },
            user,
          ),
        ).code,
      ).toBe('HOME_FACT_SOURCE_INVALID');
    }
  });

  test('a user fact moves only to DISPUTED or SUPERSEDED, and its category stays USER_PROVIDED', () => {
    const reached = reachable('REPORTED');
    expect([...reached].sort()).toEqual(['DISPUTED', 'REPORTED', 'SUPERSEDED']);
    for (const status of reached)
      expect(factCategory('USER_PROVIDED', status)).toBe('USER_PROVIDED');
  });
});

describe('AC-09: identification is supersession', () => {
  test('a second serial supersedes the first; the first identifier row stays; the model is untouched', () => {
    const { aggregate, ids } = fixture();
    const factId = newId();
    const result = identifyEquipment(
      aggregate,
      {
        equipmentId: ids.equipmentId,
        identifierType: 'serial',
        value: 'SN-NEW',
        factId,
        assertion: userAssertion,
      },
      user,
    );
    expect(statusIn(result, ids.serialFactId)).toBe('SUPERSEDED');
    expect(statusIn(result, ids.modelFactId)).toBe('INFERRED');
    const successor = result.state.facts.find((fact) => fact.id === factId);
    expect(successor).toMatchObject({
      subject: { type: 'equipment', equipmentId: ids.equipmentId },
      attribute: 'identifier.serial',
      value: null,
      status: 'REPORTED',
      provenance: { supersedesFactId: ids.serialFactId },
    });
    expect(result.state.identifiers.map((item) => [item.identifierType, item.value])).toEqual([
      ['model', MARKERS.model],
      ['serial', MARKERS.serial],
      ['serial', 'SN-NEW'],
    ]);
  });

  test('a technician first serial reading is recorded TECHNICIAN_CONFIRMED with no predecessor', () => {
    const { aggregate, ids } = fixture();
    const added = addEquipment(
      aggregate,
      {
        equipmentId: newId(),
        systemId: ids.systemId,
        categoryKey: 'tankless_water_heater',
        categoryFactId: newId(),
        assertion: userAssertion,
      },
      user,
    );
    const saved = reload(aggregate, added.state);
    const equipmentId = saved.equipment.at(-1)?.id ?? '';
    const technician = userActor();
    const result = identifyEquipment(
      saved,
      {
        equipmentId,
        identifierType: 'serial',
        value: 'SN-FIRST',
        factId: newId(),
        assertion: { sourceType: 'TECHNICIAN_CONFIRMED', observedAt: T1 },
      },
      technician,
    );
    expect(result.state.facts.at(-1)).toMatchObject({
      status: 'TECHNICIAN_CONFIRMED',
      provenance: { createdBy: technician, supersedesFactId: null },
    });
    expect(result.transition.facts).toHaveLength(1);
  });

  test('an unknown equipment item is HOME_SUBJECT_NOT_FOUND', () => {
    const { aggregate } = fixture();
    expect(
      refusal(() =>
        identifyEquipment(
          aggregate,
          {
            equipmentId: newId(),
            identifierType: 'model',
            value: 'M',
            factId: newId(),
            assertion: userAssertion,
          },
          user,
        ),
      ).code,
    ).toBe('HOME_SUBJECT_NOT_FOUND');
  });
});

describe('recordFact, disputeFact and supersedeFact rules', () => {
  test('recordFact: a current fact for the subject and attribute is HOME_FACT_CURRENT_EXISTS, disputed too (D5)', () => {
    const { aggregate, ids } = fixture();
    const again = (target: PropertyAggregate) =>
      recordFact(
        target,
        {
          factId: newId(),
          subject: { type: 'property' },
          attribute: 'roof_material',
          value: 'metal',
          assertion: userAssertion,
        },
        user,
      );
    expect(refusal(() => again(aggregate)).code).toBe('HOME_FACT_CURRENT_EXISTS');
    const disputed = reload(
      aggregate,
      disputeFact(aggregate, { factId: ids.roofFactId, disputedAt: T1 }, user).state,
    );
    expect(refusal(() => again(disputed)).code).toBe('HOME_FACT_CURRENT_EXISTS');
    // the same attribute of another subject is independent
    expect(
      recordFact(
        aggregate,
        {
          factId: newId(),
          subject: { type: 'system', systemId: ids.systemId },
          attribute: 'roof_material',
          value: 'metal',
          assertion: userAssertion,
        },
        user,
      ).state.facts.at(-1)?.status,
    ).toBe('REPORTED');
  });

  test('recordFact: an unknown system or item is HOME_SUBJECT_NOT_FOUND; an identifier attribute a TypeError', () => {
    const { aggregate, ids } = fixture();
    for (const subject of [
      { type: 'system', systemId: newId() },
      { type: 'equipment', equipmentId: newId() },
    ]) {
      expect(
        refusal(() =>
          recordFact(
            aggregate,
            { factId: newId(), subject, attribute: 'age', value: 3, assertion: userAssertion },
            user,
          ),
        ).code,
      ).toBe('HOME_SUBJECT_NOT_FOUND');
    }
    expect(
      thrown(() =>
        recordFact(
          aggregate,
          {
            factId: newId(),
            subject: { type: 'equipment', equipmentId: ids.equipmentId },
            attribute: 'identifier.serial',
            value: null,
            assertion: userAssertion,
          },
          user,
        ),
      ),
    ).toBeInstanceOf(TypeError);
  });

  test('disputeFact records who disputed and when, with a reason key; free text is a TypeError', () => {
    const { aggregate, ids } = fixture();
    const result = disputeFact(
      aggregate,
      { factId: ids.roofFactId, disputedAt: T1, reasonCode: 'wrong_material' },
      user,
    );
    expect(result.state.disputes).toEqual([
      { factId: ids.roofFactId, disputedBy: user, disputedAt: T1, reasonCode: 'wrong_material' },
    ]);
    expect(statusIn(result, ids.roofFactId)).toBe('DISPUTED');
    expect(result.transition.facts).toEqual([
      { factId: ids.roofFactId, from: 'REPORTED', to: 'DISPUTED' },
    ]);
    expect(result.transition.sourceType).toBeNull();
    expect(
      thrown(() =>
        disputeFact(
          aggregate,
          { factId: ids.roofFactId, disputedAt: T1, reasonCode: 'The owner said so' },
          user,
        ),
      ),
    ).toBeInstanceOf(TypeError);
    expect(
      refusal(() => disputeFact(aggregate, { factId: newId(), disputedAt: T1 }, user)).code,
    ).toBe('HOME_FACT_NOT_FOUND');
  });

  test('supersedeFact keeps the subject and attribute and links the successor', () => {
    const { aggregate, ids } = fixture();
    const successorId = newId();
    const result = supersedeFact(
      aggregate,
      {
        factId: ids.roofFactId,
        successor: {
          factId: successorId,
          value: 'tile',
          assertion: { sourceType: 'BUILDER_TEMPLATE', observedAt: T1 },
        },
      },
      user,
    );
    expect(result.state.facts.at(-1)).toMatchObject({
      id: successorId,
      subject: { type: 'property' },
      attribute: 'roof_material',
      value: 'tile',
      status: 'EXPECTED_TEMPLATE',
      provenance: { sourceType: 'BUILDER_TEMPLATE', supersedesFactId: ids.roofFactId },
    });
    expect(statusIn(result, ids.roofFactId)).toBe('SUPERSEDED');
  });

  test('a category correction holds a category of the subject kind that fits its system (D8)', () => {
    const { aggregate } = fixture();
    const categoryOf = (type: 'system' | 'equipment') => {
      const fact = aggregate.facts.find(
        (item) => item.subject.type === type && item.attribute === 'category',
      );
      if (fact === undefined) throw new Error('fixture');
      return fact.id;
    };
    const correct = (factId: string, value: string) =>
      supersedeFact(
        aggregate,
        { factId, successor: { factId: newId(), value, assertion: userAssertion } },
        user,
      );
    expect(refusal(() => correct(categoryOf('equipment'), 'furnace')).code).toBe(
      'HOME_EQUIPMENT_CATEGORY_MISMATCH',
    );
    expect(
      correct(categoryOf('equipment'), 'tankless_water_heater').state.facts.at(-1)?.value,
    ).toBe('tankless_water_heater');
    expect(correct(categoryOf('equipment'), 'other').state.facts.at(-1)?.value).toBe('other');
    expect(thrown(() => correct(categoryOf('equipment'), 'water_heating'))).toBeInstanceOf(
      TypeError,
    );
    expect(thrown(() => correct(categoryOf('system'), 'furnace'))).toBeInstanceOf(TypeError);
    expect(correct(categoryOf('system'), 'plumbing').state.facts.at(-1)?.value).toBe('plumbing');
  });

  test('supersedeFact on an identifier fact is a TypeError: identification is identifyEquipment', () => {
    const { aggregate, ids } = fixture();
    expect(
      thrown(() =>
        supersedeFact(
          aggregate,
          {
            factId: ids.serialFactId,
            successor: { factId: newId(), value: null, assertion: userAssertion },
          },
          user,
        ),
      ),
    ).toBeInstanceOf(TypeError);
  });

  test('a successor id already used by a fact of the property is a TypeError', () => {
    const { aggregate, ids } = fixture();
    expect(
      thrown(() =>
        supersedeFact(
          aggregate,
          {
            factId: ids.roofFactId,
            successor: { factId: ids.yearFactId, value: 'x', assertion: userAssertion },
          },
          user,
        ),
      ),
    ).toBeInstanceOf(TypeError);
  });
});

describe('review fixes: a disputed confirmed fact can be re-affirmed (D5, D7)', () => {
  /** `aggregate` saved after disputing `factId`, with the stored fact. */
  const disputed = (aggregate: PropertyAggregate, factId: string) => {
    const saved = reload(aggregate, disputeFact(aggregate, { factId, disputedAt: T1 }, user).state);
    const stored = saved.facts.find((item) => item.id === factId);
    if (stored?.status !== 'DISPUTED') throw new Error('fixture: not disputed');
    return { aggregate: saved, fact: stored };
  };
  const reaffirm = (aggregate: PropertyAggregate, factId: string, sourceType: SourceType) =>
    confirmFact(aggregate, { factId, successorId: newId(), sourceType, observedAt: T1 }, user);

  test('a disputed TECHNICIAN_CONFIRMED serial is resolved by a technician keeping its value', () => {
    const { aggregate: base, ids } = fixture();
    const confirmedId = newId();
    const confirmed = reload(
      base,
      confirmFact(
        base,
        {
          factId: ids.serialFactId,
          successorId: confirmedId,
          sourceType: 'TECHNICIAN_CONFIRMED',
          observedAt: T1,
        },
        user,
      ).state,
    );
    const target = disputed(confirmed, confirmedId);
    const result = reaffirm(target.aggregate, confirmedId, 'TECHNICIAN_CONFIRMED');
    expect(statusIn(result, confirmedId)).toBe('SUPERSEDED');
    const successor = result.state.facts.at(-1);
    expect(successor).toMatchObject({
      status: 'TECHNICIAN_CONFIRMED',
      provenance: { sourceType: 'TECHNICIAN_CONFIRMED', supersedesFactId: confirmedId },
    });
    expect(result.state.identifiers.at(-1)).toMatchObject({
      factId: successor?.id,
      identifierType: 'serial',
      value: MARKERS.serial,
    });
    // a weaker confirmation still cannot resolve it (D8 precedence)
    expect(refusal(() => reaffirm(target.aggregate, confirmedId, 'HUMAN_REVIEWED')).code).toBe(
      'HOME_FACT_TRANSITION_INVALID',
    );
  });

  test('a disputed HUMAN_REVIEWED fact is resolved by a reviewer keeping its value', () => {
    const { aggregate: base } = fixture();
    const human = withFactAt(base, 'HUMAN_REVIEWED');
    const target = disputed(human.aggregate, human.fact.id);
    const result = reaffirm(target.aggregate, human.fact.id, 'HUMAN_REVIEWED');
    expect(statusIn(result, human.fact.id)).toBe('SUPERSEDED');
    expect(result.state.facts.at(-1)).toMatchObject({
      value: MARKERS.value,
      status: 'HUMAN_REVIEWED',
      provenance: { sourceType: 'HUMAN_REVIEWED', supersedesFactId: human.fact.id },
    });
    // not disputed: an equal-rank confirmation still needs a corrected value (D7)
    expect(refusal(() => reaffirm(human.aggregate, human.fact.id, 'HUMAN_REVIEWED')).code).toBe(
      'HOME_FACT_TRANSITION_INVALID',
    );
  });
});

describe('review fixes: the confirmation actor rule reads the operation own assertion (D4)', () => {
  const { aggregate, ids } = fixture();
  const confirming = { sourceType: 'TECHNICIAN_CONFIRMED', observedAt: T1 } as const;
  /** A stray `successor` key, as a spread request body could carry. */
  const stray = { successor: {} };

  test('a stray successor key never skips HOME_FACT_CONFIRMATION_ACTOR_INVALID', () => {
    const calls: Readonly<Record<string, () => unknown>> = {
      recordFact: () =>
        recordFact(
          aggregate,
          {
            factId: newId(),
            subject: { type: 'property' },
            attribute: 'probe',
            value: 1,
            assertion: confirming,
            ...stray,
          },
          TEST_JOB_ACTOR,
          { registry: TEST_REGISTRY },
        ),
      identifyEquipment: () =>
        identifyEquipment(
          aggregate,
          {
            equipmentId: ids.equipmentId,
            identifierType: 'serial',
            value: 'SN-2',
            factId: newId(),
            assertion: confirming,
            ...stray,
          },
          TEST_JOB_ACTOR,
          { registry: TEST_REGISTRY },
        ),
      addPropertySystem: () =>
        addPropertySystem(
          aggregate,
          {
            systemId: newId(),
            categoryKey: 'electrical',
            categoryFactId: newId(),
            assertion: confirming,
            ...stray,
          },
          TEST_JOB_ACTOR,
          { registry: TEST_REGISTRY },
        ),
      addEquipment: () =>
        addEquipment(
          aggregate,
          {
            equipmentId: newId(),
            systemId: ids.systemId,
            categoryKey: 'tank_water_heater',
            categoryFactId: newId(),
            assertion: confirming,
            ...stray,
          },
          TEST_JOB_ACTOR,
          { registry: TEST_REGISTRY },
        ),
    };
    for (const [name, call] of Object.entries(calls)) {
      expect(refusal(call).code, name).toBe('HOME_FACT_CONFIRMATION_ACTOR_INVALID');
    }
  });

  test('provenanceOf refuses a confirming source from a non-user actor on its own', () => {
    for (const actor of [TEST_JOB_ACTOR, UNREGISTERED_SYSTEM_ACTOR]) {
      expect(
        refusal(() => provenanceOf(confirming, actor, null, 'recordFact', 'input.assertion')).code,
      ).toBe('HOME_FACT_CONFIRMATION_ACTOR_INVALID');
    }
    expect(provenanceOf(confirming, user, null, 'recordFact', 'input.assertion').createdBy).toEqual(
      user,
    );
  });
});

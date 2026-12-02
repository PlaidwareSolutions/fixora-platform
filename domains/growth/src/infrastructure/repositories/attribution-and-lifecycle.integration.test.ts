import * as testing from '@fixora/platform-database/testing';
import { createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { attributionRepository as attributions } from './attribution-repository.js';
import { audienceRepository } from './audience-repository.js';
import {
  NEEDLE_PROPERTY,
  NEEDLE_SEGMENT_VALUE,
  NEEDLE_USER,
  appRejection,
  at,
  createRunContext,
  later,
  newId,
  refusal,
  useTestDatabase,
} from './growth.test-support.js';
import { lifecycleRepository as lifecycle } from './lifecycle-repository.js';
import { operationRepository as operations } from './operation-repository.js';
import { recipientRepository } from './recipient-repository.js';

/**
 * AC-2 of FIX-GROW-001: the Attribution and LifecycleState aggregates and the operation keys
 * against a real PostgreSQL (decisions D-1, D-12, D-13, D-14; invariant 5; OD-W9-26 A), and the
 * log rule of D-18: no person reference or segment value reaches a log line, even when a write is
 * refused.
 */
describe('FIX-GROW-001: the attribution, lifecycle and operation repositories', () => {
  const sink = createMemorySink();
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll }, sink);

  const recipientOf = async () => {
    const { run } = await inTx((tx) => createRunContext(tx));
    return (
      await inTx((tx) =>
        recipientRepository.createRecipient(tx, {
          campaignRunId: run.id,
          recipientUserId: newId(),
          propertyId: null,
        }),
      )
    ).recipient;
  };

  test('an attribution is a derived fact recorded once per event per recipient, and append only (invariant 5)', async () => {
    const recipient = await recipientOf();
    const event = newId();
    const first = await inTx((tx) =>
      attributions.recordAttribution(tx, {
        campaignRecipientId: recipient.id,
        sourceEventId: event,
        sourceEventType: 'SERVICE_REQUEST_SUBMITTED',
        occurredAt: later(60),
      }),
    );
    expect(first.created).toBe(true);
    expect(first.attribution).toMatchObject({
      campaignRecipientId: recipient.id,
      sourceEventId: event,
      sourceEventType: 'SERVICE_REQUEST_SUBMITTED',
      occurredAt: later(60),
    });
    const redelivered = await inTx((tx) =>
      attributions.recordAttribution(tx, {
        campaignRecipientId: recipient.id,
        sourceEventId: event,
        sourceEventType: 'SERVICE_REQUEST_SUBMITTED',
        occurredAt: later(90),
      }),
    );
    expect(redelivered).toEqual({ attribution: first.attribution, created: false });
    expect(await inTx((tx) => attributions.listAttributions(tx, recipient.id))).toEqual([
      first.attribution,
    ]);
    const raw = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO growth.attributions
             (campaign_recipient_id, source_event_id, source_event_type, occurred_at)
           VALUES ($1, $2, 'JOB_COMPLETED', now())`,
          [recipient.id, event],
        ),
      ),
    );
    expect(raw.constraint).toBe('attributions_event_key');
    expect(
      (
        await refusal(
          inTx((tx) =>
            tx.query(
              "UPDATE growth.attributions SET source_event_type = 'JOB_COMPLETED' WHERE id = $1",
              [first.attribution.id],
            ),
          ),
        )
      ).constraint,
    ).toBe('attributions_append_only');
    // FIX-GROW-004 D-7: a DELETE is admitted on the ADR-0017 erasure path alone
    expect(
      (
        await refusal(
          inTx((tx) =>
            tx.query('DELETE FROM growth.attributions WHERE id = $1', [first.attribution.id]),
          ),
        )
      ).constraint,
    ).toBe('attributions_no_delete');
    const unknownRecipient = await refusal(
      inTx((tx) =>
        attributions.recordAttribution(tx, {
          campaignRecipientId: newId(),
          sourceEventId: newId(),
          sourceEventType: 'JOB_COMPLETED',
          occurredAt: at,
        }),
      ),
    );
    expect(unknownRecipient.constraint).toBe('attributions_campaign_recipient_id_fkey');
    await expect(
      inTx((tx) =>
        attributions.recordAttribution(tx, {
          campaignRecipientId: recipient.id,
          sourceEventId: newId(),
          sourceEventType: 'job completed',
          occurredAt: at,
        }),
      ),
    ).rejects.toThrow(/^recordAttribution: sourceEventType must be/);
  });

  test('a lifecycle state is one row per person, created idempotently, moved only from the state the caller read (OD-W9-26 A)', async () => {
    const user = newId();
    const created = await inTx((tx) =>
      lifecycle.createLifecycleState(tx, { userId: user, state: 'REGISTERED' }),
    );
    expect(created.created).toBe(true);
    expect(created.lifecycleState).toMatchObject({ userId: user, state: 'REGISTERED' });
    const again = await inTx((tx) =>
      lifecycle.createLifecycleState(tx, { userId: user, state: 'PROPERTY_CREATED' }),
    );
    expect(again).toEqual({ lifecycleState: created.lifecycleState, created: false });
    const moved = await inTx((tx) =>
      lifecycle.saveLifecycleState(tx, {
        userId: user,
        expectedState: 'REGISTERED',
        state: 'PROPERTY_CREATED',
      }),
    );
    expect(moved.state).toBe('PROPERTY_CREATED');
    expect(moved.stateChangedAt.getTime()).toBeGreaterThanOrEqual(
      created.lifecycleState.stateChangedAt.getTime(),
    );
    const stale = await appRejection(
      inTx((tx) =>
        lifecycle.saveLifecycleState(tx, {
          userId: user,
          expectedState: 'REGISTERED',
          state: 'FIRST_DIAGNOSIS',
        }),
      ),
    );
    expect(stale.code).toBe('GROWTH_WRITE_CONFLICT');
    expect(await inTx((tx) => lifecycle.loadLifecycleState(tx, user))).toEqual(moved);
    // review m-3: a move to the state already held is refused before any statement
    await expect(
      inTx((tx) =>
        lifecycle.saveLifecycleState(tx, {
          userId: user,
          expectedState: 'PROPERTY_CREATED',
          state: 'PROPERTY_CREATED',
        }),
      ),
    ).rejects.toThrow(/^saveLifecycleState: state must be a state other than expectedState/);
    expect(await inTx((tx) => lifecycle.loadLifecycleState(tx, user))).toEqual(moved);
    const missing = await appRejection(
      inTx((tx) =>
        lifecycle.saveLifecycleState(tx, {
          userId: newId(),
          expectedState: 'REGISTERED',
          state: 'FIRST_DIAGNOSIS',
        }),
      ),
    );
    expect(missing.code).toBe('GROWTH_LIFECYCLE_STATE_NOT_FOUND');
    expect(await inTx((tx) => lifecycle.loadLifecycleState(tx, newId()))).toBeUndefined();
    for (const [sql, constraint] of [
      [
        "INSERT INTO growth.lifecycle_states (user_id, state) VALUES ($1, 'REGISTERED')",
        'lifecycle_states_user_key',
      ],
      [
        "UPDATE growth.lifecycle_states SET state = 'CHURN_RISK' WHERE user_id = $1",
        'lifecycle_states_state_check',
      ],
      [
        'UPDATE growth.lifecycle_states SET user_id = gen_random_uuid() WHERE user_id = $1',
        'lifecycle_states_identity_fixed',
      ],
      ['DELETE FROM growth.lifecycle_states WHERE user_id = $1', 'lifecycle_states_no_delete'],
    ] as const) {
      expect((await refusal(inTx((tx) => tx.query(sql, [user])))).constraint, sql).toBe(constraint);
    }
  });

  test('an operation id is recorded once per aggregate; the command it named is read back (D-14)', async () => {
    const aggregate = { type: 'Campaign', id: newId() } as const;
    const operationId = newId();
    expect(
      await inTx((tx) => operations.recordOperation(tx, aggregate, operationId, 'createCampaign')),
    ).toEqual({ recorded: true });
    expect(
      await inTx((tx) => operations.recordOperation(tx, aggregate, operationId, 'scheduleRun')),
    ).toEqual({ recorded: false });
    expect(await inTx((tx) => operations.commandOf(tx, aggregate, operationId))).toBe(
      'createCampaign',
    );
    expect(
      await inTx((tx) =>
        operations.commandOf(tx, { type: 'CampaignRun', id: aggregate.id }, operationId),
      ),
    ).toBeUndefined();
    const raw = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO growth.aggregate_operations (aggregate_type, aggregate_id, operation_id, command)
           VALUES ('Offer', $1, $2, 'x')`,
          [newId(), newId()],
        ),
      ),
    );
    expect(raw.constraint).toBe('aggregate_operations_aggregate_type_check');
  });

  test('D-18: no person reference or segment value reaches a log line, even from a refused write', async () => {
    const { run } = await inTx((tx) => createRunContext(tx));
    await inTx((tx) =>
      recipientRepository.createRecipient(tx, {
        campaignRunId: run.id,
        recipientUserId: NEEDLE_USER,
        propertyId: NEEDLE_PROPERTY,
      }),
    );
    // PostgreSQL quotes the conflicting key in its detail
    await refusal(
      inTx((tx) =>
        tx.query(
          'INSERT INTO growth.campaign_recipients (campaign_run_id, recipient_user_id, property_id) VALUES ($1, $2, $3)',
          [run.id, NEEDLE_USER, NEEDLE_PROPERTY],
        ),
      ),
    );
    await inTx((tx) =>
      lifecycle.createLifecycleState(tx, { userId: NEEDLE_USER, state: 'REGISTERED' }),
    );
    await refusal(
      inTx((tx) =>
        tx.query("INSERT INTO growth.lifecycle_states (user_id, state) VALUES ($1, 'REGISTERED')", [
          NEEDLE_USER,
        ]),
      ),
    );
    const audience = await inTx((tx) =>
      audienceRepository.createAudienceDefinition(tx, { displayName: 'Needle audience' }),
    );
    await inTx((tx) =>
      audienceRepository.addSegment(tx, audience.id, {
        attribute: 'OPEN_SERVICE_REGION',
        attributeValue: NEEDLE_SEGMENT_VALUE,
      }),
    );
    await refusal(
      inTx((tx) =>
        audienceRepository.addSegment(tx, audience.id, {
          attribute: 'EQUIPMENT_TYPE',
          attributeValue: NEEDLE_SEGMENT_VALUE,
        }),
      ),
    );
    const logged = JSON.stringify(sink.records);
    expect(sink.records.length).toBeGreaterThan(0);
    expect(logged).not.toContain(NEEDLE_USER);
    expect(logged).not.toContain(NEEDLE_PROPERTY);
    expect(logged).not.toContain(NEEDLE_SEGMENT_VALUE);
  });
});

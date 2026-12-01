import { randomUUID } from 'node:crypto';

import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { createOutbox } from '@fixora/platform-outbox';
import { createRecordingTransaction } from '@fixora/platform-outbox/testing';
import { runWithContext } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { GROWTH_EVENTS } from '../../contracts/events.js';
import { campaign, recipient, run } from '../../domain/state-machines/fixtures.test-support.js';
import {
  suppressOnContactEvent,
  CONTACT_EVENT_REASONS,
} from '../../domain/state-machines/recipient-operations.js';
import { contracts } from '../commands/application.test-support.js';
import {
  EVENT_OF_RECORD,
  NO_EVENT,
  RECORDED_OPERATIONS,
  UNDECIDED_EVENT,
  eventOf,
  recipientSuppressedEvent,
  sendRequestedEvent,
} from './growth-events.js';

/**
 * FIX-GROW-004 Part A plan D-1, D-2, D-4, D-5 (no database): the event table decides every record
 * the commands produce; every built event passes the outbox's envelope and schema validation; a
 * builder refuses a row that does not show its fact; the contact-event suppression mints the
 * existing `suppressRecipient` move with the cause's closed reason.
 */
const actor = {
  type: 'system' as const,
  id: systemActorId('growth.process-campaign-recipients', SYSTEM_ACTORS),
};
const outbox = createOutbox({ contracts });
const append = (event: Parameters<typeof outbox.append>[1]) =>
  runWithContext({ correlation_id: randomUUID() }, () =>
    outbox.append(createRecordingTransaction({ rows: [{ id: randomUUID() }] }).tx, event),
  ).catch((error: unknown) => {
    throw new Error(JSON.stringify((error as { details?: unknown }).details), { cause: error });
  });

describe('FIX-GROW-004 D-2: the event table', () => {
  test('every record of the commands is decided, and every registered event is announced by one', () => {
    expect(Object.keys(EVENT_OF_RECORD).sort()).toEqual([...RECORDED_OPERATIONS].sort());
    const announced = new Set(Object.values(EVENT_OF_RECORD));
    for (const event of GROWTH_EVENTS)
      expect(announced.has(event.constant), event.constant).toBe(true);
    for (const value of announced) {
      expect([NO_EVENT, UNDECIDED_EVENT, ...GROWTH_EVENTS.map((e) => e.constant)]).toContain(value);
    }
  });

  test('a record outside the table, or with an undecided event, is a TypeError', () => {
    expect(() =>
      eventOf({ aggregate: 'Campaign', operation: 'renameCampaign' }, actor, {}),
    ).toThrow(TypeError);
    expect(() =>
      eventOf({ aggregate: 'CampaignRecipient', operation: 'recordConversion' }, actor, {}),
    ).toThrow(/undecided/);
    expect(
      eventOf({ aggregate: 'Campaign', operation: 'pauseCampaign' }, actor, {}),
    ).toBeUndefined();
  });
});

describe('FIX-GROW-004 D-1, D-4: the built events pass the registered contracts', () => {
  test('CAMPAIGN_CREATED, _RUN_STARTED, _RECIPIENT_ELIGIBLE and _SUPPRESSED validate in the outbox', async () => {
    const c = campaign('RUNNING');
    const r = run('open');
    for (const event of [
      eventOf({ aggregate: 'Campaign', operation: 'createCampaign' }, actor, {
        campaign: campaign('DRAFT'),
      }),
      eventOf({ aggregate: 'Campaign', operation: 'startCampaignRun' }, actor, {
        campaign: c,
        run: r,
      }),
      eventOf({ aggregate: 'CampaignRecipient', operation: 'markEligible' }, actor, {
        recipient: recipient('ELIGIBLE'),
        run: r,
      }),
      recipientSuppressedEvent(
        actor,
        recipient('SUPPRESSED', { reasonCode: 'ERASURE_REQUESTED' }),
        r,
      ),
    ]) {
      expect(event).toBeDefined();
      if (event !== undefined) await expect(append(event)).resolves.toBeDefined();
    }
  });

  test('CAMPAIGN_SEND_REQUESTED carries exactly the I-1 fields and validates', async () => {
    const propertyId = randomUUID();
    const event = sendRequestedEvent(
      actor,
      recipient('SEND_REQUESTED', { propertyId, consentCheckedAt: new Date() }),
      run('open'),
      campaign('RUNNING'),
    );
    expect(Object.keys(event.payload).sort()).toEqual([
      'campaign_id',
      'campaign_recipient_id',
      'campaign_run_id',
      'campaign_type',
      'property_id',
      'recipient_user_id',
      'requested_at',
    ]);
    expect(event.payload).toMatchObject({
      property_id: propertyId,
      campaign_type: 'SEASONAL_MAINTENANCE_REMINDER',
    });
    await expect(append(event)).resolves.toBeDefined();
  });

  test('a builder refuses a row that does not show its fact', () => {
    expect(() => recipientSuppressedEvent(actor, recipient('ELIGIBLE'), run('open'))).toThrow(
      TypeError,
    );
    expect(() =>
      recipientSuppressedEvent(
        actor,
        recipient('SUPPRESSED', { reasonCode: 'ERASURE_REQUESTED' }),
        run('open', { id: randomUUID() }),
      ),
    ).toThrow(TypeError);
    expect(() =>
      sendRequestedEvent(actor, recipient('ELIGIBLE'), run('open'), campaign('RUNNING')),
    ).toThrow(TypeError);
  });
});

describe("FIX-GROW-004 D-5: suppression on a person's event", () => {
  test("CANDIDATE and ELIGIBLE become SUPPRESSED with the cause's reason; later states have no arrow", () => {
    for (const [cause, reason] of Object.entries(CONTACT_EVENT_REASONS)) {
      for (const from of ['CANDIDATE', 'ELIGIBLE'] as const) {
        const move = suppressOnContactEvent(
          recipient(from),
          cause as keyof typeof CONTACT_EVENT_REASONS,
        );
        expect(move.change).toMatchObject({
          expectedState: from,
          state: 'SUPPRESSED',
          reasonCode: reason,
        });
      }
    }
    for (const from of ['SEND_REQUESTED', 'SENT', 'SUPPRESSED', 'INELIGIBLE'] as const) {
      expect(() =>
        suppressOnContactEvent(recipient(from), 'MARKETING_CONSENT_WITHDRAWN'),
      ).toThrow();
    }
    expect(() => suppressOnContactEvent(recipient('CANDIDATE'), 'SOMETHING_ELSE' as never)).toThrow(
      TypeError,
    );
  });
});

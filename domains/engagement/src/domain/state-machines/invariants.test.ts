import { describe, expect, test } from 'vitest';

import type { DeliveryAttempt, Notification } from '../aggregates/model.js';
import { NOTIFICATION_CATALOGUE } from '../value-objects/catalogue.js';
import {
  DELIVERY_OUTCOMES,
  NOTIFICATION_STATES,
  type NotificationState,
} from '../value-objects/vocabulary.js';
import { classifyOutcome, deliveryEligibility } from './delivery-rules.js';
import {
  OTHER_TEMPLATE_VERSION_ID,
  OTHER_USER,
  RECIPIENT,
  RETRY_POLICY,
  T0,
  attempts,
  consent,
  detailsOf,
  eligibleFacts,
  ineligibleFacts,
  notification,
  outcome,
  preference,
  suppression,
  templateVersion,
} from './fixtures.test-support.js';
import {
  type NotificationResult,
  abandonRetry,
  deliveryOutcomeStep,
  dispatchNotification,
  failNotification,
  failureStep,
  queueNotification,
  recordDelivered,
  recordDeliveryFailed,
  resendNotification,
  retryStep,
  scheduleRetry,
} from './notification-operations.js';
import { NOTIFICATION_MACHINE } from './transitions.js';

/**
 * Invariants 1 to 6 of specification section 6 and the two rules of section 17, each as a pure rule
 * (FIX-ENG-003 plan section 5). One `describe` per rule; each test fails when its rule is removed
 * (break-by-hand record, plan section 10).
 */

const AMBIGUOUS = [null, 'UNKNOWN', 'ACCEPTED', 'SENT', 'delivered', 'DELIVERED ', '', 'OPENED'];
const eligibility = (facts: unknown, n: Notification = notification('QUEUED')) =>
  deliveryEligibility(n, facts, 'test');
const send = (outcomes: (string | null)[], overrides: Record<string, unknown> = {}) => ({
  templateVersion: templateVersion(),
  attempts: attempts(...outcomes),
  facts: eligibleFacts(),
  retryPolicy: RETRY_POLICY,
  ...overrides,
});

describe('invariant 1: consent and preferences are read from Customer & Identity, never a projection', () => {
  test('a fact from any other source is refused, the Engagement projection included', () => {
    for (const source of ['ENGAGEMENT_PROJECTION', 'CLIENT', undefined]) {
      expect(() => eligibility(eligibleFacts({ consent: consent({ source } as never) }))).toThrow(
        /consent.source must be CUSTOMER_IDENTITY/,
      );
      expect(() =>
        eligibility(eligibleFacts({ preference: preference({ source } as never) })),
      ).toThrow(/preference.source must be CUSTOMER_IDENTITY/);
    }
    const projectionRow = {
      userId: RECIPIENT,
      channel: 'IN_APP',
      topic: 'service_updates',
      enabled: true,
      sourceOccurredAt: T0,
    };
    expect(() => eligibility(eligibleFacts({ preference: projectionRow as never }))).toThrow(
      TypeError,
    );
  });
});

describe('invariant 2: the recheck before delivery; no notice is essential (OD-W7-12, OD-W7-18)', () => {
  test('eligible only with no suppression on the channel, granted consent and an enabled preference', () => {
    expect(eligibility(eligibleFacts())).toEqual({ eligible: true });
  });

  test('a suppression on the channel refuses whatever its effective time (no lift, OD-ENG-001-03); one on another channel does not', () => {
    const later = { ...suppression('IN_APP'), effectiveAt: new Date('2099-01-01T00:00:00Z') };
    expect(eligibility(eligibleFacts({ suppressions: [suppression('IN_APP')] }))).toEqual({
      eligible: false,
      reason: 'SUPPRESSED',
    });
    expect(eligibility(eligibleFacts({ suppressions: [later] }))).toEqual({
      eligible: false,
      reason: 'SUPPRESSED',
    });
    expect(eligibility(eligibleFacts({ suppressions: [suppression('EMAIL')] }))).toEqual({
      eligible: true,
    });
  });

  test('FIX-CON-013: only the notice about a payment setup goes out whatever the preference; every other type needs it, and every other check still stops this one', () => {
    const undecided = [preference({ enabled: false }), preference({ enabled: null }), null];
    for (const { notificationType } of NOTIFICATION_CATALOGUE) {
      const n = { ...notification('QUEUED'), notificationType };
      for (const fact of undecided) {
        expect(eligibility(eligibleFacts({ preference: fact }), n), notificationType).toEqual(
          notificationType === 'PAYEE_SETUP_REQUESTED'
            ? { eligible: true }
            : { eligible: false, reason: 'PREFERENCE_NOT_ENABLED' },
        );
      }
    }
    const setup = { ...notification('QUEUED'), notificationType: 'PAYEE_SETUP_REQUESTED' };
    // staff suppressed the person
    expect(eligibility(eligibleFacts({ suppressions: [suppression('IN_APP')] }), setup)).toEqual({
      eligible: false,
      reason: 'SUPPRESSED',
    });
    // a closed or suspended account (Customer & Identity: NOT_GRANTED), and an unknown answer
    for (const granted of [false, null]) {
      expect(
        eligibility(eligibleFacts({ consent: consent({ granted, basis: null }) }), setup),
      ).toEqual({ eligible: false, reason: 'CONSENT_NOT_GRANTED' });
    }
  });

  test('consent that is not granted, unknown or missing refuses', () => {
    for (const fact of [
      consent({ granted: false, basis: null }),
      consent({ granted: null, basis: null }),
      null,
    ]) {
      expect(eligibility(eligibleFacts({ consent: fact }))).toEqual({
        eligible: false,
        reason: 'CONSENT_NOT_GRANTED',
      });
    }
  });

  test('FIX-ENG-002 review m1: a basis exactly when granted; the send records it and never claims a consent', () => {
    expect(() => eligibility(eligibleFacts({ consent: consent({ basis: null }) }))).toThrow(
      TypeError,
    );
    expect(() =>
      eligibility(eligibleFacts({ consent: consent({ granted: false, basis: 'NOT_REQUIRED' }) })),
    ).toThrow(TypeError);
    expect(() =>
      eligibility(eligibleFacts({ consent: consent({ basis: 'IMPLIED' as never }) })),
    ).toThrow(TypeError);
    for (const basis of ['RECORDED_CONSENT', 'NOT_REQUIRED'] as const) {
      const sent = dispatchNotification(notification('QUEUED'), {
        templateVersion: templateVersion(),
        attempts: attempts(null),
        facts: eligibleFacts({ consent: consent({ basis }) }),
      });
      expect(sent.transition.consentBasis).toBe(basis);
    }
  });

  test('a preference that is off, unknown or missing refuses (defaults to off, OD-W7-12 placeholder)', () => {
    for (const fact of [preference({ enabled: false }), preference({ enabled: null }), null]) {
      expect(eligibility(eligibleFacts({ preference: fact }))).toEqual({
        eligible: false,
        reason: 'PREFERENCE_NOT_ENABLED',
      });
    }
  });

  test('no input skips a check: an "essential" flag anywhere changes nothing', () => {
    const essentialNotice = { ...notification('QUEUED'), essential: true } as Notification;
    const facts = { ...eligibleFacts({ consent: null }), essential: true, bypass: true };
    expect(eligibility(facts, essentialNotice)).toEqual({
      eligible: false,
      reason: 'CONSENT_NOT_GRANTED',
    });
    expect(() => eligibility({ suppressions: [] })).toThrow(TypeError);
  });

  test('every move into SENT rechecks: the first send and every resend', () => {
    for (const facts of [ineligibleFacts(), eligibleFacts({ consent: null })]) {
      expect(
        outcome(() => dispatchNotification(notification('QUEUED'), send([null], { facts }))),
      ).toBe('ENGAGEMENT_DELIVERY_NOT_PERMITTED');
      expect(
        outcome(() =>
          resendNotification(notification('RETRYING'), send(['FAILED_TRANSIENT', null], { facts })),
        ),
      ).toBe('ENGAGEMENT_DELIVERY_NOT_PERMITTED');
    }
  });

  test('OD-W7-10: no external message without a quiet-hours configuration; in-app is not held', () => {
    const email = notification('QUEUED', { channel: 'EMAIL' });
    const emailFacts = eligibleFacts({
      consent: consent({ channel: 'EMAIL' }),
      preference: preference({ channel: 'EMAIL' }),
    });
    expect(eligibility(emailFacts, email)).toEqual({
      eligible: false,
      reason: 'QUIET_HOURS_UNCONFIGURED',
    });
    expect(
      detailsOf(() =>
        dispatchNotification(email, {
          templateVersion: templateVersion({ channel: 'EMAIL' }),
          attempts: attempts(null),
          facts: emailFacts,
        }),
      ),
    ).toEqual({ reason: 'QUIET_HOURS_UNCONFIGURED' });
  });

  test('FIX-ENG-002 D-8: the quiet-hours input is required and admits only null while OD-W7-10 is open', () => {
    const withoutQuietHours: Record<string, unknown> = { ...eligibleFacts() };
    delete withoutQuietHours.quietHours;
    expect(() => eligibility(withoutQuietHours)).toThrow(TypeError);
    expect(() => eligibility(eligibleFacts({ quietHours: { window: '22-07' } as never }))).toThrow(
      /no quiet-hours shape is decided/,
    );
    expect(eligibility(eligibleFacts({ quietHours: null }))).toEqual({ eligible: true });
  });
});

describe('section 17: never broaden contact eligibility to improve delivery', () => {
  test("a fact of another user or another channel is never used: the caller's TypeError", () => {
    expect(() => eligibility(eligibleFacts({ consent: consent({ userId: OTHER_USER }) }))).toThrow(
      /recipient/,
    );
    expect(() =>
      eligibility(eligibleFacts({ preference: preference({ channel: 'EMAIL' }) })),
    ).toThrow(/channel/);
    expect(() =>
      eligibility(eligibleFacts({ suppressions: [suppression('IN_APP', OTHER_USER)] })),
    ).toThrow(/suppressions of the recipient/);
  });

  test('no operation changes channel or recipient: a change holds only id, state and version, whatever the input carries', () => {
    const results: NotificationResult[] = [
      dispatchNotification(
        notification('QUEUED'),
        send([null], { channel: 'EMAIL', recipientUserId: OTHER_USER }),
      ),
      resendNotification(
        notification('RETRYING'),
        send(['FAILED_TRANSIENT', null], { channel: 'EMAIL' }),
      ),
    ];
    for (const { change } of results) {
      expect(Object.keys(change).sort()).toEqual(['id', 'state', 'version']);
    }
  });
});

describe('invariant 3: a delivery failure is a notification state, never an error to the business transaction', () => {
  test('the outcome classifier is total: no code, however malformed, throws', () => {
    const garbage: unknown[] = [
      undefined,
      42,
      {},
      [],
      Symbol('x'),
      ...AMBIGUOUS,
      ...DELIVERY_OUTCOMES,
    ];
    for (const code of garbage) expect(() => classifyOutcome(code)).not.toThrow();
  });

  test('every adapter answer of a SENT notice maps to a move or to "stay", never a throw', () => {
    for (const code of [...AMBIGUOUS, ...DELIVERY_OUTCOMES]) {
      expect(() => deliveryOutcomeStep(notification('SENT'), attempts(code))).not.toThrow();
    }
  });

  test('every failure maps to a retry or a final state, never a throw', () => {
    for (const code of ['FAILED_TRANSIENT', 'FAILED_PERMANENT']) {
      for (const retryPolicy of [RETRY_POLICY, null, 'garbage']) {
        const step = failureStep(notification('FAILED'), { attempts: attempts(code), retryPolicy });
        expect(['scheduleRetry', 'failNotification']).toContain(step.operation);
      }
    }
  });
});

describe('invariant 4: a send renders the notification’s own template version', () => {
  test('another version or another channel is refused on the first send and on every resend', () => {
    for (const tv of [
      templateVersion({ id: OTHER_TEMPLATE_VERSION_ID }),
      templateVersion({ channel: 'EMAIL' }),
    ]) {
      expect(
        outcome(() =>
          dispatchNotification(notification('QUEUED'), send([null], { templateVersion: tv })),
        ),
      ).toBe('ENGAGEMENT_TEMPLATE_VERSION_MISMATCH');
      expect(
        outcome(() =>
          resendNotification(
            notification('RETRYING'),
            send(['FAILED_TRANSIENT', null], { templateVersion: tv }),
          ),
        ),
      ).toBe('ENGAGEMENT_TEMPLATE_VERSION_MISMATCH');
    }
  });
});

describe('invariant 5: provider ids are metadata', () => {
  test('a provider reference changes no result of any operation', () => {
    const withReference = (list: DeliveryAttempt[]) =>
      list.map((a) => ({ ...a, providerReference: 'prov-123' }));
    const pairs: [() => unknown, () => unknown][] = [
      [
        () => recordDelivered(notification('SENT'), { attempts: attempts('DELIVERED') }),
        () =>
          recordDelivered(notification('SENT'), { attempts: withReference(attempts('DELIVERED')) }),
      ],
      [
        () => recordDelivered(notification('SENT'), { attempts: attempts('UNKNOWN') }),
        () =>
          recordDelivered(notification('SENT'), { attempts: withReference(attempts('UNKNOWN')) }),
      ],
      [
        () =>
          scheduleRetry(notification('FAILED'), {
            attempts: attempts('FAILED_TRANSIENT'),
            retryPolicy: RETRY_POLICY,
          }),
        () =>
          scheduleRetry(notification('FAILED'), {
            attempts: withReference(attempts('FAILED_TRANSIENT')),
            retryPolicy: RETRY_POLICY,
          }),
      ],
    ];
    for (const [plain, referenced] of pairs) {
      expect(outcome(referenced)).toBe(outcome(plain));
    }
  });
});

describe('invariant 6: every final failure is flagged for a person (OD-W7-18 undecided, OD-W7-19)', () => {
  test('both moves into FAILED_FINAL carry escalate and a reason; no other move does', () => {
    const finals = [
      failNotification(notification('FAILED'), {
        attempts: attempts('FAILED_PERMANENT'),
        retryPolicy: RETRY_POLICY,
      }),
      abandonRetry(notification('RETRYING'), { facts: ineligibleFacts() }),
    ];
    for (const { transition } of finals) {
      expect(transition.to).toBe('FAILED_FINAL');
      expect(transition.escalate).toBe(true);
      expect(transition.finalReason).toBeDefined();
    }
    const others = [
      queueNotification(notification('CREATED')),
      dispatchNotification(notification('QUEUED'), send([null])),
      recordDelivered(notification('SENT'), { attempts: attempts('DELIVERED') }),
      recordDeliveryFailed(notification('SENT'), { attempts: attempts('FAILED_PERMANENT') }),
      scheduleRetry(notification('FAILED'), {
        attempts: attempts('FAILED_TRANSIENT'),
        retryPolicy: RETRY_POLICY,
      }),
      resendNotification(notification('RETRYING'), send(['FAILED_TRANSIENT', null])),
    ];
    for (const { transition } of others) {
      expect(transition.escalate).toBeUndefined();
      expect(transition.finalReason).toBeUndefined();
    }
  });
});

describe('section 17 and AC-2: an ambiguous provider outcome can never reach DELIVERED', () => {
  test('recordDelivered refuses every ambiguous outcome in every state', () => {
    for (const state of NOTIFICATION_STATES) {
      for (const code of AMBIGUOUS) {
        expect(
          outcome(() => recordDelivered(notification(state), { attempts: attempts(code) })),
        ).not.toBe('DELIVERED');
      }
    }
  });

  /**
   * Review m8: a reachability walk over NOTIFICATION_TRANSITIONS through the real operations. A node
   * is (state, the outcomes of its attempts). From a node the walk tries every operation of the
   * table with inputs that satisfy its other guards (a send appends an open attempt), and, when the
   * latest attempt is open, every answer of the given set recorded on it (the adapter's write).
   */
  function reachable(
    answers: readonly unknown[],
  ): Map<string, { state: string; outcomes: unknown[] }> {
    interface Node {
      state: NotificationState;
      outcomes: unknown[];
    }
    const seen = new Map<string, Node>();
    const key = (node: Node) => `${node.state}|${node.outcomes.map(String).join(',')}`;
    const queue: Node[] = [{ state: 'CREATED', outcomes: [] }];
    const list = (outcomes: unknown[]) => attempts(...(outcomes as (string | null)[]));
    for (let node = queue.shift(); node !== undefined; node = queue.shift()) {
      if (seen.has(key(node)) || node.outcomes.length > RETRY_POLICY.maxAttempts) continue;
      seen.set(key(node), node);
      const n = notification(node.state);
      const next: Node[] = [];
      const latest = node.outcomes.at(-1);
      if (node.outcomes.length > 0 && latest === null) {
        for (const answer of answers) {
          next.push({ state: node.state, outcomes: [...node.outcomes.slice(0, -1), answer] });
        }
      }
      const opened = [...node.outcomes, null];
      const tries: [unknown[], () => NotificationResult][] = [
        [node.outcomes, () => queueNotification(n)],
        [opened, () => dispatchNotification(n, send(opened as (string | null)[]))],
        [opened, () => resendNotification(n, send(opened as (string | null)[]))],
        [node.outcomes, () => recordDelivered(n, { attempts: list(node.outcomes) })],
        [node.outcomes, () => recordDeliveryFailed(n, { attempts: list(node.outcomes) })],
        [
          node.outcomes,
          () => scheduleRetry(n, { attempts: list(node.outcomes), retryPolicy: RETRY_POLICY }),
        ],
        [
          node.outcomes,
          () => failNotification(n, { attempts: list(node.outcomes), retryPolicy: RETRY_POLICY }),
        ],
        [node.outcomes, () => abandonRetry(n, { facts: ineligibleFacts() })],
      ];
      for (const [outcomes, work] of tries) {
        try {
          next.push({ state: work().change.state, outcomes });
        } catch (error) {
          if ((error as { code?: unknown }).code === undefined) throw error;
        }
      }
      queue.push(...next);
    }
    return seen;
  }

  const ANSWERED = AMBIGUOUS.filter((code) => code !== null);

  test('the reachability walk: with every answer unresolved, DELIVERED (and FAILED) is unreachable', () => {
    const states = new Set([...reachable(ANSWERED).values()].map((node) => node.state));
    expect([...states].sort()).toEqual(['CREATED', 'QUEUED', 'SENT']);
  });

  test('the walk is not vacuous: with the whole vocabulary every state is reached, and every DELIVERED node rests on an exact DELIVERED', () => {
    const nodes = [...reachable([...ANSWERED, ...DELIVERY_OUTCOMES]).values()];
    expect(new Set(nodes.map((node) => node.state)).size).toBe(NOTIFICATION_STATES.length);
    for (const node of nodes.filter((x) => x.state === 'DELIVERED')) {
      expect(node.outcomes.at(-1)).toBe('DELIVERED');
    }
  });

  test('NULL then DELIVERED: an open attempt waits and the later answer delivers', () => {
    let n = notification('QUEUED', { version: 1 });
    n = { ...n, state: dispatchNotification(n, send([null])).change.state };
    expect(deliveryOutcomeStep(n, attempts(null))).toEqual({
      operation: null,
      awaiting: 'AWAIT_ANSWER',
    });
    expect(recordDelivered(n, { attempts: attempts('DELIVERED') }).change.state).toBe('DELIVERED');
  });

  test('the full paths: delivered once confirmed; retried within the budget, then final', () => {
    let n = notification('CREATED', { version: 1 });
    const apply = (result: NotificationResult) => {
      expect(result.change.version).toBe(n.version);
      n = { ...n, state: result.change.state, version: n.version + 1 };
    };
    apply(queueNotification(n));
    apply(dispatchNotification(n, send([null])));
    apply(recordDelivered(n, { attempts: attempts('DELIVERED') }));
    expect(n.state).toBe('DELIVERED');

    n = notification('QUEUED', { version: 1 });
    const codes: (string | null)[] = [null];
    apply(dispatchNotification(n, send(codes)));
    for (let round = 0; round < 10 && n.state !== 'FAILED_FINAL'; round += 1) {
      codes[codes.length - 1] = 'FAILED_TRANSIENT';
      apply(recordDeliveryFailed(n, { attempts: attempts(...codes) }));
      const step = failureStep(n, { attempts: attempts(...codes), retryPolicy: RETRY_POLICY });
      if (step.operation === 'failNotification') {
        apply(failNotification(n, { attempts: attempts(...codes), retryPolicy: RETRY_POLICY }));
        break;
      }
      apply(scheduleRetry(n, { attempts: attempts(...codes), retryPolicy: RETRY_POLICY }));
      expect(retryStep(n, eligibleFacts())).toBe('resendNotification');
      codes.push(null);
      apply(resendNotification(n, send(codes)));
    }
    expect(n.state).toBe('FAILED_FINAL');
    expect(codes).toHaveLength(RETRY_POLICY.maxAttempts);
    expect(NOTIFICATION_MACHINE.terminal).toContain(n.state);
  });
});

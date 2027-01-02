import { money } from '@fixora/money';
import { NEVER_CANCELLED, isProviderFailure } from '@fixora/platform-adapters';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';
import {
  type HoldReading,
  type RegisteredPaymentProviders,
  readHold,
} from '@fixora/platform-payments';

import type {
  HoldLookRepository,
  HoldNotice,
  Payment,
  PaymentAuthorization,
  ProviderCallIntent,
} from '../../domain/aggregates/model.js';
import { holdMadeAt, latestHold } from '../../domain/state-machines/payment-operations.js';
import { RECONCILE_PROVIDER_FACTS_ACTOR } from './actors.js';
import { type ReconciliationKind, openUnlinkedItem } from './advance.js';
import { isEverSaidCharged } from './ended-payments.js';
import { isHeldSaidCharged } from './false-charge.js';
import { holdsOf } from './holds.js';
import { type CommerceRuntime, handOver, requireDatabase } from './runtime.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * How long before a card hold ends staff are told. A demo value: the recommended option taken under the part-owner's
 * standing instruction, and an open question to the owners (G-COM-006-1).
 */
export const HOLD_ENDS_SOON_NOTICE_MS = 24 * HOUR_MS;

/** Engineering settings; none is a rule about money. */
export const WATCH_CARD_HOLDS_SETTINGS = Object.freeze({
  /** A hold that stands is looked at again after this long, and when its end or the notice of it is due. */
  everyMs: DAY_MS,
  /** The next look at a hold that the provider did not show. */
  retryMs: HOUR_MS,
  /**
   * The shortest time that the chosen provider documents for a hold on a payment made online (ADR-0021). It stands for
   * the end only where the provider names none, and only to tell staff in time: it never says that a hold ended.
   */
  shortestMs: (4 * 24 + 18) * HOUR_MS,
  /** Staff are told that the check does not work when a hold was not shown for this long. */
  tellAfterMs: 2 * DAY_MS,
  /** Holds in one run. */
  batch: 50,
});

const KIND_OF: Readonly<Record<HoldNotice, ReconciliationKind>> = Object.freeze({
  ENDS_SOON: 'HOLD_ENDS_SOON',
  LAPSED: 'HOLD_LAPSED',
});

export interface CardHoldsRun {
  readonly now?: Date;
  readonly batch?: number;
  readonly shouldStop?: () => boolean;
}

/** Counts only, never an id. */
export interface CardHoldsSummary {
  readonly examined: number;
  readonly outcomes: Readonly<Record<string, number>>;
  readonly interrupted: boolean;
}

export interface CardHoldsRuntime extends CommerceRuntime {
  readonly holdLooks: HoldLookRepository;
}

/**
 * Looks at each card hold that stands and is not charged yet, and tells staff once that it ends soon, and once that it
 * ended (G-COM-006-1). A hold lasts only for a while. Without this nobody noticed when one ran out.
 *
 * - Until when a hold is kept, the provider's own record says. Fixora never puts a time of its own in its place.
 * - It ended when that record shows it as ended, or still names an end that has passed.
 * - A hold that Fixora charged, that is being freed, or that a new one took the place of, gives no alert.
 * - One that the provider shows as charged while Fixora knows of no charge that it could be: an item about the request
 *   that made the hold tells staff. Until two people settled it, no charge and no new hold is asked for.
 *
 * It sends nothing that moves money, moves no payment and holds nothing again. The provider is asked outside any
 * transaction; what it showed is kept in one of its own, under the payment's lock, so two runs at once tell once.
 */
export function createWatchCardHoldsJob(
  runtime: CardHoldsRuntime,
): (run?: CardHoldsRun) => Promise<CardHoldsSummary> {
  const settings = WATCH_CARD_HOLDS_SETTINGS;

  async function watch(run: CardHoldsRun): Promise<CardHoldsSummary> {
    const outcomes: Record<string, number> = {};
    const count = (key: string, by = 1): void => {
      if (by > 0) outcomes[key] = (outcomes[key] ?? 0) + by;
    };
    const summary = (examined: number, interrupted: boolean): CardHoldsSummary =>
      Object.freeze({ examined, outcomes: Object.freeze(outcomes), interrupted });
    const { providers } = runtime;
    if (providers === undefined) return summary(0, false);
    const database = requireDatabase(runtime);
    const now = run.now ?? runtime.clock();
    const before = (ms: number): Date => new Date(now.getTime() - ms);
    const { provider } = providers;
    const holds = await database.transaction((tx) =>
      runtime.holdLooks.listHoldsToLookAt(tx, {
        provider,
        now,
        shownBefore: before(settings.everyMs),
        failedBefore: before(settings.retryMs),
        shortestMs: settings.shortestMs,
        noticeMs: HOLD_ENDS_SOON_NOTICE_MS,
        limit: run.batch ?? settings.batch,
      }),
    );
    let examined = 0;
    let interrupted = false;
    for (const hold of holds) {
      if (run.shouldStop?.() === true) {
        interrupted = true;
        break;
      }
      examined += 1;
      try {
        // outside any transaction: the provider may be slow
        const reading = await look(runtime, providers, hold.providerReference);
        count(await database.transaction((tx) => keep(runtime, tx, hold, reading, now)));
      } catch (error) {
        // the others are looked at all the same; this one is still due
        count('hold_look_failed');
        log(runtime, isAppError(error) ? error.code : 'INTERNAL');
      }
    }
    count(
      'holds_not_shown',
      await database.transaction((tx) =>
        runtime.holdLooks.countNotShown(tx, {
          provider,
          shownBefore: before(settings.tellAfterMs),
        }),
      ),
    );
    return summary(examined, interrupted);
  }

  return (run: CardHoldsRun = {}) =>
    getContext() !== undefined
      ? watch(run)
      : runWithContext({ correlation_id: runtime.newId() }, () => watch(run));
}

async function look(
  runtime: CardHoldsRuntime,
  providers: RegisteredPaymentProviders,
  providerReference: string,
): Promise<HoldReading> {
  try {
    return await readHold(
      providers,
      { providerReference },
      {
        correlationId: getContext()?.correlation_id ?? runtime.newId(),
        cancellation: NEVER_CANCELLED,
      },
    );
  } catch (error) {
    if (!isProviderFailure(error)) throw error;
    log(runtime, error.code);
    return Object.freeze({ shown: 'NOT_SHOWN' });
  }
}

/** Keeps the look, and tells staff when something is due. The payment may have moved while the provider answered. */
async function keep(
  runtime: CardHoldsRuntime,
  tx: Transaction,
  asked: { readonly paymentId: string; readonly providerReference: string },
  reading: HoldReading,
  now: Date,
): Promise<string> {
  // the request before the payment, as everywhere
  const madeBy = reading.shown === 'CHARGED' ? await lockRequestOf(runtime, tx, asked) : undefined;
  const payment = await runtime.payments.lockPayment(tx, asked.paymentId);
  if (payment?.state !== 'AUTHORIZED' && payment?.state !== 'CAPTURE_PENDING') return 'hold_moved';
  const authorizations = await runtime.payments.listAuthorizations(tx, payment.id);
  const hold = latestHold(authorizations);
  if (hold?.providerReference !== asked.providerReference) return 'hold_moved';
  const notice = await noticeDue(runtime, tx, payment, authorizations, hold, reading, now);
  await runtime.holdLooks.recordHoldLook(tx, {
    paymentAuthorizationId: hold.id,
    shown: reading.shown,
    endsAt: reading.shown === 'HELD' ? reading.endsAt : null,
    lookedAt: now,
    told:
      notice === null
        ? null
        : { notice, reconciliationItemId: await tell(runtime, tx, payment, notice) },
  });
  if (madeBy !== undefined && (await isHeldSaidCharged(runtime, tx, payment))) {
    // an open one about the same request is not repeated
    await openUnlinkedItem(runtime, tx, madeBy, 'PROVIDER_ANSWER_CONFLICT', {
      actor: RECONCILE_PROVIDER_FACTS_ACTOR,
    });
    return 'hold_charged_told';
  }
  if (notice !== null) return notice === 'LAPSED' ? 'hold_lapsed_told' : 'hold_ends_soon_told';
  return `hold_${reading.shown.toLowerCase()}`;
}

/** The request that made this hold, locked. */
async function lockRequestOf(
  runtime: CardHoldsRuntime,
  tx: Transaction,
  { paymentId, providerReference }: { paymentId: string; providerReference: string },
): Promise<ProviderCallIntent> {
  const payment = await runtime.payments.loadPayment(tx, paymentId);
  const holds = payment === undefined ? [] : await holdsOf(runtime, tx, payment);
  const [made] = holds.find(({ reference }) => reference === providerReference)?.madeBy ?? [];
  const locked = made && (await runtime.intents.lockIntent(tx, made.operationId));
  if (locked === undefined) throw new Error('hold looks: no request made this hold');
  return locked;
}

/** What staff are to be told now, each once for a hold; the end itself takes the place of the notice of it. */
async function noticeDue(
  runtime: CardHoldsRuntime,
  tx: Transaction,
  payment: Payment,
  authorizations: readonly PaymentAuthorization[],
  hold: PaymentAuthorization,
  reading: HoldReading,
  now: Date,
): Promise<HoldNotice | null> {
  if (reading.shown === 'CHARGED') return null;
  // seen as ended before, while a charge was in doubt: the end is told by a look that shows it, and is not "soon"
  if (reading.shown === 'NOT_SHOWN' && hold.holdEnded) return null;
  const known = (reading.shown === 'HELD' ? reading.endsAt : null) ?? hold.holdEndsAt;
  const isOver =
    reading.shown === 'ENDED' || (reading.shown === 'HELD' && known !== null && known <= now);
  const end =
    known?.getTime() ?? holdMadeAt(authorizations, hold) + WATCH_CARD_HOLDS_SETTINGS.shortestMs;
  const notice: HoldNotice | null = isOver
    ? 'LAPSED'
    : end - HOLD_ENDS_SOON_NOTICE_MS <= now.getTime()
      ? 'ENDS_SOON'
      : null;
  if (notice === null) return null;
  const told = await runtime.holdLooks.listHoldNotices(tx, {
    paymentId: payment.id,
    providerReference: asReference(hold),
  });
  if (told.includes(notice) || told.includes('LAPSED')) return null;
  // two people settle whether it was charged, and an item of its own tells them
  return (await isEverSaidCharged(runtime, tx, payment)) ? null : notice;
}

function asReference({ providerReference }: PaymentAuthorization): string {
  if (providerReference === null) throw new Error('hold looks: the hold has no provider reference');
  return providerReference;
}

async function tell(
  runtime: CardHoldsRuntime,
  tx: Transaction,
  payment: Payment,
  notice: HoldNotice,
): Promise<string> {
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind: KIND_OF[notice],
    paymentId: payment.id,
    // nothing is compared
    difference: money(0n, payment.currency),
    detectedAt: runtime.clock(),
  });
  await handOver(runtime, tx, 'WatchCardHolds', [], RECONCILE_PROVIDER_FACTS_ACTOR, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
  ]);
  return item.id;
}

/** The code only: never a payment, a person or a hold. */
function log(runtime: CommerceRuntime, code: string): void {
  try {
    runtime.logger.warn('commerce: a card hold was not looked at', {
      operation: 'WatchCardHolds',
      outcome: code,
    });
  } catch {
    // telemetry never fails the work
  }
}

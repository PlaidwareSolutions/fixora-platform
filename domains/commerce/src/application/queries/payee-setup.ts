import type { Transaction } from '@fixora/platform-database';

import type { PayeeProviderReference, PayeeStatusWord } from '../../domain/aggregates/model.js';
import { hasDifferentAnswers, heldItemOf } from '../commands/held-asks.js';
import { type PayeeOnboardingRuntime, requireOutsider } from '../commands/payee-onboarding.js';
import { readId, requireDatabase, userActor } from '../commands/runtime.js';

/**
 * How far the payment setup of a contractor company is, so that the staff page offers the start of it only where it
 * can work (FIX-OPSW-008). It reads Fixora's own records and asks no provider, and it never names the account.
 *
 * - `NOT_AVAILABLE`: no account, and none can be made here: no payment provider is selected, or the setup is
 *   withheld in this environment (P2-O4).
 * - `NOT_STARTED`: no account, and no request for one.
 * - `STARTED`: a request without its final answer. The same start again repeats that request and makes no second
 *   account.
 * - `NEEDS_PERSON`: an open item about the account comes first.
 * - `HAS_ACCOUNT`: the account is recorded. The company may still have to finish its details.
 *
 * It decides nothing: the start itself checks everything again, under its lock.
 */
export const PAYEE_SETUP_STATES = Object.freeze([
  'NOT_AVAILABLE',
  'NOT_STARTED',
  'STARTED',
  'NEEDS_PERSON',
  'HAS_ACCOUNT',
] as const);
export type PayeeSetupState = (typeof PAYEE_SETUP_STATES)[number];

export interface PayeeSetupDto {
  readonly payee_organization_id: string;
  readonly state: PayeeSetupState;
  /** Whether a setup address can be made here at all: a fact of the environment, not of the company. */
  readonly addresses_available: boolean;
}

export interface GetPayeeSetupInput {
  readonly actor: unknown;
  readonly payeeOrganizationId: unknown;
}

const NAME = 'GetPayeeSetup';

/** The state as Fixora records it, and the account when the state is `HAS_ACCOUNT`. */
async function recordedSetup(
  runtime: PayeeOnboardingRuntime,
  tx: Transaction,
  payeeOrganizationId: string,
  { provider, addressesAvailable }: SetupPlace,
): Promise<{ readonly state: PayeeSetupState; readonly account?: PayeeProviderReference }> {
  const { onboardingIntents, payeeReferences } = runtime;
  // no later request is recorded while a person has the item of an earlier one, so the last one tells
  const last = await onboardingIntents.loadLastOnboardingIntent(tx, payeeOrganizationId, provider);
  if (
    last !== undefined &&
    ((await heldItemOf(runtime, tx, last.operationId)) !== undefined ||
      (await hasDifferentAnswers(runtime, tx, last.operationId)))
  ) {
    return { state: 'NEEDS_PERSON' };
  }
  // read after the request, as the start does: both are written in one commit
  const account = await payeeReferences.loadPayeeReference(tx, payeeOrganizationId, provider);
  if (account !== undefined) return { state: 'HAS_ACCOUNT', account };
  if (!addressesAvailable) return { state: 'NOT_AVAILABLE' };
  return { state: last?.resolution === null ? 'STARTED' : 'NOT_STARTED' };
}

interface SetupPlace {
  readonly provider: string;
  readonly addressesAvailable: boolean;
}

/** `undefined`: no payment provider is selected. A fact of the port's settings, never a call. */
function setupPlaceOf({ providers }: PayeeOnboardingRuntime): SetupPlace | undefined {
  if (providers === undefined) return undefined;
  const { onboardsPayees: addressesAvailable } = providers.payouts;
  return { provider: providers.provider, addressesAvailable };
}

/** Refused as the start is: a company that is none, and a staff member who belongs to it. */
export async function getPayeeSetup(
  runtime: PayeeOnboardingRuntime,
  input: GetPayeeSetupInput,
): Promise<PayeeSetupDto> {
  const actor = userActor(input.actor, NAME);
  const payeeOrganizationId = readId(input.payeeOrganizationId, 'organization_id');
  await requireOutsider(runtime, actor, payeeOrganizationId);
  const place = setupPlaceOf(runtime);
  const state =
    place === undefined
      ? 'NOT_AVAILABLE'
      : await requireDatabase(runtime).transaction(
          async (tx) => (await recordedSetup(runtime, tx, payeeOrganizationId, place)).state,
        );
  return Object.freeze({
    payee_organization_id: payeeOrganizationId,
    state,
    addresses_available: place?.addressesAvailable ?? false,
  });
}

/**
 * The same for the company itself (FIX-CON-013): what it has to know and no more. It never says that a person
 * looks into the account, that the provider restricted it, or anything else that names a cause.
 *
 * - `NOT_AVAILABLE` and `NOT_STARTED`: as for staff.
 * - `BEING_PREPARED`: a request without its final answer, an open item about the account, or an account whose
 *   payouts are not held for release by a person (Fixora's own setting). The company can do nothing, except send
 *   an open request again that nobody has to settle first: `next_step` is then `START`.
 * - `DETAILS_NEEDED`: the account exists, and the provider's newest answer is not that it is active, or there is
 *   no answer yet. What is missing the company sees at the provider.
 * - `READY`: the provider's newest answer is that the account is active. That answer may be old: its time is
 *   beside it, and no hold and no payout is decided from this read.
 */
export const OWN_PAYEE_SETUP_STATES = Object.freeze([
  'NOT_AVAILABLE',
  'NOT_STARTED',
  'BEING_PREPARED',
  'DETAILS_NEEDED',
  'READY',
] as const);
export type OwnPayeeSetupState = (typeof OWN_PAYEE_SETUP_STATES)[number];

export interface OwnPayeeSetupDto {
  readonly contractor_id: string;
  readonly state: OwnPayeeSetupState;
  /** When the provider was asked for the answer the state repeats; `null` when the state repeats none. */
  readonly provider_answered_at: string | null;
  /**
   * What the company's administrator can do now (Part 2): `START` the setup, or go on with an open request that
   * the provider did not take; get another `ADDRESS` for the account; `null`: nothing. An offer only: the command
   * checks everything again.
   */
  readonly next_step: OwnPayeeSetupStep | null;
}

export type OwnPayeeSetupStep = 'START' | 'ADDRESS';

const OWN_STATE_OF_ANSWER = Object.freeze({
  PENDING: 'DETAILS_NEEDED',
  RESTRICTED: 'DETAILS_NEEDED',
  AUTOMATIC_PAYOUTS: 'BEING_PREPARED',
  ACTIVE: 'READY',
} as const satisfies Record<PayeeStatusWord, OwnPayeeSetupState>);

const OWN_STATE_WITHOUT_ANSWER = Object.freeze({
  NOT_AVAILABLE: 'NOT_AVAILABLE',
  NOT_STARTED: 'NOT_STARTED',
  STARTED: 'BEING_PREPARED',
  NEEDS_PERSON: 'BEING_PREPARED',
  HAS_ACCOUNT: 'DETAILS_NEEDED',
} as const satisfies Record<PayeeSetupState, OwnPayeeSetupState>);

/**
 * The route authorised the caller's `contractor.payout-report.read` in this company, which only its administrator
 * holds. It asks no provider and writes nothing.
 */
export async function getOwnPayeeSetup(
  runtime: PayeeOnboardingRuntime,
  contractorId: unknown,
): Promise<OwnPayeeSetupDto> {
  const contractor = readId(contractorId, 'contractor_id');
  const place = setupPlaceOf(runtime);
  const answer = (
    state: OwnPayeeSetupState,
    step: OwnPayeeSetupStep | null = null,
    answeredAt: Date | null = null,
  ): OwnPayeeSetupDto =>
    Object.freeze({
      contractor_id: contractor,
      state,
      provider_answered_at: answeredAt === null ? null : answeredAt.toISOString(),
      next_step: place?.addressesAvailable === true ? step : null,
    });
  if (place === undefined) return answer('NOT_AVAILABLE');
  return requireDatabase(runtime).transaction(async (tx) => {
    const { state, account } = await recordedSetup(runtime, tx, contractor, place);
    const newest =
      account === undefined ? undefined : await runtime.payeeStatuses.newestReading(tx, account.id);
    if (newest === undefined) {
      // an open request that a person has to settle is not one that the company can repeat
      const step = state === 'NEEDS_PERSON' ? null : state === 'HAS_ACCOUNT' ? 'ADDRESS' : 'START';
      return answer(OWN_STATE_WITHOUT_ANSWER[state], step);
    }
    const own = OWN_STATE_OF_ANSWER[newest.status];
    // `BEING_PREPARED` repeats no answer of the provider to the company
    return answer(
      own,
      own === 'DETAILS_NEEDED' ? 'ADDRESS' : null,
      own === 'BEING_PREPARED' ? null : newest.askedAt,
    );
  });
}

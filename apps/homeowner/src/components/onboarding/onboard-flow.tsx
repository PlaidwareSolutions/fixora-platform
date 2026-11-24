'use client';

import type { ApiFailure, PropertyResponse } from '@fixora/api-client';
import { classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { isExpiredAnswer } from '../../lib/commands';
import { nextRoute } from '../../lib/onboarding';
import {
  type AddressErrors,
  type AddressFields,
  EMPTY_ADDRESS,
  buildAddressPayload,
  payloadKey,
  validateAddress,
  zipForCheck,
} from '../../lib/onboarding-property/address';
import {
  type Failure,
  INITIAL_OUT_STATE,
  type OutState,
  consentWithoutEntry,
  forNewAddress,
} from '../../lib/onboarding-property/out-state';
import { useAlive } from '../../lib/onboarding-property/use-alive';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { usePropertyAccess } from '../../lib/onboarding-property/use-property-access';
import {
  WAITLIST_CONSENT_TYPE,
  WAITLIST_CONSENT_VERSION,
} from '../../lib/onboarding-property/waitlist-copy';
import { joinRecovery, nextJoinStep } from '../../lib/onboarding-property/waitlist-flow';
import { zoneOutcome, zoneReportState } from '../../lib/onboarding-property/zone';
import { propertyStores } from '../../lib/property/stores';
import { FIRST_TASK_EVENTS } from '../../lib/reporting';
import { ROUTES } from '../../lib/routes';
import { useLoad } from '../../lib/use-server';
import { StateView } from '../state-view';
import { AddressFormView } from './address-form';
import { CreatedView, OutOfAreaView } from './outcome-views';

type Phase = 'form' | 'out' | 'created';

function codeOf(failure: ApiFailure): string | undefined {
  return failure.kind === 'api' ? failure.code : undefined;
}

/** `/property/onboard`: address, zone check, create, the out-of-area choices (FIX-HO-002 D2, D3, D6). */
export function OnboardFlow() {
  const { api, session, reporter } = useServices();
  const router = useRouter();
  const { result, retry } = useLoad(
    (correlationId) => api.call('getCurrentUserContext', { correlationId }),
    'me',
  );
  const commands = useCommandBook();
  const [fields, setFields] = useState<AddressFields>(EMPTY_ADDRESS);
  const [errors, setErrors] = useState<AddressErrors>({});
  const [chosenHousehold, setChosenHousehold] = useState<string | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>('form');
  const [checking, setChecking] = useState(false);
  const [zoneFailure, setZoneFailure] = useState<Failure | undefined>(undefined);
  const [created, setCreated] = useState<PropertyResponse | undefined>(undefined);
  const [out, setOut] = useState<OutState>(INITIAL_OUT_STATE);
  const { consentChecked, consentGranted, joined, joinFailure, createFailure, areaServed } = out;
  const patch = (change: Partial<OutState>) => {
    setOut((current) => ({ ...current, ...change }));
  };
  const alive = useAlive();
  const [zoneMarket, setZoneMarket] = useState<string | undefined>(undefined);
  const started = useRef(false);

  const context = result.phase === 'success' ? result.data : undefined;
  const households = (context?.households ?? []).map((household) => household.household_id);
  const householdId = chosenHousehold ?? households[0];
  const route = context === undefined ? undefined : nextRoute(context);
  useEffect(() => {
    if (route !== undefined) router.replace(route);
  }, [route, router]);
  useEffect(() => {
    if (context !== undefined && route === undefined && !started.current) {
      started.current = true;
      reporter.report({
        kind: 'funnel',
        name: 'property_onboarding_started',
        route: ROUTES.propertyOnboarding,
      });
    }
  }, [context, route, reporter]);

  // a phase change replaces the page's content: move focus to the new heading (skipping the first render)
  const firstPhase = useRef(true);
  useEffect(() => {
    if (firstPhase.current) {
      firstPhase.current = false;
      return;
    }
    document.querySelector('h1')?.focus();
  }, [phase, joined]);

  const access = usePropertyAccess(created?.property_id);

  if (result.phase === 'error')
    return (
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    );
  if (context === undefined || route !== undefined || householdId === undefined)
    return <StateView state="loading" />;

  const report = (name: string, extra: Record<string, string> = {}) => {
    reporter.report({ kind: 'funnel', name, route: ROUTES.propertyOnboarding, ...extra });
  };

  const create = async (): Promise<void> => {
    patch({ createFailure: undefined });
    const key = payloadKey(householdId, fields);
    const outcome = await commands.run('create', key, (intent) =>
      api.call('createProperty', {
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
        body: { household_id: householdId, address: buildAddressPayload(fields) },
      }),
    );
    if (!alive()) return; // the person changed or left: nothing of theirs continues
    if (!outcome.ok) {
      patch({
        createFailure: {
          state: outcome.state,
          failure: outcome.failure,
          retryAfterMs: outcome.retryAfterMs,
        },
      });
      return;
    }
    propertyStores(session).recentCreation.add(outcome.data.property_id);
    setCreated(outcome.data);
    setPhase('created');
    const marketId = outcome.data.geography.market_id;
    report(FIRST_TASK_EVENTS.propertyCreated, marketId === null ? {} : { marketId });
  };

  const submit = async (): Promise<void> => {
    const found = validateAddress(fields);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setZoneFailure(undefined);
    patch({ createFailure: undefined, areaServed: false });
    setChecking(true);
    const { correlationId } = createCorrelation();
    const answer = await session.withRenewal(
      () =>
        api.call('checkServiceability', {
          query: { postal_code: zipForCheck(fields) },
          correlationId,
        }),
      isExpiredAnswer,
    );
    if (!alive()) return;
    if (!answer.ok) {
      setChecking(false);
      setZoneFailure({
        state: classifyFailure(answer.failure),
        failure: answer.failure,
      });
      return;
    }
    const outcome = zoneOutcome(answer.data);
    const state = zoneReportState(outcome);
    if (state === undefined) {
      setChecking(false);
      // neither outcome is shown: the answer is not one the screen can trust (AC-06)
      setZoneFailure({
        state: 'unavailable',
        failure: { kind: 'malformed', status: 200, correlationId },
      });
      return;
    }
    setZoneMarket(answer.data.market?.market_id);
    report('zone_check_completed', {
      state,
      ...(answer.data.market === null ? {} : { marketId: answer.data.market.market_id }),
    });
    if (outcome === 'out_of_area') {
      setChecking(false);
      setPhase('out');
      report('waitlist_offer_viewed');
      return;
    }
    await create();
    if (alive()) setChecking(false);
  };

  const join = async (): Promise<void> => {
    patch({ joinFailure: undefined });
    const zip = zipForCheck(fields);
    if (nextJoinStep({ consentChecked, consentGranted }) === 'blocked') return;
    if (!consentGranted) {
      const grant = await commands.run('grant', zip, (intent) =>
        api.call('grantConsent', {
          params: { consentType: WAITLIST_CONSENT_TYPE },
          body: { policy_or_terms_version: WAITLIST_CONSENT_VERSION },
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      );
      if (!alive()) return;
      if (!grant.ok) {
        patch({
          joinFailure: {
            state: grant.state,
            failure: grant.failure,
            retryAfterMs: grant.retryAfterMs,
          },
        });
        return;
      }
      patch({ consentGranted: true });
    }
    const joinOutcome = await commands.run('join', zip, (intent) =>
      api.call('joinWaitlist', {
        body: { postal_code: zip },
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
      }),
    );
    if (!alive()) return;
    if (joinOutcome.ok) {
      patch({ joined: true });
      report('waitlist_joined_viewed', zoneMarket === undefined ? {} : { marketId: zoneMarket });
      return;
    }
    const recovery = joinRecovery(codeOf(joinOutcome.failure));
    if (recovery === 'recheck_zone') {
      // the area opened meanwhile: say so and let the person press Continue; nothing is created
      setOut((current) => ({ ...forNewAddress(current), areaServed: true }));
      setPhase('form');
      return;
    }
    if (recovery === 'ask_consent') {
      patch({ consentGranted: false, consentChecked: false });
    }
    patch({
      joinFailure: {
        state: joinOutcome.state,
        failure: joinOutcome.failure,
        retryAfterMs: joinOutcome.retryAfterMs,
      },
    });
  };

  const busy = checking || commands.pending !== undefined;
  const failureView = (failure: Failure | undefined, retry: () => void, denied?: string) =>
    failure === undefined ? null : (
      <>
        {failure.state === 'forbidden' && denied !== undefined ? (
          <p role="alert">{denied}</p>
        ) : null}
        <StateView
          state={failure.state}
          reference={failure.failure.correlationId}
          retryAfterMs={failure.retryAfterMs}
          alwaysRetry
          onRetry={retry}
        />
      </>
    );

  if (phase === 'created' && created !== undefined) {
    const view =
      access.access.phase === 'ready'
        ? 'ready'
        : access.access.phase === 'pending'
          ? 'pending'
          : 'waiting';
    return (
      <CreatedView
        property={created}
        access={view}
        onRecheck={access.recheck}
        equipmentHref={ROUTES.propertyOnboardEquipment(created.property_id)}
        doneHref={ROUTES.propertyOnboardDone(created.property_id)}
      >
        {access.access.phase === 'error' ? (
          <StateView
            state={access.access.state}
            reference={access.access.failure.correlationId}
            onRetry={access.recheck}
          />
        ) : null}
      </CreatedView>
    );
  }

  if (phase === 'out') {
    return (
      <>
        <OutOfAreaView
          consentChecked={consentChecked}
          onConsent={(checked) => {
            patch({ consentChecked: checked });
          }}
          joined={joined}
          consentOnRecord={consentWithoutEntry(out)}
          busy={busy}
          onJoin={() => void join()}
          onSaveAnyway={() => void create()}
        >
          {failureView(joinFailure, () => void join())}
        </OutOfAreaView>
        {failureView(
          createFailure,
          () => void create(),
          'Your account cannot add a home to this household.',
        )}
        <p>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setOut(forNewAddress);
              setZoneFailure(undefined);
              setPhase('form');
            }}
          >
            Change the address
          </button>
        </p>
      </>
    );
  }

  return (
    <AddressFormView
      fields={fields}
      errors={errors}
      busy={busy}
      households={households}
      householdId={householdId}
      onHousehold={setChosenHousehold}
      onChange={(name, value) => {
        if (name === 'postal' && value !== fields.postal) setOut(forNewAddress);
        setFields((current) => ({ ...current, [name]: value }));
      }}
      onSubmit={() => void submit()}
    >
      {areaServed ? (
        <p role="status" data-testid="area-served">
          Good news: this area is now served. Press Continue to add your home.{' '}
          {consentGranted ? (
            <>
              Your waitlist consent is still on record and you did not join the waitlist; you can
              withdraw it on <Link href={ROUTES.waitlist}>your waitlist page</Link>.
            </>
          ) : null}
        </p>
      ) : null}
      {failureView(zoneFailure, () => void submit())}
      {failureView(
        createFailure,
        () => void submit(),
        'Your account cannot add a home to this household.',
      )}
    </AddressFormView>
  );
}

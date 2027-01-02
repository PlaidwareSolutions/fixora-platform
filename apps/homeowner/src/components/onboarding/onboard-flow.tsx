'use client';

import type { PropertyResponse } from '@fixora/api-client';
import { classifyFailure, createCorrelation, createIntent } from '@fixora/api-client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { isExpiredAnswer, stateToSay } from '../../lib/commands';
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
import {
  type UnansweredHome,
  addHome,
  unknownOf,
} from '../../lib/onboarding-property/unanswered-homes';
import { useAlive } from '../../lib/onboarding-property/use-alive';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { usePropertyAccess } from '../../lib/onboarding-property/use-property-access';
import { joinWaitlist } from '../../lib/onboarding-property/join';
import { JOIN_NOT_CONFIRMED } from '../../lib/onboarding-property/waitlist-failure';
import { nextJoinStep } from '../../lib/onboarding-property/waitlist-flow';
import { zoneOutcome, zoneReportState } from '../../lib/onboarding-property/zone';
import { propertyStores } from '../../lib/property/stores';
import { FIRST_TASK_EVENTS } from '../../lib/reporting';
import { ROUTES } from '../../lib/routes';
import { useLoad } from '../../lib/use-server';
import { StateView } from '../state-view';
import { AddressFormView, focusAddressError } from './address-form';
import { CreatedView, OutOfAreaView } from './outcome-views';
import { AnotherHomeQuestion, UnansweredHomeNotice } from './unanswered-home';

type Phase = 'form' | 'out' | 'created';

/** Said to a person who pressed "Start a diagnosis" and has no home yet. */
const FOR_DIAGNOSIS =
  'A diagnosis is about one home, so add yours first. Then you can start the diagnosis. We use the address to find out whether Fixora serves it.';

/** `/property/onboard`: address, zone check, create, the out-of-area choices (FIX-HO-002 D2, D3, D6). */
export function OnboardFlow() {
  const { api, session, reporter } = useServices();
  const router = useRouter();
  const forDiagnosis = useSearchParams().get('for') === 'diagnosis';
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
  const { consentChecked, consentGranted, joined, joinFailure, joinUnconfirmed } = out;
  const { createFailure, areaServed } = out;
  const patch = (change: Partial<OutState>) => {
    setOut((current) => ({ ...current, ...change }));
  };
  const [joining, setJoining] = useState(false);
  const alive = useAlive();
  const homes = propertyStores(session).unansweredHomes;
  // the address is another one than the one without an answer: the person is asked
  const [asking, setAsking] = useState(false);
  const [presses, setPresses] = useState(0);
  // the one sent now is not spoken of before its answer is in
  const [waitingFor, setWaitingFor] = useState<readonly UnansweredHome[] | undefined>(undefined);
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
      <StateView
        state={result.state}
        reference={result.failure.correlationId}
        onRetry={retry}
        pageHeading="Add your home"
      />
    );
  if (context === undefined || route !== undefined || householdId === undefined)
    return <StateView state="loading" />;
  const person = context.user_id ?? '';
  const unanswered = waitingFor ?? homes.all(person);

  const report = (name: string, extra: Record<string, string> = {}) => {
    reporter.report({ kind: 'funnel', name, route: ROUTES.propertyOnboarding, ...extra });
  };

  const create = async (another = false): Promise<void> => {
    patch({ createFailure: undefined });
    setAsking(false);
    setWaitingFor(homes.all(person));
    const content = payloadKey(householdId, fields);
    const added = await addHome({
      homes,
      person,
      household: householdId,
      content,
      another,
      now: () => new Date(),
      newKey: () => createIntent().idempotencyKey,
      // one step for each code: what was unclear of it stays so, and the code is the kept one
      send: (key) =>
        commands.run(`create:${key}`, content, (intent) =>
          api.call('createProperty', {
            idempotencyKey: key,
            correlationId: intent.correlationId,
            body: { household_id: householdId, address: buildAddressPayload(fields) },
          }),
        ),
    });
    if (!alive()) return; // the person changed or left: nothing of theirs continues
    setWaitingFor(undefined);
    setPresses((value) => value + 1);
    if (added.kind === 'ask') {
      setAsking(true);
      return;
    }
    const { outcome } = added;
    if (!outcome.ok) {
      patch({
        createFailure: {
          // refused now, but an earlier try may have added it: not "your account cannot add a home"
          state: stateToSay(outcome),
          failure: outcome.failure,
          retryAfterMs: outcome.retryAfterMs,
        },
      });
      return;
    }
    propertyStores(session).recentCreation.add(outcome.data.property_id);
    setCreated(outcome.data);
    setPhase('created');
    // FIX-HO-020 (OD-W7-21 A): no market id travels in an event any more
    report(FIRST_TASK_EVENTS.propertyCreated, { correlationId: outcome.intent.correlationId });
  };

  const submit = async (): Promise<void> => {
    const found = validateAddress(fields);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      focusAddressError(found);
      return;
    }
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
    report('zone_check_completed', { state });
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
    patch({ joinFailure: undefined, joinUnconfirmed: false });
    const zip = zipForCheck(fields);
    if (nextJoinStep({ consentChecked, consentGranted }) === 'blocked') return;
    setJoining(true);
    const result = await joinWaitlist({
      api,
      session,
      commands,
      zip,
      consentGranted,
      granted: () => {
        patch({ consentGranted: true });
      },
      alive,
    });
    if (result === undefined) return;
    setJoining(false);
    if (result.kind === 'joined') {
      patch({ joined: true });
      report('waitlist_joined_viewed');
      return;
    }
    if (result.kind === 'unconfirmed') {
      // a consent that is not on record after all is asked for again, never given by itself
      patch({
        joinUnconfirmed: true,
        ...(result.step === 'grant' ? { consentChecked: false } : {}),
      });
      return;
    }
    if (result.recovery === 'recheck_zone') {
      // the area opened meanwhile: say so and let the person press Continue; nothing is created
      setOut((current) => ({ ...forNewAddress(current), areaServed: true }));
      setPhase('form');
      return;
    }
    if (result.recovery === 'ask_consent') {
      patch({ consentGranted: false, consentChecked: false });
    }
    patch({ joinFailure: result.failure });
  };

  const sentBefore =
    unanswered.length === 0 ? null : (
      <UnansweredHomeNotice
        // after every press the homes are read again
        key={String(presses)}
        asked={unanswered}
        again={
          phase === 'out'
            ? 'To send it again, choose the same address and save it as your home.'
            : 'To send it again, enter the same address and press Continue.'
        }
        busy={checking || joining || commands.pending !== undefined}
        onFound={() => {
          // only this ends the wait: looking at a home says nothing of the one that was sent
          const [found] = unanswered;
          if (found !== undefined) homes.remove(person, found.key);
          setAsking(false);
          setPresses((value) => value + 1);
          document.querySelector('h1')?.focus();
        }}
      />
    );
  const question = asking ? (
    <AnotherHomeQuestion
      unsure={unknownOf(unanswered).length > 1}
      busy={checking || commands.pending !== undefined}
      onYes={() => void create(true)}
      onNo={() => {
        setAsking(false);
      }}
    />
  ) : null;
  const busy = checking || joining || commands.pending !== undefined;
  const failureView = (failure: Failure | undefined, retry: () => void, denied?: string) =>
    failure === undefined ? null : (
      <>
        {failure.state === 'forbidden' && denied !== undefined ? (
          <p role="alert">{denied}</p>
        ) : null}
        <StateView
          state={failure.state}
          change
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
        diagnoseHref={forDiagnosis ? ROUTES.diagnoseFor(created.property_id) : undefined}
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
          {joinUnconfirmed ? (
            <p role="alert" data-testid="join-unconfirmed">
              {JOIN_NOT_CONFIRMED}
            </p>
          ) : null}
          {failureView(joinFailure, () => void join())}
        </OutOfAreaView>
        {failureView(
          createFailure,
          () => void create(),
          'Your account cannot add a home to this household.',
        )}
        {sentBefore}
        {question}
        <p>
          <button
            className="secondary"
            type="button"
            disabled={busy}
            onClick={() => {
              setOut(forNewAddress);
              setAsking(false);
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
      {...(forDiagnosis ? { lead: FOR_DIAGNOSIS } : {})}
      fields={fields}
      errors={errors}
      busy={busy}
      households={households}
      householdId={householdId}
      onHousehold={(id) => {
        setAsking(false);
        setChosenHousehold(id);
      }}
      onChange={(name, value) => {
        if (name === 'postal' && value !== fields.postal) setOut(forNewAddress);
        setAsking(false);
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
              withdraw it on{' '}
              <Link className="in-text" href={ROUTES.waitlist}>
                your waitlist page
              </Link>
              .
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
      {sentBefore}
      {question}
    </AddressFormView>
  );
}

'use client';

import type { BusinessSettingListResponse, BusinessSettingResponse } from '@fixora/api-client';
import { StateView, When } from '@fixora/staff-shell';
import { useEffect, useMemo, useRef, useState } from 'react';

import {
  BUSINESS_SETTING_DECIDE_PERMISSION,
  BUSINESS_SETTING_DRAFT_PERMISSION,
  holds,
} from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useDraft } from '../../lib/commands/use-draft';
import { useReadWhenActionsReturn, useScreenRead } from '../../lib/commands/use-screen-read';
import { type ChangeStep, SUPPORT_CONTACT, readSettings } from '../../lib/config/config-api';
import { type OpenChange, PLACEHOLDER_MARK, nextStepOf } from '../../lib/config/contact';
import { type ConfigRefusal, configCopy, configRefusalCopy } from '../../lib/config/refusals';
import { useShell } from '../../lib/shell-context';
import type { OnePanel } from '../../lib/use-open';
import type { Outcome } from '../common/command';
import { OutcomeNotice } from '../common/outcome';
import { RefusalNotice } from '../common/refusal-notice';
import { Changes, Reading, ScreenHead } from '../common/screen';
import {
  type ConfigContext,
  ContactPairs,
  GoBackForm,
  SetContactForm,
  StepForm,
  stepPanelId,
} from './config-forms';

/**
 * `/manage/config` (FIX-MGMT-008 Part 2, ADR-0024): the support contact, the one business setting that
 * is neither a policy nor a flag. What is in use, what is on its way, and the one next step. Every
 * contact entered here is an example; the owners approved no real one (FD-15, OD-W11-09).
 */

const REPORT = Object.freeze({ name: 'config_load_failed', route: '/manage/config' });

const STATUS_WORDS: Readonly<Record<string, string>> = Object.freeze({
  DRAFT: 'Draft',
  VALIDATED: 'Waits for approval',
  APPROVED: 'Approved, not in use yet',
});

const STEP_PERMISSION: Readonly<Record<ChangeStep, string>> = Object.freeze({
  validate: BUSINESS_SETTING_DRAFT_PERMISSION,
  approve: BUSINESS_SETTING_DECIDE_PERMISSION,
  activate: BUSINESS_SETTING_DECIDE_PERMISSION,
  decline: BUSINESS_SETTING_DECIDE_PERMISSION,
});

function Coming({
  change,
  setting,
  context,
  one,
  permissions,
  me,
}: {
  readonly change: OpenChange;
  readonly setting: BusinessSettingResponse;
  readonly context: ConfigContext | undefined;
  readonly one: OnePanel;
  readonly permissions: readonly string[] | undefined;
  readonly me: string | undefined;
}) {
  const next = nextStepOf(change, me);
  const allowed = (step: ChangeStep) => holds(permissions, STEP_PERMISSION[step]);
  const step = next === undefined || next === 'wait' || !allowed(next) ? undefined : next;
  const stepId = step === undefined ? undefined : stepPanelId(step, change);
  // the next step opens when it becomes the next one; what somebody has open stays
  const offered = useRef<string | undefined>(one.open === '' ? undefined : stepId);
  const { choose } = one;
  useEffect(() => {
    if (stepId !== undefined && offered.current !== stepId) choose(stepId);
    offered.current = stepId;
  }, [stepId, choose]);
  const form = (name: ChangeStep) =>
    context === undefined ? null : (
      <StepForm
        key={stepPanelId(name, change)}
        step={name}
        context={context}
        one={one}
        change={change}
        examplesAccepted={setting.placeholders_permitted}
      />
    );
  const mayDecline = allowed('decline');
  return (
    <section className="card record" aria-labelledby="contact-coming" data-testid="contact-coming">
      <div className="record-head">
        <h2 id="contact-coming">New contact</h2>
        <span className="chip">{STATUS_WORDS[change.status] ?? change.status}</span>
      </div>
      <ContactPairs contact={change.value} />
      <p className="help">
        {change.kind === 'rollback' ? 'The contact used before, again. ' : ''}
        Written by {change.drafted_by === me ? 'you' : 'another administrator'},{' '}
        <When iso={change.drafted_at} />.
      </p>
      {next === 'wait' ? (
        <p className="notice" data-testid="contact-waits">
          You wrote this contact, so another administrator has to approve it. Ask one to open this
          page.
        </p>
      ) : next !== undefined && step === undefined ? (
        <p className="notice">The next step waits for an administrator who may do it.</p>
      ) : null}
      {context === undefined || (step === undefined && !mayDecline) ? null : (
        <Changes label="Steps for the new contact">
          {step === undefined ? null : form(step)}
          {mayDecline ? form('decline') : null}
        </Changes>
      )}
    </section>
  );
}

function ContactSetting({
  setting,
  context,
}: {
  readonly setting: BusinessSettingResponse;
  readonly context: ConfigContext | undefined;
}) {
  const shell = useShell();
  const [panel, setPanel] = useDraft('config:panel');
  const one = useMemo((): OnePanel => ({ open: panel, choose: setPanel }), [panel, setPanel]);
  const { current, previous } = setting;
  const [change] = setting.open_changes;
  const version = current?.version ?? 0;
  const mayWrite = holds(shell.permissions, BUSINESS_SETTING_DRAFT_PERMISSION);
  // only examples can be entered here: where none is accepted, no new contact is offered, and the one
  // before this one only when it is no example
  const examples = setting.placeholders_permitted;
  const earlier = previous !== null && (examples || !previous.value.placeholder) ? previous : null;
  return (
    <>
      <section className="card record" aria-labelledby="contact-now" data-testid="contact-now">
        <h2 id="contact-now">On the support pages now</h2>
        {current === null ? (
          <p>No contact yet. The support pages say that the support line is not open.</p>
        ) : (
          <>
            <ContactPairs contact={current.value} />
            <p className="help">
              Since <When iso={current.in_use_since} />.
            </p>
          </>
        )}
        {change === undefined && mayWrite && !examples ? (
          <p className="notice" data-testid="contact-examples-only">
            A new contact cannot be entered here yet: this page can only enter examples, and the
            live service does not accept them.
          </p>
        ) : null}
        {change !== undefined ||
        context === undefined ||
        !mayWrite ||
        (!examples && earlier === null) ? null : (
          <Changes label="Changes to the contact">
            {/* a version in use gives a new form: a typed one is kept in the draft store */}
            {examples ? (
              <SetContactForm key={version} context={context} one={one} version={version} />
            ) : null}
            {earlier === null ? null : (
              <GoBackForm
                key={`back:${String(version)}`}
                context={context}
                one={one}
                version={version}
                previous={earlier.value}
              />
            )}
          </Changes>
        )}
      </section>
      {change === undefined ? null : (
        <Coming
          key={change.business_setting_change_id}
          change={change}
          setting={setting}
          context={context}
          one={one}
          permissions={shell.permissions}
          me={shell.userId}
        />
      )}
    </>
  );
}

export function ConfigScreen() {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const { state, refresh, reading } = useScreenRead<BusinessSettingListResponse, ConfigRefusal>(
    readSettings,
    REPORT,
  );
  const [outcome, setOutcome] = useState<Outcome<ConfigRefusal> | undefined>(undefined);
  const [blocked, setBlocked] = useState<ConfigRefusal | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'config_opened', route: '/manage/config' });
  }, [reporter]);
  useReadWhenActionsReturn(shell.actionsAllowed, refresh);

  const refusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const secondFactor = blocked ?? (refusal?.effect === 'second_factor' ? refusal : undefined);
  if (secondFactor !== undefined) {
    return (
      <>
        <StateView state="second_factor_required" reference={secondFactor.reference} />
        {shell.retryAccess === undefined ? null : (
          <button type="button" onClick={shell.retryAccess}>
            Enter the code
          </button>
        )}
      </>
    );
  }

  const context: ConfigContext | undefined =
    deps === undefined || !shell.actionsAllowed
      ? undefined
      : {
          deps,
          blocked:
            state.phase === 'ready' && state.stale !== undefined
              ? 'stale'
              : reading
                ? 'reading'
                : undefined,
          onOutcome: setOutcome,
          refresh,
          onBlock: setBlocked,
        };
  const setting =
    state.phase === 'ready'
      ? state.data.business_settings.find(({ setting_key }) => setting_key === SUPPORT_CONTACT)
      : undefined;

  return (
    <>
      <ScreenHead
        title="Support contact"
        lead="The phone number, email address and hours that customers and companies see on their Support page."
        guard={`Only example contacts can be entered here ${PLACEHOLDER_MARK}. The owners have not chosen a real one yet, and the live service does not accept an example.`}
        again={{
          what: 'the support contact',
          onClick: refresh,
          reading,
        }}
        aboutTitle="How the contact changes"
        about={
          <p>
            Somebody enters a new contact and makes it ready. A second administrator approves it.
            Then it is started. Until that moment the support pages show the old one.
          </p>
        }
      />
      {outcome === undefined ? null : (
        <OutcomeNotice
          outcome={outcome}
          copyOf={configRefusalCopy}
          reads={{ failed: refusal !== undefined, running: reading }}
        />
      )}
      {state.phase === 'loading' ? <Reading>Reading the support contact.</Reading> : null}
      {state.phase === 'failed' ? (
        <RefusalNotice
          id={state.refusal.id}
          copy={configCopy(state.refusal.id)}
          reference={state.refusal.reference}
        />
      ) : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <RefusalNotice
          id={state.stale.id}
          copy={{
            title: 'The support contact could not be read again',
            body: 'What is shown may be out of date, so changes are switched off until a read succeeds.',
          }}
          reference={state.stale.reference}
        />
      ) : null}
      {setting === undefined ? null : <ContactSetting setting={setting} context={context} />}
    </>
  );
}

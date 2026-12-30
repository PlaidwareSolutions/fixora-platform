'use client';

import type { BusinessSettingChangeResponse } from '@fixora/api-client';
import type { ReactNode } from 'react';

import type { ManagementOperation } from '../../lib/commands/power-actions';
import type { ActionReportNames } from '../../lib/commands/use-action';
import { useDraft } from '../../lib/commands/use-draft';
import { type ChangeStep, draftChange, takeStep } from '../../lib/config/config-api';
import {
  type Contact,
  type OpenChange,
  PLACEHOLDER_MARK,
  type Typed,
  phoneText,
  typedEmail,
  typedHours,
  typedPhone,
} from '../../lib/config/contact';
import type { ConfigRefusal } from '../../lib/config/refusals';
import { reasonProblem } from '../../lib/policies/lifecycle';
import type { OnePanel } from '../../lib/use-open';
import { Command, type FormContext, applied } from '../common/command';
import { ReasonField } from '../policies/lifecycle-forms';

/** The changes of the support contact (FIX-MGMT-008 Part 2): enter one, go back, and the four steps. */

const REPORTS: ActionReportNames = Object.freeze({
  ok: 'config_changed',
  failed: 'config_action',
  route: '/manage/config',
});

export type ConfigContext = FormContext<ConfigRefusal>;

export const SET_PANEL_ID = 'contact-set';
export const stepPanelId = (step: ChangeStep, change: OpenChange): string =>
  `contact-${step}-${change.business_setting_change_id}`;

export function ContactPairs({ contact }: { readonly contact: Contact }) {
  return (
    <>
      <dl className="pairs">
        <div>
          <dt>Phone</dt>
          <dd>{phoneText(contact.phone)}</dd>
        </div>
        <div>
          <dt>Email</dt>
          <dd>{contact.email}</dd>
        </div>
        <div>
          <dt>Hours</dt>
          <dd>{contact.hours}</dd>
        </div>
      </dl>
      {contact.placeholder ? <p className="help">An example {PLACEHOLDER_MARK}</p> : null}
    </>
  );
}

const WHY = 'Why? (kept in the history)';

function TextField({
  id,
  label,
  hint,
  value,
  typed,
  type,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly value: string;
  readonly typed: Typed;
  readonly type: 'tel' | 'email' | 'text';
  readonly onChange: (value: string) => void;
}) {
  const problem = value === '' || !('problem' in typed) ? undefined : typed.problem;
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        // an address is checked in our own words, not the browser's
        type={type === 'email' ? 'text' : type}
        inputMode={type}
        value={value}
        maxLength={254}
        autoComplete="off"
        aria-invalid={problem === undefined ? undefined : true}
        aria-describedby={problem === undefined ? `${id}-hint` : `${id}-problem`}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {problem === undefined ? (
        <p className="help" id={`${id}-hint`}>
          {hint}
        </p>
      ) : (
        <p className="field-error" id={`${id}-problem`}>
          {problem}
        </p>
      )}
    </>
  );
}

export function SetContactForm({
  context,
  one,
  version,
}: {
  readonly context: ConfigContext;
  readonly one: OnePanel;
  /** The version in use; 0 when none is. */
  readonly version: number;
}) {
  const id = SET_PANEL_ID;
  const [phone, setPhone, resetPhone] = useDraft('config:phone');
  const [email, setEmail, resetEmail] = useDraft('config:email');
  const [hours, setHours, resetHours] = useDraft('config:hours');
  const [reason, setReason, resetReason] = useDraft('config:set:reason');
  const read = { phone: typedPhone(phone), email: typedEmail(email), hours: typedHours(hours) };
  const contact: Contact | undefined =
    'value' in read.phone && 'value' in read.email && 'value' in read.hours
      ? {
          phone: read.phone.value,
          email: read.email.value,
          hours: read.hours.value,
          // the owners approved no real contact: every one entered here is an example
          placeholder: true,
        }
      : undefined;
  const title = version === 0 ? 'Set a contact' : 'Change the contact';
  return (
    <Command<BusinessSettingChangeResponse, ConfigRefusal>
      context={context}
      reports={REPORTS}
      id={id}
      reportAs="draft_contact"
      operation="draftBusinessSettingChange"
      reason={reason}
      title={title}
      level={3}
      one={one}
      valid={contact !== undefined && reasonProblem(reason) === undefined}
      statement={
        contact === undefined ? null : (
          <>
            <ContactPairs contact={contact} />
            <p>
              This only saves a draft. The support pages do not change until it is made ready,
              approved by another administrator and started.
            </p>
          </>
        )
      }
      send={() => draftChange(context.deps, version, contact, reason)}
      done={(_, replayed) => {
        for (const reset of [resetPhone, resetEmail, resetHours, resetReason]) reset();
        return {
          title: 'The draft was saved',
          detail: `Next, make it ready for approval.${applied(replayed)}`,
        };
      }}
    >
      <TextField
        id={`${id}-phone`}
        label="Phone number"
        hint="An example, like (512) 555-0142."
        type="tel"
        value={phone}
        typed={read.phone}
        onChange={setPhone}
      />
      <TextField
        id={`${id}-email`}
        label="Email address"
        hint="An example, like support@fixora.example."
        type="email"
        value={email}
        typed={read.email}
        onChange={setEmail}
      />
      <TextField
        id={`${id}-hours`}
        label="Hours"
        hint="One short line, like Monday to Friday, 8 am to 6 pm."
        type="text"
        value={hours}
        typed={read.hours}
        onChange={setHours}
      />
      <ReasonField id={`${id}-reason-input`} label={WHY} value={reason} onChange={setReason} />
    </Command>
  );
}

/** Going back: the contact of the version before, as a new one with the same steps. */
export function GoBackForm({
  context,
  one,
  version,
  previous,
}: {
  readonly context: ConfigContext;
  readonly one: OnePanel;
  readonly version: number;
  readonly previous: Contact;
}) {
  const id = 'contact-back';
  const [reason, setReason, resetReason] = useDraft('config:back:reason');
  return (
    <Command<BusinessSettingChangeResponse, ConfigRefusal>
      context={context}
      reports={REPORTS}
      id={id}
      reportAs="draft_earlier_contact"
      operation="draftBusinessSettingChange"
      reason={reason}
      title="Go back to the contact before this one"
      level={3}
      one={one}
      valid={reasonProblem(reason) === undefined}
      statement={
        <>
          <ContactPairs contact={previous} />
          <p>
            This saves it as a new draft. The support pages do not change until it is made ready,
            approved by another administrator and started.
          </p>
        </>
      }
      send={() => draftChange(context.deps, version, undefined, reason)}
      done={(_, replayed) => {
        resetReason();
        return {
          title: 'The earlier contact was saved as a draft',
          detail: `Next, make it ready for approval.${applied(replayed)}`,
        };
      }}
    >
      <ContactPairs contact={previous} />
      <ReasonField id={`${id}-reason-input`} label={WHY} value={reason} onChange={setReason} />
    </Command>
  );
}

const NOT_LIVE =
  'The live service does not accept example contacts. Throw this one away here, and try it in the test service.';

const STEPS: Readonly<
  Record<
    ChangeStep,
    {
      readonly title: string;
      readonly reportAs: string;
      readonly operation: ManagementOperation;
      readonly says: ReactNode;
      readonly done: string;
      readonly next: string;
    }
  >
> = Object.freeze({
  validate: {
    title: 'Make ready for approval',
    reportAs: 'validate_contact',
    operation: 'validateBusinessSettingChange',
    says: 'Fixora checks the contact once more. It is not in use yet. Nobody is told by itself: ask another administrator to open this page and approve it.',
    done: 'The contact is ready for approval',
    next: 'Next, another administrator opens this page and approves it.',
  },
  approve: {
    title: 'Approve this contact',
    reportAs: 'approve_contact',
    operation: 'approveBusinessSettingChange',
    says: 'Whoever wrote this contact cannot approve it; a second administrator has to. It is not in use until somebody starts it.',
    done: 'The contact was approved',
    next: 'It is not in use yet. Next, start using it.',
  },
  activate: {
    title: 'Start using this contact',
    reportAs: 'activate_contact',
    operation: 'activateBusinessSettingChange',
    says: 'Customers and companies see it on their Support page within a minute, instead of the one shown there now.',
    done: 'The contact is in use',
    next: 'The support pages show it within a minute.',
  },
  decline: {
    title: 'Throw this contact away',
    reportAs: 'decline_contact',
    operation: 'declineBusinessSettingChange',
    says: 'It was never in use and never will be. What the support pages show does not change.',
    done: 'The contact was thrown away',
    next: 'Nothing in use changed.',
  },
});

export function StepForm({
  step,
  context,
  one,
  change,
  examplesAccepted,
}: {
  readonly step: ChangeStep;
  readonly context: ConfigContext;
  readonly one: OnePanel;
  readonly change: OpenChange;
  readonly examplesAccepted: boolean;
}) {
  const id = stepPanelId(step, change);
  const words = STEPS[step];
  const [reason, setReason, resetReason] = useDraft(`config:${id}:reason`);
  const blockedBy =
    (step === 'approve' || step === 'activate') && change.value.placeholder && !examplesAccepted
      ? NOT_LIVE
      : undefined;
  return (
    <Command<BusinessSettingChangeResponse, ConfigRefusal>
      context={context}
      reports={REPORTS}
      id={id}
      reportAs={words.reportAs}
      operation={words.operation}
      reason={reason}
      title={words.title}
      level={3}
      one={one}
      valid={reasonProblem(reason) === undefined}
      blockedBy={blockedBy}
      statement={
        <>
          <ContactPairs contact={change.value} />
          <p>{words.says}</p>
        </>
      }
      send={() => takeStep(context.deps, step, change, reason)}
      done={(_, replayed) => {
        resetReason();
        return { title: words.done, detail: `${words.next}${applied(replayed)}` };
      }}
    >
      {blockedBy === undefined ? null : (
        <p className="notice" data-testid={`${id}-blocked`}>
          {blockedBy}
        </p>
      )}
      <ReasonField id={`${id}-reason-input`} label={WHY} value={reason} onChange={setReason} />
    </Command>
  );
}

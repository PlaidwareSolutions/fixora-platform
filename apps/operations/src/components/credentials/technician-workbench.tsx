'use client';

import type { SupplyCredentialResponse } from '@fixora/api-client';
import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { UUID } from '../../lib/credentials/bodies';
import { CASE_LINK } from '../../lib/credentials/case-link';
import { type CredentialDeps, workbenchScope } from '../../lib/credentials/credential-api';
import {
  backgroundCheckOffered,
  credentialOffer,
  evidenceOffered,
  technicianOffer,
} from '../../lib/credentials/offer';
import type { CredentialRefusal } from '../../lib/credentials/refusals';
import {
  type WorkbenchData,
  useCredentialDeps,
  useWorkbench,
} from '../../lib/credentials/use-credential-data';
import { ShellContext, useShell } from '../../lib/shell-context';
import { shortRef, when } from '../review/labels';
import { NotForRealData } from '../review/not-for-real-data';
import { BlockList, OverrideHistory } from './block-panel';
import { CredentialEvidence } from './credential-evidence';
import { CredentialNotice } from './credential-notice';
import {
  BackgroundCheckDecision,
  CredentialDecision,
  type DecisionContext,
  TechnicianDecision,
} from './decision-forms';
import { CREDENTIAL_KIND, CREDENTIAL_STATUS, TECHNICIAN_STATUS } from './labels';

/**
 * One technician's credential review workbench (FIX-OPSW-007 D-3 to D-12): the record, its own and
 * its company's credentials with the audited document read, the decisions the status allows, the
 * eligibility answer, the blocks and the override history. Everything is the server's read; the
 * offers are a presentation of the published transition table, and the server decides each command.
 */

function Back() {
  return (
    <p>
      <Link href="/ops/credentials">Back to the queue</Link>
    </p>
  );
}

const credentialLabel = (credential: SupplyCredentialResponse): string =>
  `${CREDENTIAL_KIND[credential.kind]} ${credential.credential_code}`;

function CredentialTable({
  title,
  testId,
  credentials,
  context,
  onBlock,
}: {
  readonly title: string;
  readonly testId: string;
  readonly credentials: readonly SupplyCredentialResponse[];
  readonly context: DecisionContext;
  readonly onBlock: (refusal: CredentialRefusal) => void;
}) {
  return (
    <section aria-label={title} data-section={testId}>
      <h3>{title}</h3>
      {credentials.length === 0 ? (
        <p data-testid={`${testId}-none`}>None.</p>
      ) : (
        <ul className="credentials">
          {credentials.map((credential) => (
            <li key={credential.id} data-credential={credential.id}>
              <p>
                <strong>{credentialLabel(credential)}</strong>:{' '}
                {CREDENTIAL_STATUS[credential.status]}; expires{' '}
                {credential.expires_at === null ? 'not stated' : when(credential.expires_at)}
                {credential.decision_reason_code === null
                  ? ''
                  : `; decision reason ${credential.decision_reason_code}`}
                .
              </p>
              {evidenceOffered(credential.status) ? (
                <CredentialEvidence
                  credentialId={credential.id}
                  deps={context.deps}
                  onBlock={onBlock}
                  onRefetch={context.onRefetch}
                />
              ) : null}
              {credentialOffer(credential.status).map((action) => (
                <CredentialDecision
                  key={`${action}:${String(credential.version)}`}
                  context={context}
                  action={action}
                  credentialId={credential.id}
                  version={credential.version}
                  label={credentialLabel(credential)}
                />
              ))}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function WorkbenchBody({
  data,
  context,
  userId,
  onBlock,
  notice,
}: {
  readonly data: WorkbenchData;
  readonly context: DecisionContext;
  readonly userId: string | undefined;
  readonly onBlock: (refusal: CredentialRefusal) => void;
  readonly notice: CredentialRefusal | undefined;
}) {
  const { technician, eligibility } = data;
  const offers = technicianOffer(technician.status);
  return (
    <>
      <section aria-labelledby="technician-title" data-section="technician">
        <h2 id="technician-title">The technician</h2>
        <dl>
          <dt>Status</dt>
          <dd data-testid="technician-status">{TECHNICIAN_STATUS[technician.status]}</dd>
          <dt>In this status since</dt>
          <dd>{when(technician.status_changed_at)}</dd>
          <dt>Company</dt>
          <dd>{shortRef(technician.contractor_id)}</dd>
          <dt>Service profile approved</dt>
          <dd>{technician.service_profile_approved ? 'Yes' : 'No'}</dd>
        </dl>
      </section>
      <section aria-labelledby="eligibility-title" data-section="eligibility">
        <h2 id="eligibility-title">Eligibility now</h2>
        <p data-testid="eligibility">
          {eligibility.eligible ? 'Eligible.' : 'Not eligible.'}{' '}
          {eligibility.policy_name === null
            ? 'No requirement set was used.'
            : `Requirement set ${eligibility.policy_name}${eligibility.policy_version === null ? '' : ` version ${String(eligibility.policy_version)}`}.`}
        </p>
        {eligibility.reason_codes.length === 0 ? null : (
          <ul aria-label="Reasons the server named" data-testid="eligibility-reasons">
            {eligibility.reason_codes.map((code) => (
              <li key={code}>
                <code>{code}</code>
              </li>
            ))}
          </ul>
        )}
        <p className="hint">The server’s answer, read with the record; it fails closed.</p>
      </section>
      <section aria-labelledby="credentials-title" data-section="credentials">
        <h2 id="credentials-title">Credentials</h2>
        <CredentialTable
          title="The technician’s own credentials"
          testId="technician-credentials"
          credentials={data.technicianCredentials}
          context={context}
          onBlock={onBlock}
        />
        <CredentialTable
          title="The company’s credentials"
          testId="company-credentials"
          credentials={data.companyCredentials}
          context={context}
          onBlock={onBlock}
        />
      </section>
      <section aria-labelledby="decisions-title" data-section="decisions">
        <h2 id="decisions-title">Decisions</h2>
        {notice === undefined ? null : <CredentialNotice refusal={notice} />}
        {offers.length === 0 ? (
          <p data-testid="no-decision">
            No onboarding decision is open for a technician in this status.
          </p>
        ) : null}
        {offers.map((action) => (
          <TechnicianDecision
            key={`${action.kind}:${'step' in action ? action.step : ''}:${String(technician.version)}`}
            context={context}
            action={action}
            technicianId={technician.id}
            version={technician.version}
          />
        ))}
        {backgroundCheckOffered(technician.status) ? (
          <BackgroundCheckDecision context={context} technicianId={technician.id} />
        ) : null}
      </section>
      <section aria-labelledby="blocks-title" data-section="blocks">
        <h2 id="blocks-title">Eligibility blocks</h2>
        <h3>On the technician</h3>
        <BlockList subject="technician" blocks={data.blocks.technician} context={context} />
        <h3>On the company</h3>
        <BlockList subject="company" blocks={data.blocks.contractor} context={context} />
        <h3>Override history of the technician</h3>
        <OverrideHistory subject="technician" entries={data.history.technician} userId={userId} />
        <h3>Override history of the company</h3>
        <OverrideHistory subject="company" entries={data.history.contractor} userId={userId} />
      </section>
      <section aria-labelledby="case-title" data-section="case-link">
        <h2 id="case-title">Operations case</h2>
        {/* Part 2 (D-12): the seam is unavailable by type; nothing here opens or changes a case */}
        <p data-testid="case-link-unavailable" data-available={String(CASE_LINK.available)}>
          Linking this review to an operations case is not available yet ({CASE_LINK.waitsFor}).
          Nothing here opens or changes a case.
        </p>
      </section>
    </>
  );
}

export function TechnicianWorkbench({ technicianId }: { readonly technicianId: string }) {
  const valid = UUID.test(technicianId);
  const { state, refresh, busy, offline } = useWorkbench(valid ? technicianId : undefined);
  const deps: CredentialDeps | undefined = useCredentialDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const [blocked, setBlocked] = useState<CredentialRefusal | undefined>(undefined);
  const [notice, setNotice] = useState<CredentialRefusal | undefined>(undefined);
  const [done, setDone] = useState<string | undefined>(undefined);
  const scope = workbenchScope(technicianId);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'case_opened', route: '/ops/credentials' });
  }, [reporter]);

  const listRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const secondFactor =
    blocked ?? (listRefusal?.effect === 'second_factor' ? listRefusal : undefined);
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

  const context: DecisionContext | undefined =
    deps === undefined
      ? undefined
      : {
          deps,
          scope,
          onDone: (message) => {
            setDone(message);
            refresh();
          },
          onRefetch: refresh,
          onBlock: setBlocked,
          onNotice: (refusal) => {
            if (refusal !== undefined) setDone(undefined);
            setNotice(refusal);
          },
        };
  // actions wait for a failed re-read, a lost connection and a read in flight (D-3)
  const actionsOff = (state.phase === 'ready' && state.stale !== undefined) || offline;

  return (
    <>
      <h1>Technician {shortRef(technicianId)}</h1>
      <NotForRealData />
      <Back />
      <p>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            shell.retryAccess?.();
            refresh();
          }}
        >
          Refresh
        </button>
      </p>
      {offline ? (
        <p className="notice" role="status" data-testid="offline">
          You are offline. Actions are switched off; the record is read again when you are back
          online. What you typed is kept.
        </p>
      ) : null}
      {done === undefined ? null : (
        <p role="status" data-testid="done">
          {done}
        </p>
      )}
      {!valid ? (
        <p role="status" data-testid="not-found">
          That is not a technician identifier.
        </p>
      ) : null}
      {valid && state.phase === 'loading' ? <p role="status">Reading the technician.</p> : null}
      {valid && state.phase === 'failed' ? <CredentialNotice refusal={state.refusal} /> : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <CredentialNotice refusal={state.stale} />
      ) : null}
      {valid && state.phase === 'ready' && context !== undefined ? (
        <ShellContext.Provider value={{ ...shell, staleLists: actionsOff, readingAgain: busy }}>
          <WorkbenchBody
            data={state.data}
            context={context}
            userId={shell.userId}
            onBlock={setBlocked}
            notice={notice}
          />
        </ShellContext.Provider>
      ) : null}
    </>
  );
}

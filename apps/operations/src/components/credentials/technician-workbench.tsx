'use client';

import Link from 'next/link';

import { availabilityOffered } from '../../lib/credentials/availability';
import { UUID } from '../../lib/credentials/bodies';
import { workbenchScope } from '../../lib/credentials/credential-api';
import {
  backgroundCheckOffered,
  skillsOffered,
  technicianOffer,
} from '../../lib/credentials/offer';
import { type WorkbenchData, useWorkbench } from '../../lib/credentials/use-credential-data';
import { shortRef, when } from '../review/labels';
import { AvailabilityPanel } from './availability-panel';
import { BlockList, OverrideHistory, PlaceBlock } from './block-panel';
import { CaseLinkSection } from './case-link-section';
import { CredentialNotice } from './credential-notice';
import { CredentialTable } from './credential-table';
import { BackgroundCheckDecision, TechnicianDecision } from './decision-forms';
import { TECHNICIAN_STATUS } from './labels';
import { type RecordBody, RecordScreen } from './record-screen';
import { SkillsPanel } from './skills-panel';

/**
 * One technician's credential review workbench (FIX-OPSW-007 D-3 to D-12): the record, its own and
 * its company's credentials with the audited document read, the decisions the status allows, the
 * eligibility answer, the skills, the times the technician can work, the blocks, the override history and the Operations case.
 * Everything is the server's read; the offers are a presentation of the published transition table,
 * and the server decides each command.
 */

export function WorkbenchBody({
  data,
  context,
  userId,
  onBlock,
  notice,
}: RecordBody<WorkbenchData>) {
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
          <dd>
            <Link href={`/ops/credentials/companies/${technician.contractor_id}`}>
              {shortRef(technician.contractor_id)}
            </Link>
          </dd>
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
      {skillsOffered(technician.status) ? (
        <SkillsPanel context={context} technicianId={technician.id} version={technician.version} />
      ) : null}
      {availabilityOffered(technician.status) ? (
        <AvailabilityPanel
          context={context}
          technicianId={technician.id}
          version={technician.version}
        />
      ) : null}
      <section aria-labelledby="blocks-title" data-section="blocks">
        <h2 id="blocks-title">Eligibility blocks</h2>
        <h3>On the technician</h3>
        <BlockList subject="technician" blocks={data.blocks.technician} context={context} />
        <PlaceBlock context={context} subject="technician" subjectId={technician.id} />
        <h3>On the company</h3>
        <BlockList subject="company" blocks={data.blocks.contractor} context={context} />
        <PlaceBlock context={context} subject="company" subjectId={technician.contractor_id} />
        <h3>Override history of the technician</h3>
        <OverrideHistory subject="technician" entries={data.history.technician} userId={userId} />
        <h3>Override history of the company</h3>
        <OverrideHistory subject="company" entries={data.history.contractor} userId={userId} />
      </section>
      <CaseLinkSection context={context} subject="TECHNICIAN" subjectId={technician.id} />
    </>
  );
}

export function TechnicianWorkbench({ technicianId }: { readonly technicianId: string }) {
  const valid = UUID.test(technicianId);
  const reading = useWorkbench(valid ? technicianId : undefined);
  return (
    <RecordScreen
      title={`Technician ${shortRef(technicianId)}`}
      noun="technician"
      scope={workbenchScope(technicianId)}
      valid={valid}
      reading={reading}
    >
      {(record) => <WorkbenchBody {...record} />}
    </RecordScreen>
  );
}

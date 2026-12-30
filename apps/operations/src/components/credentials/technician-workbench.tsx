'use client';

import { useMemo } from 'react';

import { availabilityOffered } from '../../lib/credentials/availability';
import { UUID } from '../../lib/credentials/bodies';
import { workbenchScope } from '../../lib/credentials/credential-api';
import {
  backgroundCheckOffered,
  skillsOffered,
  technicianOffer,
} from '../../lib/credentials/offer';
import { useCompanyNames } from '../../lib/credentials/use-company-names';
import { type WorkbenchData, useWorkbench } from '../../lib/credentials/use-credential-data';
import { shortRef } from '../review/labels';
import { AvailabilityPanel } from './availability-panel';
import { BlockList, OverrideHistory, PlaceBlock } from './block-panel';
import { CaseLinkSection } from './case-link-section';
import { CredentialNotice } from './credential-notice';
import { CredentialTable } from './credential-table';
import { BackgroundCheckDecision, TechnicianDecision } from './decision-forms';
import { TECHNICIAN_STATUS } from './labels';
import { CompanyLink, technicianTitle } from './names';
import { type RecordBody, RecordScreen } from './record-screen';
import { SkillsPanel } from './skills-panel';
import { Coded, Fact, When } from '../blocks';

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
  const companies = useCompanyNames(useMemo(() => [technician], [technician]));
  return (
    <div className="bench">
      <div className="bench-facts">
        <section className="card" aria-labelledby="technician-title" data-section="technician">
          <h2 id="technician-title">The technician</h2>
          <dl className="facts">
            <Fact label="Status" testId="technician-status">
              {TECHNICIAN_STATUS[technician.status]}
            </Fact>
            <Fact label="In this status since">
              <When iso={technician.status_changed_at} />
            </Fact>
            <Fact label="Company">
              <CompanyLink
                id={technician.contractor_id}
                name={companies.get(technician.contractor_id)}
              />
            </Fact>
            <Fact label="Service profile approved">
              {technician.service_profile_approved ? 'Yes' : 'No'}
            </Fact>
          </dl>
        </section>
        <section className="card" aria-labelledby="eligibility-title" data-section="eligibility">
          <h2 id="eligibility-title">Eligibility now</h2>
          <p data-testid="eligibility">
            {eligibility.eligible ? 'Eligible.' : 'Not eligible.'}{' '}
            {eligibility.policy_name === null
              ? 'No requirement set was used.'
              : `Requirement set ${eligibility.policy_name}${eligibility.policy_version === null ? '' : ` version ${String(eligibility.policy_version)}`}.`}
          </p>
          {eligibility.reason_codes.length === 0 ? null : (
            <ul
              className="plain-rows"
              aria-label="Reasons Fixora named"
              data-testid="eligibility-reasons"
            >
              {eligibility.reason_codes.map((code) => (
                <li key={code}>
                  <Coded code={code} />
                </li>
              ))}
            </ul>
          )}
          <p className="hint">
            Checked when the page was read. If the check cannot be made, the answer is not eligible.
          </p>
        </section>
      </div>
      <div className="bench-main">
        <section
          className="card deeds"
          aria-labelledby="credentials-title"
          data-section="credentials"
        >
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
        <section className="card deeds" aria-labelledby="decisions-title" data-section="decisions">
          <h2 id="decisions-title">Decisions</h2>
          {notice === undefined ? null : <CredentialNotice refusal={notice} />}
          {offers.length === 0 ? (
            <p className="nothing-yet" data-testid="no-decision">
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
          <SkillsPanel
            context={context}
            technicianId={technician.id}
            version={technician.version}
          />
        ) : null}
        {availabilityOffered(technician.status) ? (
          <AvailabilityPanel
            context={context}
            technicianId={technician.id}
            version={technician.version}
          />
        ) : null}
        <section className="card deeds" aria-labelledby="blocks-title" data-section="blocks">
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
      </div>
      <div className="bench-more">
        <CaseLinkSection context={context} subject="TECHNICIAN" subjectId={technician.id} />
      </div>
    </div>
  );
}

export function TechnicianWorkbench({ technicianId }: { readonly technicianId: string }) {
  const valid = UUID.test(technicianId);
  const reading = useWorkbench(valid ? technicianId : undefined);
  return (
    <RecordScreen
      title={`Technician ${shortRef(technicianId)}`}
      name={({ technician }) => technicianTitle(technician.created_at)}
      reference={shortRef(technicianId)}
      lead="The record, the credentials, and the decisions its status allows."
      chip={(data) => TECHNICIAN_STATUS[data.technician.status]}
      noun="technician"
      scope={workbenchScope(technicianId)}
      valid={valid}
      reading={reading}
    >
      {(record) => <WorkbenchBody {...record} />}
    </RecordScreen>
  );
}

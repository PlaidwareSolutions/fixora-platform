'use client';

import { MoreButton } from '@fixora/staff-shell';
import { UUID } from '../../lib/credentials/bodies';
import { companyScope } from '../../lib/credentials/credential-api';
import {
  type CompanyData,
  useCompany,
  useCompanyTechnicians,
} from '../../lib/credentials/use-credential-data';
import { CompanyPaymentSetup } from '../payments/company-payment-setup';
import { shortRef } from '../review/labels';
import { BlockList, OverrideHistory, PlaceBlock } from './block-panel';
import { CaseLinkSection } from './case-link-section';
import { CredentialNotice } from './credential-notice';
import { CredentialTable } from './credential-table';
import { InvitationPanel } from './invitation-panel';
import { TechnicianLink } from './names';
import { TECHNICIAN_STATUS } from './labels';
import { type RecordBody, RecordScreen } from './record-screen';
import { Cell, Fact, Loading, Records, RowHead, When } from '../blocks';

/**
 * One company (FIX-OPSW-007 Part 2, P2-5): the company, its administrator's invitation, its
 * setup at the payment provider (FIX-OPSW-008; G-COM-002-11 a), its
 * technicians in every status, its own credentials, its blocks with their history, and its case.
 */

function Technicians({ company }: { readonly company: CompanyData }) {
  const { state, busy, offline, showMore } = useCompanyTechnicians(company.contractorId, company);
  return (
    <section
      className="card"
      aria-labelledby="company-technicians-title"
      data-section="company-technicians"
    >
      <h2 id="company-technicians-title">Technicians</h2>
      {state.phase === 'loading' ? <Loading>Reading the technicians.</Loading> : null}
      {state.phase === 'failed' ? (
        <CredentialNotice refusal={state.refusal} reads="unsaid" />
      ) : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <CredentialNotice refusal={state.stale} reads="unsaid" />
      ) : null}
      {state.phase !== 'ready' ? null : state.data.technicians.length === 0 ? (
        <p className="nothing-yet" data-testid="company-technicians-none">
          The company has no technician. Its administrator adds them on the contractor app.
        </p>
      ) : (
        <Records
          label="Technicians of the company"
          caption="In every status, active and suspended ones too"
          columns={['Technician', 'Status', 'In this status since']}
        >
          {state.data.technicians.map((technician) => (
            <tr role="row" key={technician.id}>
              <RowHead>
                <TechnicianLink id={technician.id} technician={technician} />
              </RowHead>
              <Cell label="Status">
                <span className="chip">{TECHNICIAN_STATUS[technician.status]}</span>
              </Cell>
              <Cell label="In this status since">
                <When iso={technician.status_changed_at} />
              </Cell>
            </tr>
          ))}
        </Records>
      )}
      {state.phase === 'ready' ? (
        <MoreButton
          more={state.data.more}
          reading={busy}
          failed={state.stale !== undefined}
          off={offline}
          onMore={showMore}
        >
          Show more
        </MoreButton>
      ) : null}
    </section>
  );
}

export function CompanyBody({ data, context, userId, onBlock, notice }: RecordBody<CompanyData>) {
  const { company, contractorId } = data;
  return (
    <>
      {notice === undefined ? null : <CredentialNotice refusal={notice} />}
      <div className="bench">
        <div className="bench-facts">
          <section className="card" aria-labelledby="company-title" data-section="company">
            <h2 id="company-title">The company</h2>
            {company === 'not_permitted' ? (
              <p data-testid="company-not-permitted">
                Your account may not see the company’s own record, so its name is not shown. The
                sections below are about the reference shown here. Check it before you act.
              </p>
            ) : null}
            <dl className="facts">
              {company === 'not_permitted' ? null : (
                <>
                  <Fact label="Legal name" testId="company-name">
                    {company.legal_name}
                  </Fact>
                </>
              )}
              <Fact label="Reference">
                <code>{contractorId}</code>
              </Fact>
            </dl>
          </section>
          <InvitationPanel context={context} contractorId={contractorId} />
        </div>
        <div className="bench-main">
          <CompanyPaymentSetup companyId={contractorId} page={data} />
          <Technicians company={data} />
          <section
            className="card deeds"
            aria-labelledby="credentials-title"
            data-section="credentials"
          >
            <h2 id="credentials-title">Credentials</h2>
            <CredentialTable
              title="The company’s credentials"
              testId="company-credentials"
              credentials={data.credentials}
              context={context}
              onBlock={onBlock}
            />
          </section>
          <section className="card deeds" aria-labelledby="blocks-title" data-section="blocks">
            <h2 id="blocks-title">Eligibility blocks</h2>
            <h3>On the company</h3>
            <BlockList subject="company" blocks={data.blocks} context={context} />
            <PlaceBlock context={context} subject="company" subjectId={contractorId} />
            <h3>Override history of the company</h3>
            <OverrideHistory subject="company" entries={data.history} userId={userId} />
          </section>
        </div>
        <div className="bench-more">
          <CaseLinkSection context={context} subject="CONTRACTOR" subjectId={contractorId} />
        </div>
      </div>
    </>
  );
}

export function CompanyPage({ contractorId }: { readonly contractorId: string }) {
  const valid = UUID.test(contractorId);
  const reading = useCompany(valid ? contractorId : undefined);
  return (
    <RecordScreen
      title={`Company ${shortRef(contractorId)}`}
      name={({ company }) => (company === 'not_permitted' ? undefined : company.legal_name)}
      reference={shortRef(contractorId)}
      lead="The company, its administrator’s invitation, its technicians and its credentials."
      noun="company"
      scope={companyScope(contractorId)}
      valid={valid}
      reading={reading}
    >
      {(record) => <CompanyBody {...record} />}
    </RecordScreen>
  );
}

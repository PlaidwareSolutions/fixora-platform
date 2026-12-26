'use client';

import Link from 'next/link';

import { UUID } from '../../lib/credentials/bodies';
import { companyScope } from '../../lib/credentials/credential-api';
import {
  type CompanyData,
  useCompany,
  useCompanyTechnicians,
} from '../../lib/credentials/use-credential-data';
import { NewSetupAddress } from '../payments/new-setup-address';
import { shortRef, when } from '../review/labels';
import { BlockList, OverrideHistory, PlaceBlock } from './block-panel';
import { CaseLinkSection } from './case-link-section';
import { CredentialNotice } from './credential-notice';
import { CredentialTable } from './credential-table';
import { InvitationPanel } from './invitation-panel';
import { TECHNICIAN_STATUS } from './labels';
import { type RecordBody, RecordScreen } from './record-screen';

/**
 * One company (FIX-OPSW-007 Part 2, P2-5): the company, its administrator's invitation, a new
 * setup address for its account at the payment provider (G-COM-002-11 a), its
 * technicians in every status, its own credentials, its blocks with their history, and its case.
 */

function Technicians({ company }: { readonly company: CompanyData }) {
  const { state, busy, offline, showMore } = useCompanyTechnicians(company.contractorId, company);
  return (
    <section aria-labelledby="company-technicians-title" data-section="company-technicians">
      <h2 id="company-technicians-title">Technicians</h2>
      {state.phase === 'loading' ? <p role="status">Reading the technicians.</p> : null}
      {state.phase === 'failed' ? <CredentialNotice refusal={state.refusal} /> : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <CredentialNotice refusal={state.stale} />
      ) : null}
      {state.phase !== 'ready' ? null : state.data.technicians.length === 0 ? (
        <p data-testid="company-technicians-none">
          The company has no technician. Its administrator adds them on the contractor app.
        </p>
      ) : (
        <table>
          <caption>In every status, active and suspended ones too</caption>
          <thead>
            <tr>
              <th scope="col">Technician</th>
              <th scope="col">Status</th>
              <th scope="col">In this status since</th>
            </tr>
          </thead>
          <tbody>
            {state.data.technicians.map((technician) => (
              <tr key={technician.id}>
                <th scope="row">
                  <Link
                    href={`/ops/credentials/${technician.id}`}
                    aria-label={`Open technician ${shortRef(technician.id)}`}
                  >
                    {shortRef(technician.id)}
                  </Link>
                </th>
                <td>{TECHNICIAN_STATUS[technician.status]}</td>
                <td>{when(technician.status_changed_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {state.phase === 'ready' && state.data.more ? (
        <p>
          <button type="button" onClick={showMore} disabled={busy || offline}>
            Show more
          </button>
        </p>
      ) : null}
    </section>
  );
}

export function CompanyBody({ data, context, userId, onBlock, notice }: RecordBody<CompanyData>) {
  const { company, contractorId } = data;
  return (
    <>
      {notice === undefined ? null : <CredentialNotice refusal={notice} />}
      <section aria-labelledby="company-title" data-section="company">
        <h2 id="company-title">The company</h2>
        {company === 'not_permitted' ? (
          <p data-testid="company-not-permitted">
            Your account may not see the company’s own record, so its name is not shown. The
            sections below are about the identifier shown here. Check it before you act.
          </p>
        ) : null}
        <dl>
          {company === 'not_permitted' ? null : (
            <>
              <dt>Legal name</dt>
              <dd data-testid="company-name">{company.legal_name}</dd>
            </>
          )}
          <dt>Identifier</dt>
          <dd>
            <code>{contractorId}</code>
          </dd>
        </dl>
      </section>
      <InvitationPanel context={context} contractorId={contractorId} />
      <NewSetupAddress companyId={contractorId} />
      <Technicians company={data} />
      <section aria-labelledby="credentials-title" data-section="credentials">
        <h2 id="credentials-title">Credentials</h2>
        <CredentialTable
          title="The company’s credentials"
          testId="company-credentials"
          credentials={data.credentials}
          context={context}
          onBlock={onBlock}
        />
      </section>
      <section aria-labelledby="blocks-title" data-section="blocks">
        <h2 id="blocks-title">Eligibility blocks</h2>
        <h3>On the company</h3>
        <BlockList subject="company" blocks={data.blocks} context={context} />
        <PlaceBlock context={context} subject="company" subjectId={contractorId} />
        <h3>Override history of the company</h3>
        <OverrideHistory subject="company" entries={data.history} userId={userId} />
      </section>
      <CaseLinkSection context={context} subject="CONTRACTOR" subjectId={contractorId} />
    </>
  );
}

export function CompanyPage({ contractorId }: { readonly contractorId: string }) {
  const valid = UUID.test(contractorId);
  const reading = useCompany(valid ? contractorId : undefined);
  return (
    <RecordScreen
      title={`Company ${shortRef(contractorId)}`}
      noun="company"
      scope={companyScope(contractorId)}
      valid={valid}
      reading={reading}
    >
      {(record) => <CompanyBody {...record} />}
    </RecordScreen>
  );
}

'use client';

import type { SupplyCredentialResponse } from '@fixora/api-client';

import { credentialOffer, evidenceOffered } from '../../lib/credentials/offer';
import type { CredentialRefusal } from '../../lib/credentials/refusals';
import { when } from '../review/labels';
import { CredentialEvidence } from './credential-evidence';
import { CredentialDecision, type DecisionContext } from './decision-forms';
import { CREDENTIAL_KIND, CREDENTIAL_STATUS } from './labels';

/**
 * The credentials of a technician or of a company with the audited document read and the decisions
 * the status allows (FIX-OPSW-007 D-4, D-6); the same on the technician's and the company's page.
 */

const credentialLabel = (credential: SupplyCredentialResponse): string =>
  `${CREDENTIAL_KIND[credential.kind]} ${credential.credential_code}`;

export function CredentialTable({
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

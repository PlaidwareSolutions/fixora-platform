'use client';

import type { SupplyCredentialResponse } from '@fixora/api-client';
import { CopyButton, dayText } from '@fixora/staff-shell';

import { credentialOffer, evidenceOffered } from '../../lib/credentials/offer';
import type { CredentialRefusal } from '../../lib/credentials/refusals';
import { CredentialEvidence } from './credential-evidence';
import { CredentialDecision, type DecisionContext } from './decision-forms';
import { CREDENTIAL_KIND, CREDENTIAL_STATUS, CREDENTIAL_TONE } from './labels';
import { Coded, Fact } from '../blocks';
import { readableCode } from '../../lib/words';

/**
 * The credentials of a technician or of a company with the audited document read and the decisions
 * the status allows (FIX-OPSW-007 D-4, D-6); the same on the technician's and the company's page.
 */

/** The code as words, then its kind; the code itself is under "Reference and version". */
const credentialLabel = (credential: SupplyCredentialResponse): string =>
  `${readableCode(credential.credential_code)} (${CREDENTIAL_KIND[credential.kind].toLowerCase()})`;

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
        <p className="nothing-yet" data-testid={`${testId}-none`}>
          None.
        </p>
      ) : (
        <ul className="plain-rows">
          {credentials.map((credential) => (
            <li key={credential.id} data-credential={credential.id}>
              <p className="title-line">
                <strong>{credentialLabel(credential)}</strong>
                <span className="chip" data-tone={CREDENTIAL_TONE[credential.status]}>
                  {CREDENTIAL_STATUS[credential.status]}
                </span>
              </p>
              <p className="row-note">
                {/* a day, kept as its midnight in UTC: no time of day, and the same day in every zone */}
                Expires{' '}
                {credential.expires_at === null
                  ? 'not stated'
                  : dayText(credential.expires_at, 'UTC')}
                {credential.decision_reason_code === null ? null : (
                  <>
                    ; decision reason <Coded code={credential.decision_reason_code} />
                  </>
                )}
              </p>
              {/* what a manual action on a case asks for (G-OPS-006-2) */}
              <details className="support">
                <summary>Reference and version</summary>
                <dl className="facts">
                  <Fact label="Credential code">
                    <code>{credential.credential_code}</code>
                  </Fact>
                  <Fact label="Credential reference">
                    <code>{credential.id}</code>
                  </Fact>
                  <Fact label="Credential version">{credential.version}</Fact>
                </dl>
                <p>
                  <CopyButton text={credential.id} name="credential reference" />
                </p>
              </details>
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

'use client';

import type { ContractorAgreementResponse, ContractorResponse } from '@fixora/api-client';
import { useEffect, useId, useState } from 'react';

import { AGREEMENT_STATUS_COPY, acceptedAt, legalNameProblem } from '../lib/agreement';
import { useServices } from '../lib/app-context';
import { stateToSay } from '../lib/commands';
import { offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import { useCommand, useLoad } from '../lib/use-server';
import { CommandFailure } from './command-failure';
import { OrganizationView } from './organization-view';
import { PageHead, RefusedPage, focusOnMount } from './page';
import { StateView } from './state-view';

/**
 * The company profile and the agreement (FIX-CON-002). Everything shown is what the server answered
 * for the signed-in company. The profile is the legal name, the only profile field the Supply
 * specification names. The agreement is a versioned placeholder (OD-W3-01): with no active version
 * the screen says so and offers nothing to accept; an acceptance names its version by label and the
 * server records who and when. The views are pure (props in, markup out); the containers read and
 * write through the generated client.
 */

export function ProfileForm({
  initialName,
  version,
  problem,
  pending,
  saved,
  onSubmit,
}: {
  readonly initialName: string;
  readonly version: number;
  readonly problem?: string | undefined;
  readonly pending: boolean;
  readonly saved: boolean;
  readonly onSubmit: (legalName: string) => void;
}) {
  const [name, setName] = useState(initialName);
  const [touched, setTouched] = useState(false);
  // typed since the last save: "Name saved." would be said of a name that is not saved
  const [edited, setEdited] = useState(false);
  const id = useId();
  const local = touched ? legalNameProblem(name) : undefined;
  const shown = local ?? problem;
  return (
    <form
      aria-label="Company name"
      data-version={version}
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (legalNameProblem(name) !== undefined) return;
        setEdited(false);
        onSubmit(name.trim());
      }}
      noValidate
    >
      <label htmlFor={`${id}-name`}>Legal name of the company</label>
      <input
        id={`${id}-name`}
        name="legal_name"
        type="text"
        autoComplete="organization"
        value={name}
        maxLength={400}
        aria-invalid={shown === undefined ? undefined : true}
        aria-describedby={shown === undefined ? undefined : `${id}-problem`}
        onChange={(event) => {
          setName(event.target.value);
          setEdited(true);
        }}
        onBlur={() => {
          setTouched(true);
        }}
      />
      {shown === undefined ? null : (
        <p className="problem" id={`${id}-problem`} role="alert" data-testid="profile-problem">
          {shown}
        </p>
      )}
      <p className="actions">
        <button type="submit" disabled={pending}>
          Save name
        </button>
      </p>
      {saved && !edited ? (
        <p className="done" tabIndex={-1} ref={focusOnMount} data-testid="profile-saved">
          Name saved.
        </p>
      ) : null}
    </form>
  );
}

export function AgreementPanel({
  agreement,
  pending,
  onAccept,
}: {
  readonly agreement: ContractorAgreementResponse;
  readonly pending: boolean;
  readonly onAccept: (versionLabel: string) => void;
}) {
  const copy = AGREEMENT_STATUS_COPY[agreement.status];
  const label = agreement.active_version_label;
  const history = agreement.acceptance;
  return (
    <section
      className="card"
      aria-labelledby="agreement-heading"
      data-testid="agreement"
      data-status={agreement.status}
    >
      <h2 id="agreement-heading">Agreement</h2>
      <p>
        <strong className="mark" data-tone={agreement.status === 'ACCEPTED' ? 'good' : undefined}>
          {copy.title}
        </strong>
      </p>
      <p>{copy.body}</p>
      {label === null ? null : (
        <p className="help">
          Current version: <code data-testid="agreement-version">{label}</code>
        </p>
      )}
      {history === null ? null : (
        <p className="help" data-testid="agreement-acceptance">
          Accepted version <code>{history.version_label}</code> on {acceptedAt(history.accepted_at)}
          .
        </p>
      )}
      {agreement.status === 'PENDING' && label !== null ? (
        <p className="actions">
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              onAccept(label);
            }}
          >
            Accept version {label}
          </button>
        </p>
      ) : null}
    </section>
  );
}

function ProfileSection({ contractorId }: { readonly contractorId: string }) {
  const { api, reporter } = useServices();
  const { result, retry } = useLoad<ContractorResponse>(
    (correlationId) => api.call('getContractor', { params: { contractorId }, correlationId }),
    `profile:${contractorId}`,
  );
  const command = useCommand<ContractorResponse>(retry);
  const [saved, setSaved] = useState(false);
  const [sent, setSent] = useState<string | undefined>(undefined);
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    );
  }
  const company = result.data;
  const failed = command.outcome !== undefined && !command.outcome.ok ? command.outcome : undefined;
  return (
    <section className="card" aria-labelledby="profile-heading">
      <h2 id="profile-heading">Company name</h2>
      <CommandFailure failed={failed} />
      {failed?.state === 'conflict' && sent !== undefined && sent !== company.legal_name ? (
        <p data-testid="profile-sent">
          You entered: <strong>{sent}</strong>
        </p>
      ) : null}
      {/* keyed by version: after a save or a reload to the latest version the form starts from it */}
      <ProfileForm
        key={company.version}
        initialName={company.legal_name}
        version={company.version}
        problem={failed?.state === 'validation' ? 'Check the legal name and try again.' : undefined}
        pending={command.pending}
        saved={saved && command.outcome?.ok === true}
        onSubmit={(legalName) => {
          setSaved(false);
          setSent(legalName);
          const request = {
            params: { contractorId },
            body: { expected_version: company.version, legal_name: legalName },
          };
          void command
            .submit(request, (intent) =>
              api.call('updateContractorProfile', {
                ...request,
                idempotencyKey: intent.idempotencyKey,
                correlationId: intent.correlationId,
              }),
            )
            .then((outcome) => {
              if (!outcome.ok) return;
              setSaved(true);
              reporter.report({ kind: 'funnel', name: 'profile_saved', route: ROUTES.profile });
              retry();
            });
        }}
      />
    </section>
  );
}

function AgreementSection({ contractorId }: { readonly contractorId: string }) {
  const { api, reporter } = useServices();
  const { result, retry } = useLoad<ContractorAgreementResponse>(
    (correlationId) =>
      api.call('getContractorAgreement', { params: { contractorId }, correlationId }),
    `agreement:${contractorId}`,
  );
  const command = useCommand<ContractorAgreementResponse>(retry);
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    );
  }
  const failed = command.outcome !== undefined && !command.outcome.ok ? command.outcome : undefined;
  return (
    <>
      {failed === undefined ? null : failed.failure.kind === 'api' &&
        failed.failure.code === 'SUPPLY_AGREEMENT_NOT_AVAILABLE' ? (
        // the agreement went away between the read and the click: show it as it is now
        <StateView state="conflict" reference={failed.failure.correlationId} />
      ) : (
        <StateView
          state={stateToSay(failed)}
          change
          reference={failed.failure.correlationId}
          retryAfterMs={failed.retryAfterMs}
        />
      )}
      <AgreementPanel
        agreement={result.data}
        pending={command.pending}
        onAccept={(versionLabel) => {
          const request = { params: { contractorId }, body: { version_label: versionLabel } };
          void command
            .submit(request, (intent) =>
              api.call('acceptContractorAgreement', {
                ...request,
                idempotencyKey: intent.idempotencyKey,
                correlationId: intent.correlationId,
              }),
            )
            .then((outcome) => {
              if (outcome.ok) {
                reporter.report({
                  kind: 'funnel',
                  name: 'agreement_accepted',
                  route: ROUTES.profile,
                });
              }
              retry();
            });
        }}
      />
    </>
  );
}

/** `/profile`: the business profile and the agreement, for the company's administrators. */
export function CompanyProfileScreen() {
  const { view, retry } = useOrganization();
  const { reporter } = useServices();
  const allowed = view.phase === 'ready' && offersSection(view.role, ROUTES.profile);
  useEffect(() => {
    if (allowed) reporter.report({ kind: 'funnel', name: 'profile_viewed', route: ROUTES.profile });
  }, [allowed, reporter]);
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!allowed) return <RefusedPage />;
  return (
    <>
      <PageHead title="Company profile" lead="Your company's name and its agreement with Fixora." />
      <div className="pair">
        <ProfileSection contractorId={view.organizationId} />
        <div>
          <AgreementSection contractorId={view.organizationId} />
        </div>
      </div>
    </>
  );
}

'use client';

import type {
  ContractorCredentialsResponse,
  SupplyCredentialResponse,
  TechnicianCredentialsResponse,
} from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { submitCommand } from '../lib/commands';
import {
  CODE_HINT,
  type CredentialForm,
  EMPTY_FORM,
  type FormField,
  REVIEW_NOTE,
  UPLOAD_OFF_NOTE,
  UPLOAD_PROBLEM_COPY,
  type UploadProblem,
  formProblems,
  rejectionCodeOf,
  toSubmission,
  uploadProblemOf,
} from '../lib/credentials';
import { offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import {
  CREDENTIAL_KIND_LABEL,
  CREDENTIAL_STATUS_LABEL,
  dateOf,
  labelOf,
} from '../lib/technician-status';
import type { FUNNEL_EVENTS } from '../lib/reporting';
import { putObject, xhrTransport } from '../lib/uploader';
import { useCommand, useLoad } from '../lib/use-server';
import { OrganizationView } from './organization-view';
import { StateView, type ViewState } from './state-view';

/**
 * The credentials of a company or of one of its technicians (FIX-CON-005). Everything shown is what
 * the server answered: a status is the server's word and the screen never advances, predicts or
 * improves it. There is no control to verify, reject or override a credential here (staff decide
 * on the Operations side), and finishing an upload says "received", never "approved". The views are
 * pure (props in, markup out); the containers read and write through the generated client.
 */

export type CredentialScope =
  | { readonly kind: 'company'; readonly contractorId: string }
  | { readonly kind: 'technician'; readonly technicianId: string };

/** The server accepts a document only for a credential still under review; no other row offers one. */
export const UPLOADABLE: ReadonlySet<string> = new Set(['SUBMITTED', 'VERIFYING']);

export function CredentialRows({
  credentials,
  renderUpload,
}: {
  readonly credentials: readonly SupplyCredentialResponse[];
  readonly renderUpload?: ((credential: SupplyCredentialResponse) => ReactNode) | undefined;
}) {
  if (credentials.length === 0) return <p>No credentials recorded.</p>;
  return (
    <ul aria-label="Credentials">
      {credentials.map((credential) => {
        const reason = rejectionCodeOf(credential);
        return (
          <li key={credential.id} data-testid="credential-row">
            {labelOf(CREDENTIAL_KIND_LABEL, credential.kind)}{' '}
            <code>{credential.credential_code}</code>:{' '}
            <strong data-testid="credential-status" data-status={credential.status}>
              {labelOf(CREDENTIAL_STATUS_LABEL, credential.status)}
            </strong>
            {credential.expires_at === null ? '' : `, expires ${dateOf(credential.expires_at)}`}
            {reason === undefined ? null : (
              <span data-testid="rejection-code">
                {' '}
                Reason code <code>{reason}</code>
              </span>
            )}
            {credential.kind === 'INSURANCE' ? (
              <span data-testid="insurance-hint">
                {' '}
                <Link href={ROUTES.insurance} className="action-link">
                  Manage insurance
                </Link>
              </span>
            ) : UPLOADABLE.has(credential.status) ? (
              renderUpload?.(credential)
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function AddCredentialForm({
  pending,
  serverProblem,
  onSubmit,
  headingLevel = 2,
}: {
  readonly pending: boolean;
  readonly serverProblem?: string | undefined;
  readonly onSubmit: (form: CredentialForm) => void;
  /** The level of the form's heading: 2 on the company screen, 3 inside a technician section. */
  readonly headingLevel?: 2 | 3;
}) {
  const Heading = headingLevel === 3 ? 'h3' : 'h2';
  const id = useId();
  const [form, setForm] = useState<CredentialForm>(EMPTY_FORM);
  const [touched, setTouched] = useState(false);
  const problems = touched ? formProblems(form) : {};
  const set = (patch: Partial<CredentialForm>): void => {
    setForm({ ...form, ...patch });
  };
  const text = (field: FormField, label: string, key: keyof CredentialForm, extra = {}) => (
    <p key={field}>
      <label htmlFor={`${id}-${field}`}>{label}</label>
      <input
        id={`${id}-${field}`}
        name={field}
        value={form[key]}
        aria-invalid={problems[field] === undefined ? undefined : true}
        aria-describedby={problems[field] === undefined ? undefined : `${id}-${field}-problem`}
        onChange={(event) => {
          set({ [key]: event.target.value });
        }}
        {...extra}
      />
      {problems[field] === undefined ? null : (
        <span id={`${id}-${field}-problem`} role="alert" data-testid={`problem-${field}`}>
          {problems[field]}
        </span>
      )}
    </p>
  );
  const licence = form.kind === 'LICENSE';
  return (
    <form
      aria-label="Add a credential"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (Object.keys(formProblems(form)).length === 0) onSubmit(form);
      }}
    >
      <Heading>Add a credential</Heading>
      <p className="notice">
        A renewal is a new credential: add it here and the earlier one stays on record.
      </p>
      <p>
        <label htmlFor={`${id}-kind`}>Kind</label>
        <select
          id={`${id}-kind`}
          name="kind"
          value={form.kind}
          onChange={(event) => {
            set({ kind: event.target.value === 'OTHER' ? 'OTHER' : 'LICENSE' });
          }}
        >
          <option value="LICENSE">{CREDENTIAL_KIND_LABEL.LICENSE}</option>
          <option value="OTHER">{CREDENTIAL_KIND_LABEL.OTHER}</option>
        </select>
      </p>
      {text('code', 'Credential code', 'code', { autoComplete: 'off', maxLength: 64 })}
      <p className="notice" data-testid="code-hint">
        {CODE_HINT}
      </p>
      {licence
        ? text('licenseNumber', 'Licence number', 'licenseNumber', { maxLength: 128 })
        : null}
      {licence
        ? text('issuingAuthority', 'Issued by', 'issuingAuthority', { maxLength: 200 })
        : null}
      {licence
        ? text('jurisdiction', 'Jurisdiction (for example XX-YY)', 'jurisdiction', {
            maxLength: 8,
          })
        : null}
      {text('issuedOn', 'Issued on (optional)', 'issuedOn', { type: 'date' })}
      {text('expiresOn', 'Expires on (optional)', 'expiresOn', { type: 'date' })}
      {serverProblem === undefined ? null : (
        <p role="alert" data-testid="submit-problem">
          {serverProblem}
        </p>
      )}
      <p>
        <button type="submit" disabled={pending}>
          Submit credential
        </button>
      </p>
    </form>
  );
}

export type UploadState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'working' }
  | { readonly phase: 'received' }
  | { readonly phase: 'problem'; readonly problem: UploadProblem }
  | { readonly phase: 'state'; readonly state: ViewState; readonly reference?: string };

/** The result line of an upload (pure). "Received" is not approval and says so. */
export function UploadStatus({ state }: { readonly state: UploadState }) {
  if (state.phase === 'idle') return null;
  if (state.phase === 'working') return <span role="status">Uploading.</span>;
  if (state.phase === 'received') {
    return (
      <span role="status" data-testid="upload-received">
        Document received. It has not been reviewed.
      </span>
    );
  }
  if (state.phase === 'problem') {
    return (
      <span role="alert" data-testid="upload-problem" data-problem={state.problem}>
        {UPLOAD_PROBLEM_COPY[state.problem]}
      </span>
    );
  }
  return state.reference === undefined ? (
    <StateView state={state.state} />
  ) : (
    <StateView state={state.state} reference={state.reference} />
  );
}

/**
 * One document for one credential: request a private upload link, send the file to it, then ask the
 * server to confirm what it stored. The link lives in this function only for the attempt.
 */
export function UploadControl({
  credentialId,
  code,
  uploadedEvent,
  route,
  state,
  setState,
  onReceived,
}: {
  readonly credentialId: string;
  readonly code: string;
  /** The funnel event of a received document (names only) and the screen it happened on. */
  readonly uploadedEvent?: (typeof FUNNEL_EVENTS)[number];
  readonly route: string;
  /** Held by the panel: a reload of the list unmounts the rows and must not lose the result. */
  readonly state: UploadState;
  readonly setState: (next: UploadState) => void;
  readonly onReceived: () => void;
}) {
  const { api, session, reporter } = useServices();
  const id = useId();
  const failure = (outcome: {
    readonly state: ViewState;
    readonly failure: {
      readonly kind: string;
      readonly code?: string;
      readonly correlationId: string;
    };
  }): UploadState => {
    const known =
      outcome.failure.code === undefined ? undefined : uploadProblemOf(outcome.failure.code);
    if (known !== undefined) return { phase: 'problem', problem: known };
    if (outcome.state === 'validation') return { phase: 'problem', problem: 'file_not_accepted' };
    return { phase: 'state', state: outcome.state, reference: outcome.failure.correlationId };
  };
  const run = async (file: File): Promise<void> => {
    if (file.type === '' || file.size < 1) {
      setState({ phase: 'problem', problem: 'file_not_accepted' });
      return;
    }
    setState({ phase: 'working' });
    // one upload, one person (G-CMD-RETRY-PERSON-1): the request and the confirm go out for the
    // person who chose the file; after a person change nothing more is sent
    const bound = session.bind();
    const asked = await submitCommand({
      session: bound,
      send: (intent) =>
        api.call('requestCredentialEvidenceUpload', {
          params: { credentialId },
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
          body: { content_type: file.type, size_bytes: file.size },
        }),
    });
    if (!asked.ok) {
      setState(failure(asked));
      return;
    }
    const sent = await putObject({
      link: {
        url: asked.data.upload_url,
        method: asked.data.method,
        headers: asked.data.required_headers,
        expiresAt: new Date(asked.data.expires_at),
      },
      body: file,
      transport: xhrTransport,
      now: Date.now,
    });
    // the PUT is the long wait: if the person changed during it the screen has started afresh
    if (!bound.current()) return;
    // an earlier attempt of this same object landed (the store refuses to overwrite): confirm it
    if (sent.kind !== 'stored' && sent.kind !== 'exists') {
      setState({ phase: 'problem', problem: sent.kind === 'expired' ? 'try_again' : 'not_stored' });
      return;
    }
    const confirmed = await submitCommand({
      session: bound,
      send: (intent) =>
        api.call('confirmCredentialEvidenceUpload', {
          params: { credentialId, evidenceId: asked.data.evidence_id },
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
    });
    if (!confirmed.ok) {
      setState(failure(confirmed));
      return;
    }
    setState({ phase: 'received' });
    reporter.report({
      kind: 'funnel',
      name: uploadedEvent ?? 'credential_document_uploaded',
      route,
    });
    onReceived();
  };
  return (
    <span className="upload" data-testid="upload-control">
      {' '}
      <label htmlFor={`${id}-file`}>Upload a document for {code}</label>{' '}
      <input
        id={`${id}-file`}
        type="file"
        disabled={state.phase === 'working'}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file !== undefined) void run(file);
        }}
      />{' '}
      <UploadStatus state={state} />
    </span>
  );
}

/** The panel: the list, the add form and, per row, the upload. Used for a company and for a technician. */
export function CredentialsPanel({
  scope,
  route,
  headingLevel = 2,
}: {
  readonly scope: CredentialScope;
  /** The level of the add-form heading, one below the section that mounts the panel. */
  readonly headingLevel?: 2 | 3;
  /** The route of the screen that mounts the panel: funnel events name it, not this component. */
  readonly route: string;
}) {
  const { api, reporter, settings } = useServices();
  const key = scope.kind === 'company' ? scope.contractorId : scope.technicianId;
  const { result, retry } = useLoad<ContractorCredentialsResponse | TechnicianCredentialsResponse>(
    (correlationId) =>
      scope.kind === 'company'
        ? api.call('listContractorCredentials', {
            params: { contractorId: scope.contractorId },
            correlationId,
          })
        : api.call('listTechnicianCredentials', {
            params: { technicianId: scope.technicianId },
            correlationId,
          }),
    `credentials-panel:${scope.kind}:${key}`,
  );
  const command = useCommand<SupplyCredentialResponse>(retry);
  const [formKey, setFormKey] = useState(0);
  const [uploads, setUploads] = useState<Readonly<Record<string, UploadState>>>({});
  const loaded = result.phase === 'success';
  // once per mount: a retry or a reload of the list is not another view
  const viewed = useRef(false);
  useEffect(() => {
    if (loaded && !viewed.current) {
      viewed.current = true;
      reporter.report({ kind: 'funnel', name: 'credentials_viewed', route });
    }
  }, [loaded, reporter, route]);
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    );
  }
  const uploadOffered = settings.storageOrigin !== undefined;
  const failed = command.outcome !== undefined && !command.outcome.ok ? command.outcome : undefined;
  const shown: ViewState | undefined = failed?.state;
  return (
    <>
      <CredentialRows
        credentials={result.data.credentials}
        renderUpload={
          uploadOffered
            ? (credential) => (
                <UploadControl
                  credentialId={credential.id}
                  code={credential.credential_code}
                  route={route}
                  state={uploads[credential.id] ?? { phase: 'idle' }}
                  setState={(next) => {
                    setUploads((held) => ({ ...held, [credential.id]: next }));
                  }}
                  onReceived={retry}
                />
              )
            : undefined
        }
      />
      <p className="notice" data-testid="review-note">
        {REVIEW_NOTE}
      </p>
      {uploadOffered || result.data.credentials.length === 0 ? null : (
        <p className="notice" data-testid="upload-off">
          {UPLOAD_OFF_NOTE}
        </p>
      )}
      {failed !== undefined && shown !== undefined && shown !== 'validation' ? (
        <StateView
          state={shown}
          reference={failed.failure.correlationId}
          retryAfterMs={failed.retryAfterMs}
        />
      ) : null}
      <AddCredentialForm
        headingLevel={headingLevel}
        key={formKey}
        pending={command.pending}
        serverProblem={shown === 'validation' ? 'Check what you entered and try again.' : undefined}
        onSubmit={(form) => {
          const body = toSubmission(form);
          void command
            .submit((intent) =>
              scope.kind === 'company'
                ? api.call('submitContractorCredential', {
                    params: { contractorId: scope.contractorId },
                    idempotencyKey: intent.idempotencyKey,
                    correlationId: intent.correlationId,
                    body,
                  })
                : api.call('submitTechnicianCredential', {
                    params: { technicianId: scope.technicianId },
                    idempotencyKey: intent.idempotencyKey,
                    correlationId: intent.correlationId,
                    body,
                  }),
            )
            .then((outcome) => {
              if (!outcome.ok) return;
              reporter.report({
                kind: 'funnel',
                name: 'credential_submitted',
                route,
              });
              setFormKey((value) => value + 1);
              retry();
            });
        }}
      />
    </>
  );
}

export function CredentialsScreen() {
  const { view, retry } = useOrganization();
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!offersSection(view.role, ROUTES.credentials)) return <StateView state="forbidden" />;
  return (
    <>
      <h1>Credentials</h1>
      <p className="notice">Statuses are as Fixora reports them.</p>
      <CredentialsPanel
        scope={{ kind: 'company', contractorId: view.organizationId }}
        route={ROUTES.credentials}
      />
    </>
  );
}

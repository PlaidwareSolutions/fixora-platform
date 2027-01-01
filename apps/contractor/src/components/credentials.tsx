'use client';

import type {
  ApiResult,
  ContractorCredentialsResponse,
  Intent,
  SubmitCredentialRequest,
  SupplyCredentialResponse,
  TechnicianCredentialsResponse,
} from '@fixora/api-client';
import { mayBeCarriedOut } from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { type SentBefore, unsettledSent } from '../lib/commands';
import { type UploadAttempt, uploadEvidence } from '../lib/credential-upload';
import {
  CODE_HINT,
  type CredentialForm,
  EMPTY_FORM,
  type FormField,
  REVIEW_NOTE,
  type Renewal,
  UPLOAD_OFF_NOTE,
  UPLOAD_PROBLEM_COPY,
  UPLOAD_UNCONFIRMED,
  type UploadProblem,
  formProblems,
  rejectionCodeOf,
  renewalOf,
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
  toneOf,
} from '../lib/technician-status';
import type { FUNNEL_EVENTS } from '../lib/reporting';
import { xhrTransport } from '../lib/uploader';
import { useCommand, useLoad } from '../lib/use-server';
import { codeWords } from '../lib/words';
import { CommandFailure } from './command-failure';
import { OrganizationView } from './organization-view';
import {
  AddPanel,
  PageHead,
  RefusedPage,
  RenewButton,
  RenewPanel,
  SavedNote,
  focusOnMount,
  focusRenewButton,
} from './page';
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
  onRenew,
  busy = false,
  renderUpload,
}: {
  readonly credentials: readonly SupplyCredentialResponse[];
  /** Opens the renewal of a row; insurance is renewed on its own screen. */
  readonly onRenew?: ((credential: SupplyCredentialResponse) => void) | undefined;
  readonly busy?: boolean;
  readonly renderUpload?: ((credential: SupplyCredentialResponse) => ReactNode) | undefined;
}) {
  if (credentials.length === 0) {
    return (
      <div className="empty">
        <span className="icon-chip" data-icon="badge" aria-hidden="true" />
        <p>No credentials yet. Use Add a credential below to add the first one.</p>
      </div>
    );
  }
  return (
    <ul className="rows" aria-label="Credentials">
      {credentials.map((credential) => {
        const reason = rejectionCodeOf(credential);
        return (
          <li key={credential.id} data-testid="credential-row">
            <span
              className="icon-chip"
              data-icon={credential.kind === 'INSURANCE' ? 'shield' : 'badge'}
              aria-hidden="true"
            />
            <div className="row-text">
              <span className="row-title" data-code={credential.credential_code}>
                {codeWords(credential.credential_code)}
              </span>
              <span className="row-note">
                {labelOf(CREDENTIAL_KIND_LABEL, credential.kind)}
                {credential.expires_at === null ? '' : `, expires ${dateOf(credential.expires_at)}`}
              </span>
              {reason === undefined ? null : (
                <span className="row-note" data-testid="rejection-code" data-code={reason}>
                  Reason: {codeWords(reason)}
                </span>
              )}
              {credential.kind === 'INSURANCE' ? (
                <Link href={ROUTES.insurance} className="action-link row-link">
                  Manage insurance
                </Link>
              ) : null}
            </div>
            <strong
              className="chip"
              data-tone={toneOf(credential.status)}
              data-testid="credential-status"
              data-status={credential.status}
            >
              {labelOf(CREDENTIAL_STATUS_LABEL, credential.status)}
            </strong>
            {onRenew !== undefined && renewalOf(credential) !== undefined ? (
              <RenewButton
                recordId={credential.id}
                name={codeWords(credential.credential_code)}
                busy={busy}
                onRenew={() => {
                  onRenew(credential);
                }}
              />
            ) : null}
            {credential.kind !== 'INSURANCE' && UPLOADABLE.has(credential.status)
              ? renderUpload?.(credential)
              : null}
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
  renewal,
  onCancel,
}: {
  readonly pending: boolean;
  readonly serverProblem?: string | undefined;
  readonly onSubmit: (form: CredentialForm) => void;
  /** The level of the form's heading: 2 on the company screen, 3 inside a technician section. */
  readonly headingLevel?: 2 | 3;
  /** The kind and the code of the record being renewed: shown as words and sent unchanged. */
  readonly renewal?: Renewal | undefined;
  readonly onCancel?: (() => void) | undefined;
}) {
  const id = useId();
  const [form, setForm] = useState<CredentialForm>({ ...EMPTY_FORM, ...renewal });
  const [touched, setTouched] = useState(false);
  const problems = touched ? formProblems(form) : {};
  const set = (patch: Partial<CredentialForm>): void => {
    setForm({ ...form, ...patch });
  };
  const text = (
    field: FormField,
    label: string,
    key: keyof CredentialForm,
    extra = {},
    hint?: ReactNode,
  ) => (
    <div key={field}>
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
      {hint}
    </div>
  );
  const license = form.kind === 'LICENSE';
  const title = renewal === undefined ? 'Add a credential' : `Renew ${codeWords(renewal.code)}`;
  const Panel = renewal === undefined ? AddPanel : RenewPanel;
  // a renewal starts at its first empty field
  const first = renewal === undefined ? {} : { ref: focusOnMount };
  const hint = (
    <p className="help" data-testid="code-hint">
      {CODE_HINT}
    </p>
  );
  return (
    <Panel title={title} headingLevel={headingLevel}>
      <form
        aria-label={title}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          setTouched(true);
          if (Object.keys(formProblems(form)).length === 0) onSubmit(form);
        }}
      >
        <p className="help">
          {renewal === undefined
            ? 'A renewal is a new credential: add it here and the earlier one stays on record.'
            : `${labelOf(CREDENTIAL_KIND_LABEL, renewal.kind)}. A renewal is a new credential; the earlier one stays on record.`}
        </p>
        {renewal === undefined ? null : hint}
        <div className="fields">
          {renewal === undefined ? (
            <>
              <div>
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
              </div>
              {text(
                'code',
                'Credential code',
                'code',
                { autoComplete: 'off', maxLength: 64 },
                hint,
              )}
            </>
          ) : null}
          {license
            ? text('licenseNumber', 'License number', 'licenseNumber', { maxLength: 128, ...first })
            : null}
          {license
            ? text('issuingAuthority', 'Issued by', 'issuingAuthority', { maxLength: 200 })
            : null}
          {license
            ? text(
                'jurisdiction',
                'Country and state, as letters (for example US-TX)',
                'jurisdiction',
                {
                  maxLength: 8,
                },
              )
            : null}
          {text('issuedOn', 'Issued on (optional)', 'issuedOn', {
            type: 'date',
            ...(license ? {} : first),
          })}
          {text('expiresOn', 'Expires on (optional)', 'expiresOn', { type: 'date' })}
        </div>
        {serverProblem === undefined ? null : (
          <p className="problem" role="alert" data-testid="submit-problem">
            {serverProblem}
          </p>
        )}
        <p className="actions">
          <button type="submit" disabled={pending}>
            Submit credential
          </button>
          {onCancel === undefined ? null : (
            <button type="button" className="secondary" disabled={pending} onClick={onCancel}>
              Cancel
            </button>
          )}
        </p>
      </form>
    </Panel>
  );
}

/** One renewal: its own command, so its failure is shown at this form only. */
function RenewCredential({
  credential,
  renewal,
  scope,
  route,
  headingLevel,
  sentBefore,
  onSending,
  onUnclear,
  onRenewed,
  onCancel,
}: {
  readonly credential: SupplyCredentialResponse;
  readonly renewal: Renewal;
  readonly scope: CredentialScope;
  /** What this panel sent before (`unsettledSent`). */
  readonly sentBefore: SentBefore;
  readonly route: string;
  readonly headingLevel: 2 | 3;
  /** True while the answer is awaited: no other row opens then. */
  readonly onSending: (sending: boolean) => void;
  /** The answer leaves open whether it was added: the list is read again. */
  readonly onUnclear: () => void;
  readonly onRenewed: () => void;
  readonly onCancel: () => void;
}) {
  const { api, reporter } = useServices();
  const command = useCommand<SupplyCredentialResponse>(undefined, sentBefore);
  const failed = command.outcome !== undefined && !command.outcome.ok ? command.outcome : undefined;
  return (
    <>
      <CommandFailure failed={failed} adds />
      <AddCredentialForm
        headingLevel={headingLevel}
        renewal={renewal}
        pending={command.pending}
        serverProblem={
          failed?.state === 'validation' ? 'Check what you entered and try again.' : undefined
        }
        onCancel={() => {
          onCancel();
          focusRenewButton(credential.id);
        }}
        onSubmit={(form) => {
          const body = toSubmission(form);
          onSending(true);
          void command
            .submit({ scope, body }, (intent) => submitCredential(api, scope, body, intent))
            .then((outcome) => {
              onSending(false);
              if (mayBeCarriedOut(outcome)) onUnclear();
              if (!outcome.ok) return;
              reporter.report({ kind: 'funnel', name: 'credential_submitted', route });
              onRenewed();
            });
        }}
      />
    </>
  );
}

export type UploadState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'working' }
  | { readonly phase: 'received' }
  | { readonly phase: 'problem'; readonly problem: UploadProblem; readonly attempt?: UploadAttempt }
  | {
      readonly phase: 'state';
      readonly state: ViewState;
      readonly reference?: string;
      readonly attempt?: UploadAttempt;
    }
  | {
      readonly phase: 'unconfirmed';
      readonly reference: string;
      readonly attempt: UploadAttempt;
    };

/** The result line of an upload (pure). "Received" is not approval and says so. */
export function UploadStatus({
  state,
  onRetry,
}: {
  readonly state: UploadState;
  /** Sends the file of an upload without a clear answer again, under the same key. */
  readonly onRetry?: () => void;
}) {
  if (state.phase === 'idle') return null;
  if (state.phase === 'working')
    return (
      <p className="help" role="status">
        Uploading.
      </p>
    );
  if (state.phase === 'received') {
    return (
      <p className="done" role="status" data-testid="upload-received">
        Document received. It has not been reviewed.
      </p>
    );
  }
  if (state.phase === 'problem') {
    return (
      <p className="problem" role="alert" data-testid="upload-problem" data-problem={state.problem}>
        {UPLOAD_PROBLEM_COPY[state.problem]}
      </p>
    );
  }
  if (state.phase === 'unconfirmed') {
    return (
      <div className="problem" role="alert" data-testid="upload-unconfirmed">
        <p>{UPLOAD_UNCONFIRMED}</p>
        {onRetry === undefined ? null : (
          <button type="button" onClick={onRetry}>
            Try again
          </button>
        )}
        <p className="help">
          Support reference: <code data-testid="support-reference">{state.reference}</code>. Quote
          it when you <Link href={ROUTES.support}>contact Fixora support</Link>.
        </p>
      </div>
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
  const run = async (file: Blob): Promise<void> => {
    if (file.type === '' || file.size < 1) {
      setState({ phase: 'problem', problem: 'file_not_accepted' });
      return;
    }
    setState({ phase: 'working' });
    const result = await uploadEvidence(
      { api, session, transport: xhrTransport, now: Date.now },
      credentialId,
      file,
      'attempt' in state ? state.attempt : undefined,
    );
    // another person (or none) now: the screen has started afresh; nothing more to show here
    if (result.kind === 'gone') return;
    const kept = 'attempt' in result ? { attempt: result.attempt } : {};
    if (result.kind === 'refused') {
      setState({ ...failure(result.outcome), ...kept });
      return;
    }
    if (result.kind === 'unconfirmed') {
      const shown = failure(result.outcome);
      setState(
        shown.phase === 'problem'
          ? { ...shown, ...kept }
          : {
              phase: 'unconfirmed',
              reference: result.outcome.failure.correlationId,
              attempt: result.attempt,
            },
      );
      return;
    }
    if (result.kind === 'not_stored') {
      setState({ phase: 'problem', problem: result.expired ? 'try_again' : 'not_stored', ...kept });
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
    <div className="row-more upload" data-testid="upload-control">
      <label htmlFor={`${id}-file`}>Upload a document for {code}</label>
      <input
        id={`${id}-file`}
        type="file"
        disabled={state.phase === 'working'}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file !== undefined) void run(file);
        }}
      />
      <UploadStatus
        state={state}
        {...(state.phase === 'unconfirmed'
          ? {
              onRetry: () => {
                void run(state.attempt.file);
              },
            }
          : {})}
      />
    </div>
  );
}

/** One submission, for the company or for one of its technicians. */
function submitCredential(
  api: ReturnType<typeof useServices>['api'],
  scope: CredentialScope,
  body: SubmitCredentialRequest,
  intent: Intent,
): Promise<ApiResult<SupplyCredentialResponse>> {
  const sent = {
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
    body,
  };
  return scope.kind === 'company'
    ? api.call('submitContractorCredential', {
        params: { contractorId: scope.contractorId },
        ...sent,
      })
    : api.call('submitTechnicianCredential', {
        params: { technicianId: scope.technicianId },
        ...sent,
      });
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
  // kept here, so that a closed renewal is still known when it is opened again
  const [sentBefore] = useState(unsettledSent);
  const command = useCommand<SupplyCredentialResponse>(retry, sentBefore);
  const [formKey, setFormKey] = useState(0);
  const [renewing, setRenewing] = useState<SupplyCredentialResponse | undefined>(undefined);
  const [sending, setSending] = useState(false);
  const [saved, setSaved] = useState<{ readonly name: string; readonly at: number }>();
  const [uploads, setUploads] = useState<Readonly<Record<string, UploadState>>>({});
  const loaded = result.phase === 'success';
  // the forms stay in place while the list is read again, so nothing typed is lost
  const [opened, setOpened] = useState(false);
  if (loaded && !opened) setOpened(true);
  // once per mount: a retry or a reload of the list is not another view
  const viewed = useRef(false);
  useEffect(() => {
    if (loaded && !viewed.current) {
      viewed.current = true;
      reporter.report({ kind: 'funnel', name: 'credentials_viewed', route });
    }
  }, [loaded, reporter, route]);
  const list =
    result.phase === 'loading' ? (
      <StateView state="loading" />
    ) : result.phase === 'error' ? (
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    ) : undefined;
  if (!loaded && !opened) return list;
  const save = (code: string): void => {
    setSaved({ name: codeWords(code), at: Date.now() });
    retry();
  };
  const credentials = loaded ? result.data.credentials : [];
  const uploadOffered = settings.storageOrigin !== undefined;
  const failed = command.outcome !== undefined && !command.outcome.ok ? command.outcome : undefined;
  const renewal = renewing === undefined ? undefined : renewalOf(renewing);
  return (
    <>
      {list ?? (
        <CredentialRows
          credentials={credentials}
          busy={command.pending || sending}
          onRenew={(credential) => {
            setSaved(undefined);
            setRenewing(credential);
          }}
          renderUpload={
            uploadOffered
              ? (credential) => (
                  <UploadControl
                    credentialId={credential.id}
                    code={codeWords(credential.credential_code)}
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
      )}
      <p className="help" data-testid="review-note">
        {REVIEW_NOTE}
      </p>
      {uploadOffered || credentials.length === 0 ? null : (
        <p className="help" data-testid="upload-off">
          {UPLOAD_OFF_NOTE}
        </p>
      )}
      {saved === undefined ? null : <SavedNote key={saved.at} name={saved.name} />}
      {renewing === undefined || renewal === undefined ? null : (
        <RenewCredential
          key={renewing.id}
          credential={renewing}
          renewal={renewal}
          scope={scope}
          route={route}
          headingLevel={headingLevel}
          onCancel={() => {
            setRenewing(undefined);
          }}
          sentBefore={sentBefore}
          onSending={setSending}
          onUnclear={retry}
          onRenewed={() => {
            setRenewing(undefined);
            save(renewing.credential_code);
          }}
        />
      )}
      {/* the add form keeps what was typed while a renewal is open */}
      <div hidden={renewal !== undefined}>
        <CommandFailure failed={failed} adds />
        <AddCredentialForm
          headingLevel={headingLevel}
          key={formKey}
          pending={command.pending}
          serverProblem={
            failed?.state === 'validation' ? 'Check what you entered and try again.' : undefined
          }
          onSubmit={(form) => {
            const body = toSubmission(form);
            setSaved(undefined);
            void command
              .submit({ scope, body }, (intent) => submitCredential(api, scope, body, intent))
              .then((outcome) => {
                if (mayBeCarriedOut(outcome)) retry();
                if (!outcome.ok) return;
                reporter.report({
                  kind: 'funnel',
                  name: 'credential_submitted',
                  route,
                });
                setFormKey((value) => value + 1);
                save(form.code.trim());
              });
          }}
        />
      </div>
    </>
  );
}

export function CredentialsScreen() {
  const { view, retry } = useOrganization();
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!offersSection(view.role, ROUTES.credentials)) return <RefusedPage />;
  return (
    <>
      <PageHead
        title="Credentials"
        lead="Your company's licenses and certificates, and where each one stands."
      />
      <CredentialsPanel
        key={view.organizationId}
        scope={{ kind: 'company', contractorId: view.organizationId }}
        route={ROUTES.credentials}
      />
    </>
  );
}

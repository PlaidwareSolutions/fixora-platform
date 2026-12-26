'use client';

import type {
  ApiResult,
  Intent,
  ContractorCredentialsResponse,
  SupplyCredentialResponse,
} from '@fixora/api-client';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { CODE_HINT, UPLOAD_OFF_NOTE, rejectionCodeOf } from '../lib/credentials';
import {
  EMPTY_INSURANCE_FORM,
  INSURANCE_NOTE,
  type InsuranceField,
  type InsuranceForm,
  NO_EXPIRY,
  NO_INSURANCE,
  insuranceOf,
  insuranceProblems,
  toInsuranceRecord,
} from '../lib/insurance';
import { offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import { CREDENTIAL_STATUS_LABEL, dateOf, labelOf, toneOf } from '../lib/technician-status';
import { useCommand, useLoad } from '../lib/use-server';
import { codeWords } from '../lib/words';
import { CommandFailure, UPLOADABLE, type UploadState, UploadControl } from './credentials';
import { OrganizationView } from './organization-view';
import {
  AddPanel,
  PageHead,
  RefusedPage,
  RenewButton,
  RenewPanel,
  focusOnMount,
  focusRenewButton,
} from './page';
import { StateView } from './state-view';

/**
 * The company's insurance records (FIX-CON-006). Everything shown is what the server answered: the
 * status and the expiry date are the server's words, and the screen never advances, predicts or
 * improves them. Nothing here compares a policy with a requirement (no minimum exists: OD-W3-03),
 * and there is no control to verify, reject or override a record. Finishing an upload says
 * "received", never "approved". The views are pure; the containers use the generated client.
 */

export function InsuranceRows({
  records,
  onRenew,
  renderUpload,
}: {
  readonly records: readonly SupplyCredentialResponse[];
  readonly onRenew?: ((record: SupplyCredentialResponse) => void) | undefined;
  readonly renderUpload?: ((record: SupplyCredentialResponse) => ReactNode) | undefined;
}) {
  if (records.length === 0) {
    return (
      <div className="empty">
        <span className="icon-chip" data-icon="shield" aria-hidden="true" />
        <p data-testid="no-insurance">{NO_INSURANCE}</p>
      </div>
    );
  }
  return (
    <ul className="rows" aria-label="Insurance">
      {records.map((record) => {
        const reason = rejectionCodeOf(record);
        return (
          <li key={record.id} data-testid="insurance-row">
            <span className="icon-chip" data-icon="shield" aria-hidden="true" />
            <div className="row-text">
              <span className="row-title" data-code={record.credential_code}>
                {codeWords(record.credential_code)}
              </span>
              <span className="row-note" data-testid="insurance-expiry">
                {record.expires_at === null ? NO_EXPIRY : `expires ${dateOf(record.expires_at)}`}
              </span>
              {reason === undefined ? null : (
                <span className="row-note" data-testid="rejection-code" data-code={reason}>
                  Reason: {codeWords(reason)}
                </span>
              )}
            </div>
            <strong
              className="chip"
              data-tone={toneOf(record.status)}
              data-testid="insurance-status"
              data-status={record.status}
            >
              {labelOf(CREDENTIAL_STATUS_LABEL, record.status)}
            </strong>
            {onRenew === undefined ? null : (
              <RenewButton
                recordId={record.id}
                name={codeWords(record.credential_code)}
                onRenew={() => {
                  onRenew(record);
                }}
              />
            )}
            {UPLOADABLE.has(record.status) ? renderUpload?.(record) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function RecordInsuranceForm({
  pending,
  serverProblem,
  onSubmit,
  renewalCode,
  onCancel,
}: {
  readonly pending: boolean;
  readonly serverProblem?: string | undefined;
  readonly onSubmit: (form: InsuranceForm) => void;
  /** The code of the record being renewed: shown as words and sent unchanged. */
  readonly renewalCode?: string | undefined;
  readonly onCancel?: (() => void) | undefined;
}) {
  const id = useId();
  const [form, setForm] = useState<InsuranceForm>({
    ...EMPTY_INSURANCE_FORM,
    code: renewalCode ?? '',
  });
  const [touched, setTouched] = useState(false);
  const problems = touched ? insuranceProblems(form) : {};
  const text = (field: InsuranceField, label: string, extra = {}, hint?: ReactNode) => (
    <div key={field}>
      <label htmlFor={`${id}-${field}`}>{label}</label>
      <input
        id={`${id}-${field}`}
        name={field}
        value={form[field]}
        aria-invalid={problems[field] === undefined ? undefined : true}
        aria-describedby={problems[field] === undefined ? undefined : `${id}-${field}-problem`}
        onChange={(event) => {
          setForm({ ...form, [field]: event.target.value });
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
  const title = renewalCode === undefined ? 'Record insurance' : `Renew ${codeWords(renewalCode)}`;
  const Panel = renewalCode === undefined ? AddPanel : RenewPanel;
  // a renewal starts at its first empty field
  const first = renewalCode === undefined ? {} : { ref: focusOnMount };
  const hint = (
    <p className="help" data-testid="code-hint">
      {CODE_HINT}
    </p>
  );
  return (
    <Panel title={title}>
      <form
        aria-label={title}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          setTouched(true);
          if (Object.keys(insuranceProblems(form)).length === 0) onSubmit(form);
        }}
      >
        <p className="help">
          {renewalCode === undefined
            ? 'A renewal is a new record: add it here and the earlier one stays on file.'
            : 'A renewal is a new record; the earlier one stays on file.'}
        </p>
        {renewalCode === undefined ? null : hint}
        <div className="fields">
          {renewalCode === undefined
            ? text('code', 'Insurance code', { autoComplete: 'off', maxLength: 64 }, hint)
            : null}
          {text('carrier', 'Insurance company', { maxLength: 200, ...first })}
          {text('policyNumber', 'Policy number', { maxLength: 128, autoComplete: 'off' })}
          {text('effectiveOn', 'Policy starts on', { type: 'date' })}
          {text('issuedOn', 'Issued on (optional)', { type: 'date' })}
          {text('expiresOn', 'Expires on (optional)', { type: 'date' })}
        </div>
        {serverProblem === undefined ? null : (
          <p className="problem" role="alert" data-testid="submit-problem">
            {serverProblem}
          </p>
        )}
        <p className="actions">
          <button type="submit" disabled={pending}>
            Record insurance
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

/** One recording, new or a renewal: the same request either way. */
function sendInsurance(
  api: ReturnType<typeof useServices>['api'],
  contractorId: string,
  form: InsuranceForm,
  intent: Intent,
): Promise<ApiResult<SupplyCredentialResponse>> {
  return api.call('recordInsurance', {
    params: { contractorId },
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
    body: toInsuranceRecord(form),
  });
}

/** One renewal: its own command, so a failed one never lends its key to another submission. */
function RenewInsurance({
  record,
  contractorId,
  onRenewed,
  onCancel,
}: {
  readonly record: SupplyCredentialResponse;
  readonly contractorId: string;
  readonly onRenewed: () => void;
  readonly onCancel: () => void;
}) {
  const { api, reporter } = useServices();
  const command = useCommand<SupplyCredentialResponse>();
  const failed = command.outcome !== undefined && !command.outcome.ok ? command.outcome : undefined;
  return (
    <>
      <CommandFailure failed={failed} />
      <RecordInsuranceForm
        renewalCode={record.credential_code}
        pending={command.pending}
        serverProblem={
          failed?.state === 'validation' ? 'Check what you entered and try again.' : undefined
        }
        onCancel={() => {
          onCancel();
          focusRenewButton(record.id);
        }}
        onSubmit={(form) => {
          void command
            .submit((intent) => sendInsurance(api, contractorId, form, intent))
            .then((outcome) => {
              if (!outcome.ok) return;
              reporter.report({
                kind: 'funnel',
                name: 'insurance_recorded',
                route: ROUTES.insurance,
              });
              onRenewed();
            });
        }}
      />
    </>
  );
}

/** The panel: the list, the record form and, per row, the document upload. */
export function InsurancePanel({ contractorId }: { readonly contractorId: string }) {
  const { api, reporter, settings } = useServices();
  const { result, retry } = useLoad<ContractorCredentialsResponse>(
    (correlationId) =>
      api.call('listContractorCredentials', { params: { contractorId }, correlationId }),
    `insurance-panel:${contractorId}`,
  );
  const command = useCommand<SupplyCredentialResponse>(retry);
  const [formKey, setFormKey] = useState(0);
  const [renewing, setRenewing] = useState<SupplyCredentialResponse | undefined>(undefined);
  const [uploads, setUploads] = useState<Readonly<Record<string, UploadState>>>({});
  const loaded = result.phase === 'success';
  const viewed = useRef(false);
  useEffect(() => {
    if (loaded && !viewed.current) {
      viewed.current = true;
      reporter.report({ kind: 'funnel', name: 'insurance_viewed', route: ROUTES.insurance });
    }
  }, [loaded, reporter]);
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    );
  }
  const records = insuranceOf(result.data.credentials);
  const uploadOffered = settings.storageOrigin !== undefined;
  const failed = command.outcome !== undefined && !command.outcome.ok ? command.outcome : undefined;
  return (
    <>
      <InsuranceRows
        records={records}
        onRenew={setRenewing}
        renderUpload={
          uploadOffered
            ? (record) => (
                <UploadControl
                  credentialId={record.id}
                  code={codeWords(record.credential_code)}
                  uploadedEvent="insurance_document_uploaded"
                  route={ROUTES.insurance}
                  state={uploads[record.id] ?? { phase: 'idle' }}
                  setState={(next) => {
                    setUploads((held) => ({ ...held, [record.id]: next }));
                  }}
                  onReceived={retry}
                />
              )
            : undefined
        }
      />
      <p className="notice" data-testid="insurance-note">
        {INSURANCE_NOTE}
      </p>
      {uploadOffered || records.length === 0 ? null : (
        <p className="help" data-testid="upload-off">
          {UPLOAD_OFF_NOTE}
        </p>
      )}
      {renewing === undefined ? null : (
        <RenewInsurance
          key={renewing.id}
          record={renewing}
          contractorId={contractorId}
          onCancel={() => {
            setRenewing(undefined);
          }}
          onRenewed={() => {
            setRenewing((open) => (open === renewing ? undefined : open));
            retry();
          }}
        />
      )}
      {/* the record form keeps what was typed while a renewal is open */}
      <div hidden={renewing !== undefined}>
        <CommandFailure failed={failed} />
        <RecordInsuranceForm
          key={formKey}
          pending={command.pending}
          serverProblem={
            failed?.state === 'validation' ? 'Check what you entered and try again.' : undefined
          }
          onSubmit={(form) => {
            void command
              .submit((intent) => sendInsurance(api, contractorId, form, intent))
              .then((outcome) => {
                if (!outcome.ok) return;
                reporter.report({
                  kind: 'funnel',
                  name: 'insurance_recorded',
                  route: ROUTES.insurance,
                });
                setFormKey((value) => value + 1);
                retry();
              });
          }}
        />
      </div>
    </>
  );
}

export function InsuranceScreen() {
  const { view, retry } = useOrganization();
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!offersSection(view.role, ROUTES.insurance)) return <RefusedPage />;
  return (
    <>
      <PageHead
        title="Insurance"
        lead="Your company's insurance policies and when each one expires."
      />
      <InsurancePanel contractorId={view.organizationId} />
    </>
  );
}

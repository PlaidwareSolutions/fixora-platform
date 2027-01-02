'use client';

import type {
  ApiResult,
  Intent,
  ContractorCredentialsResponse,
  SupplyCredentialResponse,
} from '@fixora/api-client';
import { mayBeCarriedOut } from '@fixora/api-client';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { type SentBefore, unsettledSent } from '../lib/commands';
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
import { CommandFailure } from './command-failure';
import { UPLOADABLE, type UploadState, UploadControl } from './credentials';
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
  busy = false,
  renderUpload,
}: {
  readonly records: readonly SupplyCredentialResponse[];
  readonly onRenew?: ((record: SupplyCredentialResponse) => void) | undefined;
  readonly busy?: boolean;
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
                {record.expires_at === null ? NO_EXPIRY : `Expires ${dateOf(record.expires_at)}`}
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
                busy={busy}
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
  body: ReturnType<typeof toInsuranceRecord>,
  intent: Intent,
): Promise<ApiResult<SupplyCredentialResponse>> {
  return api.call('recordInsurance', {
    params: { contractorId },
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
    body,
  });
}

/** One renewal: its own command, so its failure is shown at this form only. */
function RenewInsurance({
  record,
  contractorId,
  sentBefore,
  onSending,
  onUnclear,
  onRenewed,
  onCancel,
}: {
  readonly record: SupplyCredentialResponse;
  readonly contractorId: string;
  /** What this panel sent before (`unsettledSent`). */
  readonly sentBefore: SentBefore;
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
          const body = toInsuranceRecord(form);
          onSending(true);
          void command
            .submit({ contractorId, body }, (intent) =>
              sendInsurance(api, contractorId, body, intent),
            )
            .then((outcome) => {
              onSending(false);
              if (mayBeCarriedOut(outcome)) onUnclear();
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
  const viewed = useRef(false);
  useEffect(() => {
    if (loaded && !viewed.current) {
      viewed.current = true;
      reporter.report({ kind: 'funnel', name: 'insurance_viewed', route: ROUTES.insurance });
    }
  }, [loaded, reporter]);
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
  const records = loaded ? insuranceOf(result.data.credentials) : [];
  const uploadOffered = settings.storageOrigin !== undefined;
  const failed = command.outcome !== undefined && !command.outcome.ok ? command.outcome : undefined;
  return (
    <>
      {list ?? (
        <InsuranceRows
          records={records}
          busy={command.pending || sending}
          onRenew={(record) => {
            setSaved(undefined);
            setRenewing(record);
          }}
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
      )}
      <p className="notice" data-testid="insurance-note">
        {INSURANCE_NOTE}
      </p>
      {uploadOffered || records.length === 0 ? null : (
        <p className="help" data-testid="upload-off">
          {UPLOAD_OFF_NOTE}
        </p>
      )}
      {saved === undefined ? null : <SavedNote key={saved.at} name={saved.name} />}
      {renewing === undefined ? null : (
        <RenewInsurance
          key={renewing.id}
          record={renewing}
          contractorId={contractorId}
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
      {/* the record form keeps what was typed while a renewal is open */}
      <div hidden={renewing !== undefined}>
        <CommandFailure failed={failed} adds />
        <RecordInsuranceForm
          key={formKey}
          pending={command.pending}
          serverProblem={
            failed?.state === 'validation' ? 'Check what you entered and try again.' : undefined
          }
          onSubmit={(form) => {
            const body = toInsuranceRecord(form);
            setSaved(undefined);
            void command
              .submit({ contractorId, body }, (intent) =>
                sendInsurance(api, contractorId, body, intent),
              )
              .then((outcome) => {
                if (mayBeCarriedOut(outcome)) retry();
                if (!outcome.ok) return;
                reporter.report({
                  kind: 'funnel',
                  name: 'insurance_recorded',
                  route: ROUTES.insurance,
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
      <InsurancePanel key={view.organizationId} contractorId={view.organizationId} />
    </>
  );
}

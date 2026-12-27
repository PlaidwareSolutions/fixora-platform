'use client';

import type { EntitlementV2Response, IntegrationStatusResponse } from '@fixora/api-client';

import {
  Command as CommonCommand,
  type FormContext as CommonFormContext,
  type Outcome as CommonOutcome,
  applied,
} from '../common/command';
import { plainName } from '../../lib/plain';
import { useDraft } from '../../lib/commands/use-draft';
import type { ActionReportNames } from '../../lib/commands/use-action';
import type { ManagementOperation } from '../../lib/commands/power-actions';
import {
  addressProblem,
  endpointName,
  isDisplayName,
  isEndpointAddress,
  isLabel,
  isReason,
  isVariableName,
  labelProblem,
  reasonProblem,
  referenceName,
  variableProblem,
} from '../../lib/ecosystem/codes';
import {
  type CredentialPurpose,
  type EntitlementKey,
  PARTNERS_SCOPE,
  type ReasonedMove,
  activateIntegration,
  configureIntegration,
  createIntegration,
  createPartner,
  grantEntitlement,
  reasonedMove,
  registerEndpoint,
  resolveAttentionItem,
  retireEndpoint,
  revokeEntitlement,
  rotateCredential,
  sendTestDelivery,
  testIntegration,
} from '../../lib/ecosystem/ecosystem-api';
import { ENTITLEMENT_KEYS, ENTITLEMENT_TEXT } from '../../lib/ecosystem/entitlements';
import type { EcosystemRefusal } from '../../lib/ecosystem/refusals';

/**
 * The partner and integration commands as confirmed forms (FIX-MGMT-009 D-4, D-5). Each states what
 * it will change before anything is sent; each is a staff power action, so the shared confirmation
 * (FIX-MGMT-014 D-1) states the reason recorded and the sign-in rule, and a refusal for a fresh
 * sign-in opens the sign-in in place, keeping what was typed. No form has a secret field (D-6): a credential is named by its Railway
 * variable, never typed.
 */

/** OD-W8-26 A: `partner_integration_changed` is the specification's section 15 name. */
export const PARTNER_REPORTS: ActionReportNames = Object.freeze({
  ok: 'partner_integration_changed',
  failed: 'partner_action',
  route: '/manage/partners',
});

export type Outcome = CommonOutcome<EcosystemRefusal>;
export type FormContext = CommonFormContext<EcosystemRefusal>;

function Command<T>(
  props: Omit<Parameters<typeof CommonCommand<T, EcosystemRefusal>>[0], 'reports'>,
) {
  return <CommonCommand<T, EcosystemRefusal> {...props} reports={PARTNER_REPORTS} />;
}

const after = (status: Pick<IntegrationStatusResponse, 'state' | 'version'>): string =>
  `It is now ${plainName(status.state).toLowerCase()} (version ${String(status.version)}).`;

function Field({
  id,
  label,
  hint,
  value,
  problem,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly value: string;
  readonly problem: string | undefined;
  readonly onChange: (value: string) => void;
}) {
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={value}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={problem !== undefined}
        aria-describedby={problem === undefined ? `${id}-hint` : `${id}-error ${id}-hint`}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      <p className="help" id={`${id}-hint`}>
        {hint}
      </p>
      {problem === undefined ? null : (
        <p className="field-error" id={`${id}-error`}>
          {problem}
        </p>
      )}
    </>
  );
}

const REASON_HINT =
  'Capital letters, digits and underscores, starting with a letter; at most 64 characters.';

function ReasonField({
  id,
  label,
  value,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Field
      id={id}
      label={label}
      hint={REASON_HINT}
      value={value}
      problem={reasonProblem(value)}
      onChange={onChange}
    />
  );
}

// Partners -----------------------------------------------------------------------------------------

/** `createPartner` (OD-W10-03 A: the scripted partner only). */
export function CreatePartnerForm({ context }: { readonly context: FormContext }) {
  const [key, setKey, resetKey] = useDraft(`${PARTNERS_SCOPE}:new-partner-key`);
  const [name, setName, resetName] = useDraft(`${PARTNERS_SCOPE}:new-partner-name`);
  return (
    <Command
      context={context}
      id="create-partner"
      reportAs="create_partner"
      operation={'createPartner'}
      reason={null}
      title="Create a partner"
      level={2}
      statement={
        <>
          <p>
            This creates the partner <code data-testid="create-partner-key">{key}</code> named{' '}
            <q data-testid="create-partner-name">{name}</q>. Its label is the name its webhooks
            carry and cannot be changed afterwards. Only the scripted test partner exists in this
            wave: create no real partner here.
          </p>
        </>
      }
      valid={isLabel(key) && isDisplayName(name)}
      send={() => createPartner(context.deps, key, name)}
      done={(data, replayed) => {
        resetKey();
        resetName();
        return {
          title: 'The partner was created',
          detail: `${data.display_name} (${data.partner_key}).${applied(replayed)}`,
        };
      }}
    >
      <Field
        id="create-partner-key"
        label="Partner label"
        hint="Lower-case letters, digits and hyphens; at most 64 characters."
        value={key}
        problem={labelProblem(key)}
        onChange={setKey}
      />
      <Field
        id="create-partner-name"
        label="Partner display name"
        hint="At most 200 characters."
        value={name}
        problem={name.length > 200 ? 'At most 200 characters.' : undefined}
        onChange={setName}
      />
    </Command>
  );
}

/** `grantPartnerEntitlement`: only the keys of the closed list the partner does not hold now. */
export function GrantEntitlementForm({
  context,
  partnerId,
  partnerName,
  held,
}: {
  readonly context: FormContext;
  readonly partnerId: string;
  readonly partnerName: string;
  readonly held: readonly EntitlementKey[];
}) {
  const id = `grant-${partnerId}`;
  const open = ENTITLEMENT_KEYS.filter((key) => !held.includes(key));
  const [key, setKey, resetKey] = useDraft(`${PARTNERS_SCOPE}:grant-key:${partnerId}`);
  const [reason, setReason, resetReason] = useDraft(`${PARTNERS_SCOPE}:grant-reason:${partnerId}`);
  const chosen = open.find((k) => k === key);
  if (open.length === 0) return <p className="help">Every entitlement on the list is held.</p>;
  return (
    <Command
      context={context}
      id={id}
      reportAs="grant_entitlement"
      operation={'grantPartnerEntitlementV2'}
      reason={reason}
      title={`Grant an entitlement to ${partnerName}`}
      level={3}
      statement={
        <>
          <p>
            This grants <code data-testid={`${id}-key`}>{key}</code> to {partnerName} with the
            reason <code data-testid={`${id}-reason`}>{reason}</code>.{' '}
            {chosen === undefined ? null : ENTITLEMENT_TEXT[chosen]} Deliveries of it may start to
            go to the partner&apos;s endpoints. Nothing about customers, their homes or their jobs
            is on the list.
          </p>
        </>
      }
      valid={chosen !== undefined && isReason(reason)}
      send={() =>
        chosen === undefined
          ? Promise.reject(new Error('no key chosen'))
          : grantEntitlement(context.deps, partnerId, chosen, reason)
      }
      done={(data, replayed) => {
        resetKey();
        resetReason();
        return {
          title: 'The entitlement was granted',
          detail: `${data.entitlement_key}.${applied(replayed)}`,
        };
      }}
    >
      <label htmlFor={`${id}-select`}>Entitlement to grant to {partnerName}</label>
      <select
        id={`${id}-select`}
        value={chosen ?? ''}
        onChange={(event) => {
          setKey(event.target.value);
        }}
      >
        <option value="">Choose one</option>
        {open.map((k) => (
          <option key={k} value={k}>
            {plainName(k)}
          </option>
        ))}
      </select>
      <ReasonField
        id={`${id}-reason-input`}
        label={`Reason code for the grant to ${partnerName}`}
        value={reason}
        onChange={setReason}
      />
    </Command>
  );
}

/** `revokePartnerEntitlement`, on one current entitlement. */
export function RevokeEntitlementForm({
  context,
  entitlement,
  partnerName,
}: {
  readonly context: FormContext;
  readonly entitlement: EntitlementV2Response;
  readonly partnerName: string;
}) {
  const id = `revoke-${entitlement.id}`;
  const [reason, setReason, resetReason] = useDraft(`${PARTNERS_SCOPE}:revoke:${entitlement.id}`);
  return (
    <Command
      context={context}
      id={id}
      reportAs="revoke_entitlement"
      operation={'revokePartnerEntitlementV2'}
      reason={reason}
      title={`Revoke ${plainName(entitlement.entitlement_key)} from ${partnerName}`}
      level={4}
      statement={
        <>
          <p>
            This revokes <code>{entitlement.entitlement_key}</code> from {partnerName} with the
            reason <code data-testid={`${id}-reason`}>{reason}</code>. Deliveries of it to the
            partner stop.
          </p>
        </>
      }
      valid={isReason(reason)}
      send={() => revokeEntitlement(context.deps, entitlement, reason)}
      done={(data, replayed) => {
        resetReason();
        return {
          title: 'The entitlement was revoked',
          detail: `${data.entitlement_key}.${applied(replayed)}`,
        };
      }}
    >
      <ReasonField
        id={`${id}-input`}
        label={`Reason code for revoking ${plainName(entitlement.entitlement_key)}`}
        value={reason}
        onChange={setReason}
      />
    </Command>
  );
}

// Integrations -------------------------------------------------------------------------------------

/** `createIntegration`: a new DRAFT integration of one partner. */
export function CreateIntegrationForm({
  context,
  partnerId,
  partnerName,
}: {
  readonly context: FormContext;
  readonly partnerId: string;
  readonly partnerName: string;
}) {
  const id = `create-integration-${partnerId}`;
  const [key, setKey, resetKey] = useDraft(`${PARTNERS_SCOPE}:new-integration:${partnerId}`);
  return (
    <Command
      context={context}
      id={id}
      reportAs="create_integration"
      operation={'createIntegration'}
      reason={null}
      title={`Add an integration to ${partnerName}`}
      level={3}
      statement={
        <>
          <p>
            This creates a draft integration of {partnerName} with the label{' '}
            <code data-testid={`${id}-key`}>{key}</code>. Nothing is sent to the partner until it is
            configured, tested and activated.
          </p>
        </>
      }
      valid={isLabel(key)}
      send={() => createIntegration(context.deps, partnerId, key)}
      done={(data, replayed) => {
        resetKey();
        return {
          title: 'The integration was created',
          detail: `${data.adapter_key}. ${after(data)}${applied(replayed)}`,
        };
      }}
    >
      <Field
        id={`${id}-input`}
        label={`Integration label for ${partnerName}`}
        hint="Lower-case letters, digits and hyphens; at most 64 characters."
        value={key}
        problem={labelProblem(key)}
        onChange={setKey}
      />
    </Command>
  );
}

type Status = IntegrationStatusResponse;

/** An integration in a statement: its plain name and its key, because two keys may read alike. */
function Named({ integration }: { readonly integration: Status }) {
  return (
    <>
      {plainName(integration.adapter_key)} (<code>{integration.adapter_key}</code>)
    </>
  );
}

/** `configureIntegration`: DRAFT, FAILED or DISABLED to CONFIGURED. */
export function ConfigureForm({
  context,
  integration,
}: {
  readonly context: FormContext;
  readonly integration: Status;
}) {
  const id = `configure-${integration.id}`;
  return (
    <Command
      context={context}
      id={id}
      reportAs="configure_integration"
      operation={'configureIntegration'}
      reason={null}
      title={`Configure ${plainName(integration.adapter_key)}`}
      level={4}
      statement={
        <>
          <p>
            This moves <Named integration={integration} /> from {plainName(integration.state)} to
            Configured. It needs at least one credential reference; it sends nothing to the partner.
            A test comes next.
          </p>
        </>
      }
      valid
      send={() => configureIntegration(context.deps, integration)}
      done={(data, replayed) => ({
        title: 'The integration was configured',
        detail: `${after(data)}${applied(replayed)}`,
      })}
    />
  );
}

/** `testIntegration`: CONFIGURED or FAILED to TESTING; any answer but a pass goes on to FAILED. */
export function TestForm({
  context,
  integration,
}: {
  readonly context: FormContext;
  readonly integration: Status;
}) {
  const id = `test-${integration.id}`;
  return (
    <Command
      context={context}
      id={id}
      reportAs="test_integration"
      operation={'testIntegration'}
      reason={null}
      title={`Test the connection of ${plainName(integration.adapter_key)}`}
      level={4}
      statement={
        <>
          <p>
            This asks the partner for a connection test. A pass leaves{' '}
            <Named integration={integration} /> in Testing, ready to activate; a refusal or an
            unclear answer moves it to Failed. An unclear answer is never a pass.
          </p>
        </>
      }
      valid
      send={() => testIntegration(context.deps, integration)}
      done={(data, replayed) => ({
        title: `The test answered: ${plainName(data.outcome).toLowerCase()}`,
        detail: `${after(data.integration)}${applied(replayed)}`,
      })}
    />
  );
}

/** `activateIntegration`: TESTING to ACTIVE, on the stored pass of the last test. */
export function ActivateForm({
  context,
  integration,
}: {
  readonly context: FormContext;
  readonly integration: Status;
}) {
  const id = `activate-${integration.id}`;
  return (
    <Command
      context={context}
      id={id}
      reportAs="activate_integration"
      operation={'activateIntegration'}
      reason={null}
      title={`Activate ${plainName(integration.adapter_key)}`}
      level={4}
      statement={
        <>
          <p>
            This moves <Named integration={integration} /> from Testing to Active. Deliveries the
            partner is entitled to start going to its endpoints. The server allows it only on the
            pass of the last test.
          </p>
        </>
      }
      valid
      send={() => activateIntegration(context.deps, integration)}
      done={(data, replayed) => ({
        title: 'The integration was activated',
        detail: `${after(data)}${applied(replayed)}`,
      })}
    />
  );
}

const MOVE_TEXT: Readonly<
  Record<ReasonedMove, { readonly verb: string; readonly to: string; readonly effect: string }>
> = Object.freeze({
  degrade: {
    verb: 'Degrade',
    to: 'DEGRADED',
    effect:
      'Deliveries to the partner stop until it is recovered. The core journeys of customers, technicians and jobs are not affected.',
  },
  recover: {
    verb: 'Recover',
    to: 'ACTIVE',
    effect: 'Deliveries the partner is entitled to go to its endpoints again.',
  },
  disable: {
    verb: 'Disable',
    to: 'DISABLED',
    effect:
      'Deliveries to the partner stop. It comes back only by being configured and tested again. The core journeys of customers, technicians and jobs are not affected.',
  },
});

const MOVE_OPERATION: Readonly<Record<ReasonedMove, ManagementOperation>> = Object.freeze({
  degrade: 'degradeIntegration',
  recover: 'recoverIntegration',
  disable: 'disableIntegration',
});

/** `degradeIntegration`, `recoverIntegration`, `disableIntegration`: staff moves with a reason. */
export function ReasonedMoveForm({
  context,
  integration,
  move,
}: {
  readonly context: FormContext;
  readonly integration: Status;
  readonly move: ReasonedMove;
}) {
  const id = `${move}-${integration.id}`;
  const text = MOVE_TEXT[move];
  const [reason, setReason, resetReason] = useDraft(`${PARTNERS_SCOPE}:${move}:${integration.id}`);
  return (
    <Command
      context={context}
      id={id}
      reportAs={`${move}_integration`}
      operation={MOVE_OPERATION[move]}
      reason={reason}
      title={`${text.verb} ${plainName(integration.adapter_key)}`}
      level={4}
      statement={
        <>
          <p>
            This moves <Named integration={integration} /> from {plainName(integration.state)} to{' '}
            {plainName(text.to)} with the reason <code data-testid={`${id}-reason`}>{reason}</code>.{' '}
            {text.effect}
          </p>
        </>
      }
      valid={isReason(reason)}
      send={() => reasonedMove(context.deps, move, integration, reason)}
      done={(data, replayed) => {
        resetReason();
        return {
          title: `${text.verb}: done`,
          detail: `${after(data)}${applied(replayed)}`,
        };
      }}
    >
      <ReasonField
        id={`${id}-input`}
        label={`Reason code to ${move} ${plainName(integration.adapter_key)}`}
        value={reason}
        onChange={setReason}
      />
    </Command>
  );
}

/** `registerWebhookEndpoint`: the destination guard on the server decides (D-8). */
export function RegisterEndpointForm({
  context,
  integration,
}: {
  readonly context: FormContext;
  readonly integration: Status;
}) {
  const id = `register-endpoint-${integration.id}`;
  const [url, setUrl, resetUrl] = useDraft(`${PARTNERS_SCOPE}:endpoint:${integration.id}`);
  return (
    <Command
      context={context}
      id={id}
      reportAs="register_endpoint"
      operation={'registerWebhookEndpoint'}
      reason={null}
      title={`Register a webhook endpoint for ${plainName(integration.adapter_key)}`}
      level={4}
      statement={
        <>
          <p>
            This registers <code data-testid={`${id}-url`}>{url}</code> as a webhook endpoint of{' '}
            <Named integration={integration} />. The server checks the destination first and refuses
            an address it does not allow. Afterwards only the scheme and host are shown.
          </p>
        </>
      }
      valid={isEndpointAddress(url)}
      send={() => registerEndpoint(context.deps, integration, url)}
      done={(data, replayed) => {
        resetUrl();
        return {
          title: 'The endpoint was registered',
          detail: `${after(data)}${applied(replayed)}`,
        };
      }}
    >
      <Field
        id={`${id}-input`}
        label={`Endpoint address for ${plainName(integration.adapter_key)}`}
        hint="An https address with no user name, password, query or fragment."
        value={url}
        problem={addressProblem(url)}
        onChange={setUrl}
      />
    </Command>
  );
}

/** `retireWebhookEndpoint`, on one unretired endpoint. */
export function RetireEndpointForm({
  context,
  integration,
  endpoint,
}: {
  readonly context: FormContext;
  readonly integration: Status;
  readonly endpoint: Status['endpoints'][number];
}) {
  const id = `retire-endpoint-${endpoint.id}`;
  return (
    <Command
      context={context}
      id={id}
      reportAs="retire_endpoint"
      operation={'retireWebhookEndpoint'}
      reason={null}
      title={`Retire the endpoint ${endpointName(endpoint)}`}
      level={4}
      statement={
        <>
          <p>
            This retires the endpoint {endpointName(endpoint)} of{' '}
            <Named integration={integration} />: nothing more is delivered to it. The server refuses
            while a signing reference still names it.
          </p>
        </>
      }
      valid
      send={() => retireEndpoint(context.deps, integration, endpoint.id)}
      done={(data, replayed) => ({
        title: 'The endpoint was retired',
        detail: `${after(data)}${applied(replayed)}`,
      })}
    />
  );
}

/**
 * `sendTestDelivery` (FIX-MGMT-009 Part 2): one signed `WEBHOOK_TEST` delivery to one endpoint,
 * queued for the integration lane. Offered only while the integration operates and the partner holds
 * a current `WEBHOOK_TEST` entitlement; the server checks both again and decides.
 */
export function SendTestDeliveryForm({
  context,
  integration,
  endpoint,
}: {
  readonly context: FormContext;
  readonly integration: Status;
  readonly endpoint: Status['endpoints'][number];
}) {
  const id = `test-delivery-${endpoint.id}`;
  return (
    <Command
      context={context}
      id={id}
      reportAs="send_test_delivery"
      operation={'sendTestDelivery'}
      reason={null}
      title={`Send a test delivery to ${endpointName(endpoint)}`}
      level={4}
      statement={
        <>
          <p>
            This queues one signed test delivery of <Named integration={integration} /> to the
            endpoint {endpointName(endpoint)}. It is sent like any other delivery, so it may take a
            moment, and it is retried if the partner does not answer. Nothing else changes.
          </p>
        </>
      }
      valid
      send={() => sendTestDelivery(context.deps, integration.id, endpoint.id)}
      done={(data, replayed) => ({
        title: 'The test delivery was queued',
        detail: `It is now ${plainName(data.state).toLowerCase()}.${applied(replayed)}`,
      })}
    />
  );
}

const PURPOSES: readonly CredentialPurpose[] = ['OUTBOUND_SIGNING', 'INBOUND_VERIFICATION'];

/**
 * `rotateIntegrationCredential`: add a reference (the Railway variable's name, OD-W10-06 A), retire
 * one, or both. The secret itself is set by an engineer in Railway; this form never has a field for
 * it and the server never returns one.
 */
export function RotateCredentialForm({
  context,
  integration,
}: {
  readonly context: FormContext;
  readonly integration: Status;
}) {
  const id = `rotate-${integration.id}`;
  const scope = `${PARTNERS_SCOPE}:rotate:${integration.id}`;
  const [purpose, setPurpose, resetPurpose] = useDraft(`${scope}:purpose`);
  const [endpointId, setEndpointId, resetEndpoint] = useDraft(`${scope}:endpoint`);
  const [variable, setVariable, resetVariable] = useDraft(`${scope}:variable`);
  const [retire, setRetire, resetRetire] = useDraft(`${scope}:retire`);
  const endpoints = integration.endpoints.filter((e) => e.retired_at === null);
  const references = integration.references.filter((r) => r.retired_at === null);
  const chosenPurpose = PURPOSES.find((p) => p === purpose);
  const endpoint = endpoints.find((e) => e.id === endpointId);
  const retiring = references.find((r) => r.id === retire);
  const adding = chosenPurpose !== undefined || variable !== '';
  const addValid =
    chosenPurpose !== undefined &&
    isVariableName(variable) &&
    (chosenPurpose === 'OUTBOUND_SIGNING' ? endpoint !== undefined : true);
  const valid = adding ? addValid : retiring !== undefined;
  return (
    <Command
      context={context}
      id={id}
      reportAs="rotate_credential"
      operation={'rotateIntegrationCredential'}
      reason={null}
      title={`Add or retire a credential reference of ${plainName(integration.adapter_key)}`}
      level={4}
      statement={
        <>
          {adding ? (
            <p>
              This adds a reference for{' '}
              {chosenPurpose === undefined ? '' : plainName(chosenPurpose).toLowerCase()}
              {chosenPurpose === 'OUTBOUND_SIGNING' && endpoint !== undefined
                ? ` for ${endpointName(endpoint)}`
                : ''}{' '}
              to the Railway variable <code data-testid={`${id}-variable`}>{variable}</code>. The
              secret stays in Railway; it is never typed here or shown anywhere.
            </p>
          ) : null}
          {retiring === undefined ? null : (
            <p data-testid={`${id}-retiring`}>
              This retires the reference {referenceName(retiring)}.
            </p>
          )}
          <p>
            The integration is <Named integration={integration} />. While it is active the server
            refuses to leave a purpose without a reference, and refuses a variable it cannot find.
          </p>
        </>
      }
      valid={valid}
      send={() =>
        rotateCredential(context.deps, integration, {
          add:
            adding && chosenPurpose !== undefined
              ? {
                  purpose: chosenPurpose,
                  webhookEndpointId: endpoint?.id ?? null,
                  variableName: variable,
                }
              : undefined,
          retireReferenceId: retiring?.id,
        })
      }
      done={(data, replayed) => {
        resetPurpose();
        resetEndpoint();
        resetVariable();
        resetRetire();
        return {
          title: 'The credential references were changed',
          detail: `${after(data)}${applied(replayed)}`,
        };
      }}
    >
      <label htmlFor={`${id}-purpose`}>Purpose of the new reference</label>
      <select
        id={`${id}-purpose`}
        value={chosenPurpose ?? ''}
        onChange={(event) => {
          setPurpose(event.target.value);
        }}
      >
        <option value="">None: only retire one</option>
        {PURPOSES.map((p) => (
          <option key={p} value={p}>
            {plainName(p)}
          </option>
        ))}
      </select>
      {chosenPurpose === 'OUTBOUND_SIGNING' ? (
        <>
          <label htmlFor={`${id}-endpoint`}>Endpoint it signs for</label>
          <select
            id={`${id}-endpoint`}
            value={endpoint?.id ?? ''}
            onChange={(event) => {
              setEndpointId(event.target.value);
            }}
          >
            <option value="">Choose one</option>
            {endpoints.map((e) => (
              <option key={e.id} value={e.id}>
                {endpointName(e)}
              </option>
            ))}
          </select>
        </>
      ) : null}
      <Field
        id={`${id}-variable-input`}
        label={`Railway variable name for ${plainName(integration.adapter_key)}`}
        hint="The name of the variable that holds the secret, never the secret: INTEGRATION_SECRET_ then capital words joined by underscores."
        value={variable}
        problem={variableProblem(variable)}
        onChange={setVariable}
      />
      <label htmlFor={`${id}-retire`}>Reference to retire</label>
      <select
        id={`${id}-retire`}
        value={retiring?.id ?? ''}
        onChange={(event) => {
          setRetire(event.target.value);
        }}
      >
        <option value="">None</option>
        {references.map((r) => (
          <option key={r.id} value={r.id}>
            {referenceName(r)}
          </option>
        ))}
      </select>
    </Command>
  );
}

// Items needing a person ---------------------------------------------------------------------------

/** `resolveAttentionItem` (OD-W10-14 A): a resolution code, no closed list (FIX-ECO-005 D-5). */
export function ResolveItemForm({
  context,
  itemId,
  kind,
}: {
  readonly context: FormContext;
  readonly itemId: string;
  readonly kind: string;
}) {
  const id = `resolve-${itemId}`;
  const [code, setCode, resetCode] = useDraft(`${PARTNERS_SCOPE}:resolve:${itemId}`);
  return (
    <Command
      context={context}
      id={id}
      reportAs="resolve_item"
      operation={'resolveAttentionItem'}
      reason={code}
      title={`Resolve this ${plainName(kind)} item`}
      level={4}
      statement={
        <>
          <p>
            This marks the item resolved with the code{' '}
            <code data-testid={`${id}-code`}>{code}</code>. It records that a person dealt with it;
            it changes no delivery, integration or identifier by itself.
          </p>
        </>
      }
      valid={isReason(code)}
      send={() => resolveAttentionItem(context.deps, itemId, code)}
      done={(data, replayed) => {
        resetCode();
        return {
          title: 'The item was resolved',
          detail: `${plainName(data.kind)}: ${String(data.resolution_code)}.${applied(replayed)}`,
        };
      }}
    >
      <ReasonField
        id={`${id}-input`}
        label={`Resolution code for this ${plainName(kind)} item`}
        value={code}
        onChange={setCode}
      />
    </Command>
  );
}

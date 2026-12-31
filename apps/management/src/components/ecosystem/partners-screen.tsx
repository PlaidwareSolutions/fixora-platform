'use client';

import type { ScreenReads } from '@fixora/staff-shell';
import type {
  AttentionItemResponse,
  EntitlementV2Response,
  IntegrationStatusResponse,
  PartnerSummary,
} from '@fixora/api-client';
import { StateView, When } from '@fixora/staff-shell';
import { useCallback, useEffect, useState } from 'react';

import {
  ECOSYSTEM_ATTENTION_READ_PERMISSION,
  ECOSYSTEM_ATTENTION_RESOLVE_PERMISSION,
  ECOSYSTEM_ENTITLEMENT_CHANGE_PERMISSION,
  ECOSYSTEM_INTEGRATION_CONFIGURE_PERMISSION,
  ECOSYSTEM_INTEGRATION_READ_PERMISSION,
  ECOSYSTEM_INTEGRATION_STATE_PERMISSION,
  ECOSYSTEM_PARTNER_CREATE_PERMISSION,
  holds,
} from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useReadWhenActionsReturn } from '../../lib/commands/use-screen-read';
import { endpointName, endpointOrigin, shortTag } from '../../lib/ecosystem/codes';
import {
  type EcosystemRefusal,
  ecosystemCopy,
  ecosystemRefusalCopy,
} from '../../lib/ecosystem/refusals';
import { useOverview, usePartnerDetail } from '../../lib/ecosystem/use-partners';
import { plainName } from '../../lib/plain';
import { dayText, whenText } from '../../lib/when';
import { useShell } from '../../lib/shell-context';
import { OutcomeNotice } from '../common/outcome';
import { RefusalNotice } from '../common/refusal-notice';
import { Changes, Codes, Empty, Reading, ScreenHead } from '../common/screen';
import {
  ActivateForm,
  ConfigureForm,
  CreateIntegrationForm,
  CreatePartnerForm,
  type FormContext,
  GrantEntitlementForm,
  type Outcome,
  ReasonedMoveForm,
  RegisterEndpointForm,
  ResolveItemForm,
  RetireEndpointForm,
  RevokeEntitlementForm,
  RotateCredentialForm,
  SendTestDeliveryForm,
  TestForm,
} from './ecosystem-forms';

/**
 * `/manage/partners` (FIX-MGMT-009; Management journey 5): every partner with its entitlements and
 * integrations, each integration's state, last test, endpoints (redacted by the server) and
 * credential references (by purpose only), the open items needing a person, and the governed
 * commands on them. The server's list decides which parts are shown (presentation only, ADR-0012
 * R19); each route authorises again. No secret is entered, held or shown (D-6). Health is the
 * recorded test result only: no threshold is decided (OD-W10-11), so nothing changes state by itself
 * and nothing is coloured as healthy or not (D-9).
 */

interface Keys {
  readonly create: boolean;
  readonly entitlements: boolean;
  readonly integrations: boolean;
  readonly configure: boolean;
  readonly state: boolean;
  readonly attention: boolean;
  readonly resolve: boolean;
}

export function OutcomeView({
  outcome,
  reads,
}: {
  readonly outcome: Outcome;
  readonly reads: ScreenReads;
}) {
  return <OutcomeNotice outcome={outcome} reads={reads} copyOf={ecosystemRefusalCopy} />;
}

function ReadNotice({
  refusal,
  what,
}: {
  readonly refusal: EcosystemRefusal;
  readonly what: string;
}) {
  return (
    <RefusalNotice
      id={refusal.id}
      copy={{
        title: `${what} could not be read again`,
        body: 'What is shown may be out of date, so changes are switched off until a read succeeds.',
      }}
      reference={refusal.reference}
    />
  );
}

function Entitlements({
  context,
  partner,
  entitlements,
  keys,
}: {
  readonly context: FormContext | undefined;
  readonly partner: PartnerSummary;
  readonly entitlements: readonly EntitlementV2Response[];
  readonly keys: Keys;
}) {
  const current = entitlements.filter((e) => e.current);
  return (
    <section aria-labelledby={`entitlements-${partner.id}`}>
      <h3 id={`entitlements-${partner.id}`}>What it is told</h3>
      {entitlements.length === 0 ? (
        <Empty icon="inbox" title="No entitlement: nothing is delivered to this partner." />
      ) : (
        <ul
          className="rows"
          aria-label={`Entitlements of ${partner.display_name}, current and revoked`}
        >
          {entitlements.map((e) => (
            <li key={e.id} data-entitlement={e.entitlement_key}>
              <div className="row-text">
                <span className="row-title">{plainName(e.entitlement_key)}</span>
                <span className="row-note">
                  Granted <When iso={e.granted_at} day />, reason: {plainName(e.grant_reason_code)}.
                  {e.revoked_at === null
                    ? null
                    : ` Revoked ${dayText(e.revoked_at)}, reason: ${plainName(e.revoke_reason_code ?? 'none')}.`}
                </span>
              </div>
              <span className="chip" data-testid="entitlement-state">
                {e.current ? 'Current' : 'Revoked'}
              </span>
              {context === undefined || !keys.entitlements || !e.current ? null : (
                <div className="row-more">
                  <RevokeEntitlementForm
                    context={context}
                    entitlement={e}
                    partnerName={partner.display_name}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <Codes
        items={[
          { name: partner.display_name, code: partner.partner_key },
          ...entitlements
            .flatMap((e) => [e.entitlement_key, e.grant_reason_code, e.revoke_reason_code])
            .filter((code) => code !== null)
            .map((code) => ({ name: plainName(code), code })),
        ]}
      />
      {context === undefined || !keys.entitlements ? null : (
        <Changes label={`Entitlements of ${partner.display_name}`}>
          <GrantEntitlementForm
            context={context}
            partnerId={partner.id}
            partnerName={partner.display_name}
            held={current.map((e) => e.entitlement_key)}
          />
        </Changes>
      )}
    </section>
  );
}

function signedFor(integration: IntegrationStatusResponse, endpointId: string | null): string {
  if (endpointId === null) return '-';
  const endpoint = integration.endpoints.find((e) => e.id === endpointId);
  return endpoint === undefined ? 'an endpoint' : endpointName(endpoint);
}

function IntegrationView({
  context,
  integration,
  keys,
  testEntitled,
}: {
  readonly context: FormContext | undefined;
  readonly integration: IntegrationStatusResponse;
  readonly keys: Keys;
  /** Whether the partner holds a current `WEBHOOK_TEST` entitlement (FIX-MGMT-009 Part 2). */
  readonly testEntitled: boolean;
}) {
  const { state } = integration;
  const live = integration.endpoints.filter((e) => e.retired_at === null);
  const configure = context !== undefined && keys.configure;
  const move = context !== undefined && keys.state;
  return (
    <section
      className="card record"
      aria-labelledby={`integration-${integration.id}`}
      data-integration={integration.adapter_key}
    >
      <div className="record-head">
        <div>
          <p className="kind">Integration</p>
          <h4 id={`integration-${integration.id}`}>{plainName(integration.adapter_key)}</h4>
        </div>
        <span className="chip" data-testid="integration-state">
          {plainName(state)}
        </span>
      </div>
      <dl className="pairs">
        <div>
          <dt>In this state since</dt>
          <dd>
            <When iso={integration.state_changed_at} />
          </dd>
        </div>
        <div>
          <dt>Last connection test</dt>
          <dd data-testid="last-test">
            {integration.last_test === null
              ? 'Not tested yet'
              : `${plainName(integration.last_test.outcome)}, ${whenText(integration.last_test.tested_at)}`}
          </dd>
        </div>
      </dl>
      <details className="more">
        <summary>What the test result means</summary>
        <p>
          The recorded test result is all that is shown: no health threshold is decided, so nothing
          changes this integration&apos;s state by itself. Degrade and recover are staff actions.
        </p>
      </details>
      <Codes
        items={[{ name: plainName(integration.adapter_key), code: integration.adapter_key }]}
      />
      <h5>Webhook endpoints</h5>
      <p className="help">Scheme and host only.</p>
      {integration.endpoints.length === 0 ? (
        <p className="help">No endpoint.</p>
      ) : (
        <ul
          className="rows"
          aria-label={`Webhook endpoints of ${plainName(integration.adapter_key)}`}
        >
          {integration.endpoints.map((e) => (
            <li key={e.id} data-endpoint={e.id}>
              <div className="row-text">
                <span className="row-title">{endpointOrigin(e.url)}</span>
                <span className="row-note">
                  Registered <When iso={e.created_at} day />, tag <code>{shortTag(e.id)}</code>.
                </span>
              </div>
              <span className="chip">
                {e.retired_at === null ? 'In use' : `Retired ${dayText(e.retired_at)}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      <h5>Credential references</h5>
      <p className="help">By purpose; never a secret.</p>
      {integration.references.length === 0 ? (
        <p className="help">No credential reference.</p>
      ) : (
        <ul
          className="rows"
          aria-label={`Credential references of ${plainName(integration.adapter_key)}`}
        >
          {integration.references.map((r) => (
            <li key={r.id} data-reference={r.purpose}>
              <div className="row-text">
                <span className="row-title">{plainName(r.purpose)}</span>
                <span className="row-note">
                  {r.webhook_endpoint_id === null
                    ? ''
                    : `For ${signedFor(integration, r.webhook_endpoint_id)}. `}
                  Registered <When iso={r.registered_at} day />, tag <code>{shortTag(r.id)}</code>.
                </span>
              </div>
              <span className="chip">
                {r.retired_at === null ? 'In use' : `Retired ${dayText(r.retired_at)}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {configure || move ? (
        <Changes label={`Change ${plainName(integration.adapter_key)}`}>
          {configure ? (
            <>
              <RegisterEndpointForm context={context} integration={integration} />
              {live.map((e) => (
                <RetireEndpointForm
                  key={e.id}
                  context={context}
                  integration={integration}
                  endpoint={e}
                />
              ))}
              <RotateCredentialForm context={context} integration={integration} />
              {testEntitled && (state === 'ACTIVE' || state === 'DEGRADED')
                ? live.map((e) => (
                    <SendTestDeliveryForm
                      key={e.id}
                      context={context}
                      integration={integration}
                      endpoint={e}
                    />
                  ))
                : null}
              {state === 'DRAFT' || state === 'FAILED' || state === 'DISABLED' ? (
                <ConfigureForm context={context} integration={integration} />
              ) : null}
              {state === 'CONFIGURED' || state === 'FAILED' ? (
                <TestForm context={context} integration={integration} />
              ) : null}
            </>
          ) : null}
          {move ? (
            <>
              {state === 'TESTING' ? (
                <ActivateForm context={context} integration={integration} />
              ) : null}
              {state === 'ACTIVE' ? (
                <ReasonedMoveForm context={context} integration={integration} move="degrade" />
              ) : null}
              {state === 'DEGRADED' ? (
                <ReasonedMoveForm context={context} integration={integration} move="recover" />
              ) : null}
              {state === 'ACTIVE' || state === 'DEGRADED' ? (
                <ReasonedMoveForm context={context} integration={integration} move="disable" />
              ) : null}
            </>
          ) : null}
        </Changes>
      ) : null}
    </section>
  );
}

/** One partner: its own read (entitlements and integration statuses), so each refreshes alone. */
function PartnerView({
  partner,
  integrationIds,
  keys,
  makeContext,
  register,
  onSecondFactor,
}: {
  readonly partner: PartnerSummary;
  readonly integrationIds: readonly string[];
  readonly keys: Keys;
  readonly makeContext: (blocked: 'stale' | 'reading' | undefined) => FormContext | undefined;
  readonly register: (id: string, refresh: (() => void) | undefined) => void;
  /** A partner read that needs the second factor turns the whole page to that view (review m-5). */
  readonly onSecondFactor: (refusal: EcosystemRefusal) => void;
}) {
  const { state, refresh, reading } = usePartnerDetail(partner.id, integrationIds);
  useEffect(() => {
    register(partner.id, refresh);
    return () => {
      register(partner.id, undefined);
    };
  }, [partner.id, refresh, register]);
  const stale = state.phase === 'ready' ? state.stale : undefined;
  const refused = state.phase === 'failed' ? state.refusal : stale;
  useEffect(() => {
    if (refused?.effect === 'second_factor') onSecondFactor(refused);
  }, [refused, onSecondFactor]);
  const context = makeContext(stale !== undefined ? 'stale' : reading ? 'reading' : undefined);
  return (
    <section aria-labelledby={`partner-${partner.id}`} data-partner={partner.partner_key}>
      <div className="section-title">
        <h2 id={`partner-${partner.id}`}>{partner.display_name}</h2>
      </div>
      {stale === undefined ? null : <ReadNotice refusal={stale} what="This partner" />}
      {state.phase === 'loading' ? <Reading>Reading the partner.</Reading> : null}
      {state.phase === 'failed' ? (
        <RefusalNotice
          id={state.refusal.id}
          copy={ecosystemCopy(state.refusal.id)}
          reference={state.refusal.reference}
        />
      ) : null}
      {state.phase === 'ready' ? (
        <>
          <Entitlements
            context={context}
            partner={partner}
            entitlements={state.data.entitlements}
            keys={keys}
          />
          {keys.integrations ? (
            <section aria-labelledby={`integrations-${partner.id}`}>
              <h3 id={`integrations-${partner.id}`}>Integrations</h3>
              {state.data.statuses.length === 0 ? (
                <Empty icon="link" title="No integration." />
              ) : null}
              {state.data.statuses.map((integration) => (
                <IntegrationView
                  key={integration.id}
                  context={context}
                  integration={integration}
                  keys={keys}
                  testEntitled={state.data.entitlements.some(
                    (e) => e.entitlement_key === 'WEBHOOK_TEST' && e.current,
                  )}
                />
              ))}
              {context === undefined || !keys.configure ? null : (
                <Changes label={`Integrations of ${partner.display_name}`}>
                  <CreateIntegrationForm
                    context={context}
                    partnerId={partner.id}
                    partnerName={partner.display_name}
                  />
                </Changes>
              )}
            </section>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function AttentionItems({
  items,
  partners,
  context,
}: {
  readonly items: readonly AttentionItemResponse[];
  readonly partners: readonly PartnerSummary[];
  readonly context: FormContext | undefined;
}) {
  const nameOf = (id: string): string =>
    partners.find((p) => p.id === id)?.display_name ?? 'a partner';
  return (
    <section aria-labelledby="attention-title" data-testid="attention">
      <div className="section-title">
        <h2 id="attention-title">Items needing a person</h2>
      </div>
      {items.length === 0 ? (
        <Empty icon="check" title="No open item." />
      ) : (
        <ul className="rows" aria-label="Open items needing a person">
          {items.map((item) => (
            <li key={item.id} data-item={item.id}>
              <span className="icon-chip" data-icon="alert" aria-hidden="true" />
              <div className="row-text">
                <span className="row-title">{plainName(item.kind)}</span>
                <span className="row-note">
                  {nameOf(item.partner_id)}, raised <When iso={item.raised_at} />. Reason:{' '}
                  {plainName(item.reason_code)}.
                </span>
                <Codes
                  items={[item.kind, item.reason_code].map((code) => ({
                    name: plainName(code),
                    code,
                  }))}
                />
              </div>
              {context === undefined ? null : (
                <div className="row-more">
                  <ResolveItemForm context={context} itemId={item.id} kind={item.kind} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function PartnersScreen() {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const { permissions } = shell;
  const keys: Keys = {
    create: holds(permissions, ECOSYSTEM_PARTNER_CREATE_PERMISSION),
    entitlements: holds(permissions, ECOSYSTEM_ENTITLEMENT_CHANGE_PERMISSION),
    integrations: holds(permissions, ECOSYSTEM_INTEGRATION_READ_PERMISSION),
    configure: holds(permissions, ECOSYSTEM_INTEGRATION_CONFIGURE_PERMISSION),
    state: holds(permissions, ECOSYSTEM_INTEGRATION_STATE_PERMISSION),
    attention: holds(permissions, ECOSYSTEM_ATTENTION_READ_PERMISSION),
    resolve: holds(permissions, ECOSYSTEM_ATTENTION_RESOLVE_PERMISSION),
  };
  const { state, refresh, reading } = useOverview({
    integrations: keys.integrations,
    attention: keys.attention,
  });
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [blocked, setBlocked] = useState<EcosystemRefusal | undefined>(undefined);
  const [partnerReads] = useState(() => new Map<string, () => void>());

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'partners_opened', route: '/manage/partners' });
  }, [reporter]);

  /** Everything is read again: the overview and every partner. */
  const refreshAll = useCallback(() => {
    refresh();
    for (const read of partnerReads.values()) read();
  }, [refresh, partnerReads]);

  const register = useCallback(
    (id: string, read: (() => void) | undefined) => {
      if (read === undefined) partnerReads.delete(id);
      else partnerReads.set(id, read);
    },
    [partnerReads],
  );

  useReadWhenActionsReturn(shell.actionsAllowed, refreshAll);

  const listRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const secondFactor =
    blocked ?? (listRefusal?.effect === 'second_factor' ? listRefusal : undefined);
  if (secondFactor !== undefined) {
    return (
      <>
        <StateView state="second_factor_required" reference={secondFactor.reference} />
        {shell.retryAccess === undefined ? null : (
          <button type="button" onClick={shell.retryAccess}>
            Enter the code
          </button>
        )}
      </>
    );
  }

  const overviewBlocked: 'stale' | 'reading' | undefined =
    state.phase === 'ready' && state.stale !== undefined
      ? 'stale'
      : reading
        ? 'reading'
        : undefined;

  // mutation controls are not rendered at all while actions are not allowed (specification section 11)
  const makeContext = (partnerBlocked: 'stale' | 'reading' | undefined): FormContext | undefined =>
    deps === undefined || !shell.actionsAllowed
      ? undefined
      : {
          deps,
          blocked: overviewBlocked ?? partnerBlocked,
          onOutcome: setOutcome,
          refresh: refreshAll,
          onBlock: setBlocked,
        };
  const context = makeContext(undefined);

  const integrationsOf = (partnerId: string): readonly string[] =>
    state.phase === 'ready'
      ? (state.data.integrations ?? []).filter((i) => i.partner_id === partnerId).map((i) => i.id)
      : [];

  return (
    <>
      <ScreenHead
        title="Partners and integrations"
        lead="The companies connected to Fixora, what each is told, and how it is connected."
        guard="No secret is entered or shown here. Only the scripted test partner exists: create no real partner."
        again={{
          what: 'the partners',
          onClick: refreshAll,
          reading,
          failed: listRefusal !== undefined,
        }}
        aboutTitle="About secrets"
        about={
          <p data-testid="no-secrets">
            A credential is the name of a Railway variable that an engineer sets; the screen sends
            only that name.
          </p>
        }
      />
      {outcome === undefined ? null : (
        <OutcomeView
          outcome={outcome}
          reads={{ failed: listRefusal !== undefined, running: reading }}
        />
      )}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <ReadNotice refusal={state.stale} what="The partners" />
      ) : null}
      {state.phase === 'loading' ? <Reading>Reading the partners.</Reading> : null}
      {state.phase === 'failed' ? (
        <RefusalNotice
          id={state.refusal.id}
          copy={ecosystemCopy(state.refusal.id)}
          reference={state.refusal.reference}
        />
      ) : null}
      {state.phase === 'ready' && state.data.attention !== undefined ? (
        <AttentionItems
          items={state.data.attention}
          partners={state.data.partners}
          context={keys.resolve ? context : undefined}
        />
      ) : null}
      {state.phase === 'ready' && state.data.partners.length === 0 ? (
        <Empty icon="link" title="No partner yet." />
      ) : null}
      {state.phase === 'ready'
        ? state.data.partners.map((partner) => {
            const ids = integrationsOf(partner.id);
            return (
              <PartnerView
                key={`${partner.id}:${ids.join(',')}`}
                partner={partner}
                integrationIds={ids}
                keys={keys}
                makeContext={makeContext}
                register={register}
                onSecondFactor={setBlocked}
              />
            );
          })
        : null}
      {context === undefined || state.phase !== 'ready' || !keys.create ? null : (
        <>
          <div className="section-title">
            <h2>Another partner</h2>
          </div>
          <Changes label="Another partner">
            <CreatePartnerForm context={context} />
          </Changes>
        </>
      )}
    </>
  );
}

'use client';

import type {
  AttentionItemResponse,
  EntitlementV2Response,
  IntegrationStatusResponse,
  PartnerSummary,
} from '@fixora/api-client';
import { StateView } from '@fixora/staff-shell';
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
import { type EcosystemRefusal, ecosystemCopy } from '../../lib/ecosystem/refusals';
import { useOverview, usePartnerDetail } from '../../lib/ecosystem/use-partners';
import { useShell } from '../../lib/shell-context';
import { NotForRealData } from '../common/not-for-real-data';
import { RefusalNotice } from '../common/refusal-notice';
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

const day = (at: string | null): string => (at === null ? '' : at.slice(0, 10));
const instant = (at: string): string => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;

interface Keys {
  readonly create: boolean;
  readonly entitlements: boolean;
  readonly integrations: boolean;
  readonly configure: boolean;
  readonly state: boolean;
  readonly attention: boolean;
  readonly resolve: boolean;
}

function OutcomeView({ outcome }: { readonly outcome: Outcome }) {
  if (outcome.kind === 'refused') {
    return (
      <RefusalNotice
        id={outcome.refusal.id}
        copy={ecosystemCopy(outcome.refusal.id)}
        reference={outcome.refusal.reference}
      />
    );
  }
  return (
    <section className="notice-box" role="status" data-testid="outcome">
      <h2>{outcome.title}</h2>
      {typeof outcome.detail === 'string' ? <p>{outcome.detail}</p> : outcome.detail}
    </section>
  );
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
      <h3 id={`entitlements-${partner.id}`}>Entitlements of {partner.display_name}</h3>
      {entitlements.length === 0 ? (
        <p>No entitlement: nothing is delivered to this partner.</p>
      ) : (
        <table>
          <caption>Entitlements of {partner.display_name}, current and revoked</caption>
          <thead>
            <tr>
              <th scope="col">Key</th>
              <th scope="col">State</th>
              <th scope="col">Granted</th>
              <th scope="col">Revoked</th>
            </tr>
          </thead>
          <tbody>
            {entitlements.map((e) => (
              <tr key={e.id} data-entitlement={e.entitlement_key}>
                <td>
                  <code>{e.entitlement_key}</code>
                </td>
                <td data-testid="entitlement-state">{e.current ? 'Current' : 'Revoked'}</td>
                <td>
                  {day(e.granted_at)} (<code>{e.grant_reason_code}</code>)
                </td>
                <td>
                  {e.revoked_at === null ? (
                    '-'
                  ) : (
                    <>
                      {day(e.revoked_at)} (<code>{e.revoke_reason_code}</code>)
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {context === undefined || !keys.entitlements ? null : (
        <>
          <GrantEntitlementForm
            context={context}
            partnerId={partner.id}
            partnerName={partner.display_name}
            held={current.map((e) => e.entitlement_key)}
          />
          {current.map((e) => (
            <RevokeEntitlementForm
              key={e.id}
              context={context}
              entitlement={e}
              partnerName={partner.display_name}
            />
          ))}
        </>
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
      className="market"
      aria-labelledby={`integration-${integration.id}`}
      data-integration={integration.adapter_key}
    >
      <h4 id={`integration-${integration.id}`}>
        Integration: <code>{integration.adapter_key}</code>
      </h4>
      <dl>
        <dt>State</dt>
        <dd data-testid="integration-state">{state}</dd>
        <dt>Since</dt>
        <dd>{instant(integration.state_changed_at)}</dd>
        <dt>Last connection test</dt>
        <dd data-testid="last-test">
          {integration.last_test === null
            ? 'Not tested yet'
            : `${integration.last_test.outcome}, ${instant(integration.last_test.tested_at)}`}
        </dd>
      </dl>
      <p className="notice">
        The recorded test result is all that is shown: no health threshold is decided, so nothing
        changes this integration&apos;s state by itself. Degrade and recover are staff actions.
      </p>
      <table>
        <caption>Webhook endpoints of {integration.adapter_key} (scheme and host only)</caption>
        <thead>
          <tr>
            <th scope="col">Address</th>
            <th scope="col">Tag</th>
            <th scope="col">Registered</th>
            <th scope="col">Retired</th>
          </tr>
        </thead>
        <tbody>
          {integration.endpoints.length === 0 ? (
            <tr>
              <td colSpan={4}>No endpoint.</td>
            </tr>
          ) : (
            integration.endpoints.map((e) => (
              <tr key={e.id} data-endpoint={e.id}>
                <td>{endpointOrigin(e.url)}</td>
                <td>{shortTag(e.id)}</td>
                <td>{day(e.created_at)}</td>
                <td>{e.retired_at === null ? '-' : day(e.retired_at)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      <table>
        <caption>
          Credential references of {integration.adapter_key} (by purpose; never a secret)
        </caption>
        <thead>
          <tr>
            <th scope="col">Purpose</th>
            <th scope="col">Tag</th>
            <th scope="col">Endpoint</th>
            <th scope="col">Registered</th>
            <th scope="col">Retired</th>
          </tr>
        </thead>
        <tbody>
          {integration.references.length === 0 ? (
            <tr>
              <td colSpan={5}>No credential reference.</td>
            </tr>
          ) : (
            integration.references.map((r) => (
              <tr key={r.id} data-reference={r.purpose}>
                <td>{r.purpose}</td>
                <td>{shortTag(r.id)}</td>
                <td>{signedFor(integration, r.webhook_endpoint_id)}</td>
                <td>{day(r.registered_at)}</td>
                <td>{r.retired_at === null ? '-' : day(r.retired_at)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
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
    <section
      className="market"
      aria-labelledby={`partner-${partner.id}`}
      data-partner={partner.partner_key}
    >
      <h2 id={`partner-${partner.id}`}>
        Partner: {partner.display_name} (<code>{partner.partner_key}</code>)
      </h2>
      {stale === undefined ? null : <ReadNotice refusal={stale} what="This partner" />}
      {state.phase === 'loading' ? <p role="status">Reading the partner.</p> : null}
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
              <h3 id={`integrations-${partner.id}`}>Integrations of {partner.display_name}</h3>
              {state.data.statuses.length === 0 ? <p>No integration.</p> : null}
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
                <CreateIntegrationForm
                  context={context}
                  partnerId={partner.id}
                  partnerName={partner.display_name}
                />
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
      <h2 id="attention-title">Items needing a person</h2>
      {items.length === 0 ? (
        <p>No open item.</p>
      ) : (
        <>
          <table>
            <caption>Open items needing a person</caption>
            <thead>
              <tr>
                <th scope="col">Kind</th>
                <th scope="col">Partner</th>
                <th scope="col">Reason</th>
                <th scope="col">Raised</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} data-item={item.id}>
                  <td>
                    <code>{item.kind}</code>
                  </td>
                  <td>{nameOf(item.partner_id)}</td>
                  <td>
                    <code>{item.reason_code}</code>
                  </td>
                  <td>{instant(item.raised_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {context === undefined
            ? null
            : items.map((item) => (
                <ResolveItemForm
                  key={item.id}
                  context={context}
                  itemId={item.id}
                  kind={item.kind}
                />
              ))}
        </>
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
      <h1>Partners and integrations</h1>
      <NotForRealData />
      <p className="notice" data-testid="no-secrets">
        No secret is entered or shown here. A credential is the name of a Railway variable that an
        engineer sets; the screen sends only that name. Only the scripted test partner exists.
      </p>
      <p>
        <button type="button" onClick={refreshAll} disabled={reading}>
          Read the partners again
        </button>
      </p>
      {outcome === undefined ? null : <OutcomeView outcome={outcome} />}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <ReadNotice refusal={state.stale} what="The partners" />
      ) : null}
      {state.phase === 'loading' ? <p role="status">Reading the partners.</p> : null}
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
      {context === undefined || state.phase !== 'ready' || !keys.create ? null : (
        <CreatePartnerForm context={context} />
      )}
      {state.phase === 'ready' && state.data.partners.length === 0 ? <p>No partner yet.</p> : null}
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
    </>
  );
}

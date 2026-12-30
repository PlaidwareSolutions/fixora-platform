'use client';

import { type DraftStore, TwiceNote, ownZone, twiceText } from '@fixora/staff-shell';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { useDraft } from '../../lib/commands/use-draft';
import type { ActionReportNames } from '../../lib/commands/use-action';
import { POLICIES_SCOPE, createVersion } from '../../lib/policies/policies-api';
import {
  type PolicyField,
  type PolicyRefusal,
  SCOPE_REASON_TEXT,
} from '../../lib/policies/refusals';
import { type ScopeKind, TRADE_TO_CHOOSE, scopeOf, scopeText } from '../../lib/policies/scope';
import type { VersionSeed } from '../../lib/policies/seed';
import {
  EMPTY_FIELD,
  type FieldText,
  KIND_TEXT,
  type ParameterKind,
  valueOf,
  valueText,
  valuesOf,
} from '../../lib/policies/values';
import { inSentence, plainParts, plainSetting } from '../../lib/plain';
import { instantText, windowOf } from '../../lib/policies/window';
import {
  Command,
  type FormContext as CommonFormContext,
  type Outcome,
  applied,
} from '../common/command';
import { Codes } from '../common/screen';

/**
 * Create a draft version of one declared policy (FIX-MGMT-004 D-4, D-5): one field per declared
 * parameter of its kind (OD-W8-21 A, no free JSON), the scope node, the optional window, and a
 * statement of exactly what will be created before "Confirm". Every field is a draft kept in memory
 * (a refusal or a sign-in keeps it). A refusal the server explains by field is shown at that field.
 * Nothing here edits an existing version: there is no such command (FIX-RISK-002 H-11).
 *
 * A rollback (FIX-MGMT-014 D-5; OD-W8-22 A) fills this form from an earlier version
 * (`seedVersionDraft`): the drafts are written before the form mounts again, the source is kept as a
 * draft too (a sign-in keeps it), and the statement names it. What is sent is still a new draft.
 */

/** The draft-store key of one field of a policy's draft form. */
const draftKey = (policyName: string, field: string): string =>
  `${POLICIES_SCOPE}:new:${policyName}:${field}`;

/** The source a seeded draft names: the version label and what was left out, as JSON text. */
interface SeedSource {
  readonly version: string;
  readonly notCopied: readonly string[];
  readonly dropped: readonly string[];
  readonly scopeToChoose: boolean;
  readonly tradeToChoose: boolean;
}

/**
 * Writes a seed into the draft form's drafts (FIX-MGMT-014 D-5). The window is cleared: it was the
 * earlier version's own. The form reads the drafts when it mounts, so the caller remounts it after.
 */
export function seedVersionDraft(
  drafts: Pick<DraftStore, 'set'>,
  policyName: string,
  version: string,
  seed: VersionSeed,
): void {
  const key = (field: string): string => draftKey(policyName, field);
  drafts.set(key('scope-kind'), seed.scope.kind);
  drafts.set(key('country'), seed.scope.country);
  drafts.set(key('state'), seed.scope.state);
  drafts.set(key('node'), seed.scope.node);
  drafts.set(key('trade'), seed.scope.trade);
  drafts.set(key('from'), '');
  drafts.set(key('to'), '');
  drafts.set(key('values'), JSON.stringify(seed.fields));
  const source: SeedSource = {
    version,
    notCopied: seed.notCopied,
    dropped: seed.dropped,
    scopeToChoose: seed.scopeToChoose,
    tradeToChoose: seed.tradeToChoose,
  };
  drafts.set(key('source'), JSON.stringify(source));
}

function sourceOf(json: string): SeedSource | undefined {
  if (json === '') return undefined;
  try {
    const parsed = JSON.parse(json) as Partial<SeedSource>;
    const names = (list: unknown): readonly string[] =>
      Array.isArray(list) ? list.filter((name): name is string => typeof name === 'string') : [];
    return typeof parsed.version === 'string'
      ? {
          version: parsed.version,
          notCopied: names(parsed.notCopied),
          dropped: names(parsed.dropped),
          scopeToChoose: parsed.scopeToChoose === true,
          tradeToChoose: parsed.tradeToChoose === true,
        }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Where a seeded draft came from, and what of it was not copied (FIX-MGMT-014 D-5, D-9). */
function SourceNotice({
  id,
  source,
  focus,
  onFocused,
  onClear,
}: {
  readonly id: string;
  readonly source: SeedSource;
  readonly focus: boolean;
  readonly onFocused: (() => void) | undefined;
  readonly onClear: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focus) return;
    ref.current?.focus();
    onFocused?.();
  }, [focus, onFocused]);
  return (
    <section
      ref={ref}
      tabIndex={-1}
      className="notice-box"
      aria-labelledby={`${id}-source-title`}
      data-testid={`${id}-source`}
    >
      <h3 id={`${id}-source-title`}>Started from {source.version}</h3>
      <p>
        The values and scope of {source.version} are filled in below. Change what you need: this is
        a new draft, which goes through validation, approval by another administrator and activation
        like any other. {source.version} itself is not changed. Its window is not copied.
      </p>
      {source.notCopied.length > 0 ? (
        <p data-testid={`${id}-source-not-copied`}>
          Left empty, because the field cannot hold the stored value exactly or there was none:{' '}
          {source.notCopied.map(plainSetting).join('; ')}.
        </p>
      ) : null}
      {source.dropped.length > 0 ? (
        <p data-testid={`${id}-source-dropped`}>
          Not copied, because the policy no longer has them:{' '}
          {source.dropped.map(plainSetting).join('; ')}.
        </p>
      ) : null}
      {source.scopeToChoose ? (
        <p data-testid={`${id}-source-scope`}>
          Its market or service region is not among those offered here (they may still be reading,
          or you cannot read them): choose the scope again.
        </p>
      ) : null}
      {source.tradeToChoose ? (
        <p data-testid={`${id}-source-trade`}>
          It is for one trade that is not among those offered here (it may be retired, still being
          read, or you cannot read the trades): choose a trade, or every trade.
        </p>
      ) : null}
      <button type="button" className="secondary" onClick={onClear}>
        Start from empty instead
      </button>
    </section>
  );
}

export const POLICY_REPORTS: ActionReportNames = Object.freeze({
  ok: 'policy_version_changed',
  failed: 'policy_action',
  route: '/manage/policies/[policy]',
});

export type FormContext = CommonFormContext<PolicyRefusal>;

export interface RegionOption {
  readonly id: string;
  readonly label: string;
}

export interface ScopeOptions {
  /** Markets and regions from `listMarkets`, or `undefined` when the person cannot read them. */
  readonly markets: readonly RegionOption[] | undefined;
  readonly regions: readonly RegionOption[] | undefined;
  readonly names: ReadonlyMap<string, string>;
  /** Why markets and regions are absent: not permitted, still reading, or the read failed. */
  readonly markets_state: 'not_permitted' | 'reading' | 'failed' | 'ready';
  /** The active trades (C-10), or `undefined` when they were not read; `names` holds the retired too. */
  readonly trades: readonly RegionOption[] | undefined;
  readonly trades_state: ScopeOptions['markets_state'];
}

const TRADES_NOTICE = Object.freeze({
  not_permitted: 'Single trades are offered only to a person who manages the trades.',
  reading: 'Reading the trades.',
  failed: 'The trades could not be read just now, so they are not offered. Refresh to try again.',
});

const MARKETS_NOTICE = Object.freeze({
  not_permitted: 'Markets and regions are offered only to a person who can read them.',
  reading: 'Reading the markets and regions.',
  failed:
    'The markets and regions could not be read just now, so they are not offered. Refresh to try again.',
});

const SCOPE_LABEL: Readonly<Record<ScopeKind, string>> = Object.freeze({
  global: 'Global (everywhere)',
  country: 'A country',
  state: 'A state',
  market: 'A market',
  service_region: 'A service region',
});

function FieldError({
  id,
  problem,
}: {
  readonly id: string;
  readonly problem?: string | undefined;
}) {
  return problem === undefined ? null : (
    <p className="field-error" id={id}>
      {problem}
    </p>
  );
}

const describedBy = (...ids: (string | undefined)[]): string | undefined => {
  const present = ids.filter((id): id is string => id !== undefined);
  return present.length === 0 ? undefined : present.join(' ');
};

function ParameterField({
  base,
  name,
  kind,
  field,
  onChange,
  serverMarked,
}: {
  readonly base: string;
  readonly name: string;
  readonly kind: ParameterKind;
  readonly field: FieldText;
  readonly onChange: (field: FieldText) => void;
  readonly serverMarked: boolean;
}) {
  const id = `${base}-value-${name}`.replace(/[^A-Za-z0-9_-]/g, '-');
  const { mode, text, decision } = field;
  const setMode = (next: FieldText['mode']): void => {
    onChange({ ...field, mode: next });
  };
  const setText = (next: string): void => {
    onChange({ ...field, text: next });
  };
  const setDecision = (next: string): void => {
    onChange({ ...field, decision: next });
  };
  const parsed = valueOf(kind, field);
  const touched = mode === 'unresolved' ? decision !== '' : text !== '';
  const problem = !parsed.ok && touched ? parsed.problem : undefined;
  const errorId = problem === undefined ? undefined : `${id}-error`;
  const serverId = serverMarked ? 'create-version-values-server' : undefined;
  return (
    <fieldset className="parameter" data-parameter={name}>
      <legend>
        {plainSetting(name)} <span className="raw">{KIND_TEXT[kind]}</span>
      </legend>
      <div className="choices">
        <input
          type="radio"
          id={`${id}-mode-value`}
          name={`${id}-mode`}
          checked={mode !== 'unresolved'}
          onChange={() => {
            setMode('value');
          }}
        />
        <label htmlFor={`${id}-mode-value`}>Set a value</label>{' '}
        <input
          type="radio"
          id={`${id}-mode-unresolved`}
          name={`${id}-mode`}
          checked={mode === 'unresolved'}
          onChange={() => {
            setMode('unresolved');
          }}
        />
        <label htmlFor={`${id}-mode-unresolved`}>Not decided yet</label>
      </div>
      {mode === 'unresolved' ? (
        <>
          <label htmlFor={`${id}-decision`}>
            Decision that waits: {inSentence(plainSetting(name))}
          </label>
          <input
            id={`${id}-decision`}
            value={decision}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={problem !== undefined}
            aria-describedby={describedBy(errorId, serverId)}
            onChange={(event) => {
              setDecision(event.target.value);
            }}
          />
        </>
      ) : kind === 'boolean' ? (
        <div
          className="choices"
          role="radiogroup"
          aria-label={`Value of ${inSentence(plainSetting(name))}`}
        >
          <input
            type="radio"
            id={`${id}-yes`}
            name={`${id}-bool`}
            checked={text === 'true'}
            onChange={() => {
              setText('true');
            }}
          />
          <label htmlFor={`${id}-yes`}>Yes</label>{' '}
          <input
            type="radio"
            id={`${id}-no`}
            name={`${id}-bool`}
            checked={text === 'false'}
            onChange={() => {
              setText('false');
            }}
          />
          <label htmlFor={`${id}-no`}>No</label>
        </div>
      ) : kind === 'string-list' ? (
        <>
          <label htmlFor={`${id}-text`}>
            Value of {inSentence(plainSetting(name))}, one item per line
          </label>
          <textarea
            id={`${id}-text`}
            rows={4}
            value={text}
            spellCheck={false}
            aria-invalid={problem !== undefined}
            aria-describedby={describedBy(errorId, serverId)}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </>
      ) : (
        <>
          <label htmlFor={`${id}-text`}>Value of {inSentence(plainSetting(name))}</label>
          <input
            id={`${id}-text`}
            value={text}
            autoComplete="off"
            inputMode={kind === 'string' ? 'text' : 'decimal'}
            spellCheck={false}
            aria-invalid={problem !== undefined}
            aria-describedby={describedBy(errorId, serverId)}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </>
      )}
      <FieldError id={`${id}-error`} problem={problem} />
    </fieldset>
  );
}

function ServerMark({ id, text }: { readonly id: string; readonly text: string }) {
  return (
    <p className="field-error" id={id} data-server-field>
      {text}
    </p>
  );
}

export function VersionForm({
  context,
  policyName,
  parameters,
  options,
  tradeScopes = false,
  focusSource = false,
  onSourceFocused,
}: {
  readonly context: FormContext;
  readonly policyName: string;
  readonly parameters: Readonly<Record<string, ParameterKind>>;
  readonly options: ScopeOptions;
  /** The service takes a version of this policy for one trade (C-10). */
  readonly tradeScopes?: boolean;
  /** The form was just filled from an earlier version: its notice takes focus. */
  readonly focusSource?: boolean;
  readonly onSourceFocused?: () => void;
}) {
  const base = `${POLICIES_SCOPE}:new:${policyName}`;
  const id = 'create-version';
  const names = Object.keys(parameters);
  // every draft of this form, read here to build the request (the fields write them)
  const [kind, setKind, resetKind] = useDraft(`${base}:scope-kind`, 'global');
  const [country, setCountry, resetCountry] = useDraft(`${base}:country`);
  const [state, setState, resetState] = useDraft(`${base}:state`);
  const [node, setNode, resetNode] = useDraft(`${base}:node`);
  const [trade, setTrade, resetTrade] = useDraft(`${base}:trade`);
  const [from, setFrom, resetFrom] = useDraft(`${base}:from`);
  const [to, setTo, resetTo] = useDraft(`${base}:to`);
  const [fieldsJson, setFieldsJson, resetFields] = useDraft(`${base}:values`, '{}');
  const [sourceJson, , resetSource] = useDraft(`${base}:source`);
  const source = sourceOf(sourceJson);
  const resets = [
    resetKind,
    resetCountry,
    resetState,
    resetNode,
    resetTrade,
    resetFrom,
    resetTo,
    resetFields,
    resetSource,
  ];
  const fields = fieldsFrom(fieldsJson, names);
  const setField = (name: string, field: FieldText): void => {
    setFieldsJson(JSON.stringify({ ...fields, [name]: field }));
  };
  const [refused, setRefused] = useState<PolicyRefusal | undefined>(undefined);
  // an answer that arrives after this form was replaced (filled from another version) must not
  // clear the drafts the new form now shows
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const scopeKind =
    (['global', 'country', 'state', 'market', 'service_region'] as const).find((k) => k === kind) ??
    'global';
  const scope = scopeOf({ kind: scopeKind, country, state, node, trade });
  const window = windowOf({ from, to });
  const values = valuesOf(parameters, fields);
  const valid = scope.ok && window.ok && values !== undefined;

  const marked = (field: PolicyField): boolean =>
    refused?.id === 'request_invalid' && (refused.fields ?? []).includes(field);
  const scopeServer =
    refused?.id === 'scope_invalid'
      ? refused.scopeReason === undefined
        ? 'The server did not accept this scope.'
        : SCOPE_REASON_TEXT[refused.scopeReason]
      : marked('scope')
        ? 'The server did not accept this scope.'
        : undefined;

  const local: FormContext = {
    ...context,
    onOutcome: (outcome: Outcome<PolicyRefusal>) => {
      setRefused(outcome.kind === 'refused' ? outcome.refusal : undefined);
      context.onOutcome(outcome);
    },
  };

  const scopeId = `${id}-scope`;
  const scopeProblem =
    !scope.ok && (country !== '' || state !== '' || node !== '' || trade === TRADE_TO_CHOOSE);
  const describedBy = (...ids: readonly (string | false)[]): string | undefined => {
    const kept = ids.filter((one): one is string => one !== false);
    return kept.length === 0 ? undefined : kept.join(' ');
  };
  const fromProblem = !window.ok && window.field === 'effective_from';
  const toProblem = !window.ok && window.field === 'effective_to';
  const fromDescribedBy = describedBy(
    twiceText(from) !== undefined && `${id}-from-twice`,
    fromProblem && `${id}-from-problem`,
    marked('effective_from') && `${id}-from-server`,
  );
  const toDescribedBy = describedBy(
    twiceText(to) !== undefined && `${id}-to-twice`,
    toProblem && `${id}-to-problem`,
    marked('effective_to') && `${id}-to-server`,
  );
  const clearScopeMark = (): void => {
    if (refused?.id === 'scope_invalid' || marked('scope')) setRefused(undefined);
  };
  const marketChoices = scopeKind === 'market' ? options.markets : options.regions;
  const statement: ReactNode =
    scope.ok && window.ok && values !== undefined ? (
      <>
        {source === undefined ? null : (
          <p data-testid={`${id}-from-source`}>
            It starts from <strong>{source.version}</strong>, which is not changed.
          </p>
        )}
        <p>
          This creates a new <strong>draft</strong> version of <code>{policyName}</code>. A draft
          decides nothing: it is in force only after it is validated, approved by someone other than
          its author (in Development a sole administrator may approve with a recorded reason) and
          activated. No existing version is changed.
        </p>
        <dl className="pairs">
          <div>
            <dt>Scope</dt>
            <dd data-testid={`${id}-scope-text`}>{scopeText(scope.node, options.names)}</dd>
          </div>
          {names.map((name) => (
            <div key={name}>
              <dt>
                {plainSetting(name)} (<code>{name}</code>)
              </dt>
              <dd data-testid={`${id}-value-text-${name}`}>{valueText(values[name])}</dd>
            </div>
          ))}
          <div>
            <dt>In force from</dt>
            <dd>{instantText(window.from, 'when it is activated')}</dd>
          </div>
          <div>
            <dt>Until</dt>
            <dd>{instantText(window.to, 'no end')}</dd>
          </div>
        </dl>
      </>
    ) : null;

  return (
    <Command<{ policy_version: string; state: string }, PolicyRefusal>
      context={local}
      reports={POLICY_REPORTS}
      id={id}
      reportAs="create_policy_version"
      operation="createPolicyVersion"
      reason={null}
      title={`Create a draft version of ${plainParts(policyName).name}`}
      level={2}
      statement={statement}
      valid={valid}
      send={() =>
        createVersion(context.deps, policyName, {
          scope: scope.ok ? scope.node : {},
          values: values ?? {},
          effectiveFrom: window.ok ? window.from : null,
          effectiveTo: window.ok ? window.to : null,
        })
      }
      done={(data, replayed) => {
        if (mounted.current) for (const reset of resets) reset();
        return {
          title: `Draft ${data.policy_version} was created`,
          detail: `${policyName} ${data.policy_version} is a draft.${applied(replayed)}`,
        };
      }}
    >
      {source === undefined ? null : (
        <SourceNotice
          id={id}
          source={source}
          focus={focusSource}
          onFocused={onSourceFocused}
          onClear={() => {
            for (const reset of resets) reset();
            setRefused(undefined);
            // the notice is gone: the first field takes focus
            document.getElementById(`${scopeId}-kind`)?.focus();
          }}
        />
      )}
      <fieldset aria-describedby={scopeServer === undefined ? undefined : `${scopeId}-server`}>
        <legend>Scope</legend>
        <label htmlFor={`${scopeId}-kind`}>Where this version applies</label>
        <select
          id={`${scopeId}-kind`}
          value={scopeKind}
          onChange={(event) => {
            setKind(event.target.value);
            setNode('');
            clearScopeMark();
          }}
        >
          {(['global', 'country', 'state', 'market', 'service_region'] as const)
            .filter(
              (k) =>
                (k !== 'market' || options.markets !== undefined) &&
                (k !== 'service_region' || options.regions !== undefined),
            )
            .map((k) => (
              <option key={k} value={k}>
                {SCOPE_LABEL[k]}
              </option>
            ))}
        </select>
        {scopeKind === 'country' || scopeKind === 'state' ? (
          <>
            <label htmlFor={`${scopeId}-country`}>Country code</label>
            <input
              id={`${scopeId}-country`}
              value={country}
              aria-invalid={scopeProblem || undefined}
              aria-describedby={scopeProblem ? `${scopeId}-problem` : undefined}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setCountry(event.target.value);
                clearScopeMark();
              }}
            />
          </>
        ) : null}
        {scopeKind === 'state' ? (
          <>
            <label htmlFor={`${scopeId}-state`}>State code (ISO 3166-2)</label>
            <input
              id={`${scopeId}-state`}
              value={state}
              aria-invalid={scopeProblem || undefined}
              aria-describedby={scopeProblem ? `${scopeId}-problem` : undefined}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setState(event.target.value);
                clearScopeMark();
              }}
            />
          </>
        ) : null}
        {(scopeKind === 'market' || scopeKind === 'service_region') &&
        marketChoices !== undefined ? (
          <>
            <label htmlFor={`${scopeId}-node`}>
              {scopeKind === 'market' ? 'Market' : 'Service region'}
            </label>
            <select
              id={`${scopeId}-node`}
              value={node}
              onChange={(event) => {
                setNode(event.target.value);
                clearScopeMark();
              }}
            >
              <option value="">Choose one</option>
              {marketChoices.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.label}
                </option>
              ))}
            </select>
          </>
        ) : null}
        {tradeScopes || trade !== '' ? (
          <>
            <label htmlFor={`${scopeId}-trade`}>Which trade it is for</label>
            <select
              id={`${scopeId}-trade`}
              value={trade}
              aria-invalid={trade === TRADE_TO_CHOOSE || undefined}
              aria-describedby={describedBy(
                scopeProblem && `${scopeId}-problem`,
                options.trades_state !== 'ready' && `${scopeId}-trades-notice`,
              )}
              onChange={(event) => {
                setTrade(event.target.value);
                clearScopeMark();
              }}
            >
              {trade === TRADE_TO_CHOOSE ? (
                <option value={TRADE_TO_CHOOSE}>Choose one</option>
              ) : null}
              <option value="">Every trade</option>
              {trade === '' ||
              trade === TRADE_TO_CHOOSE ||
              options.trades?.some((choice) => choice.id === trade) === true ? null : (
                <option value={trade}>{options.names.get(trade) ?? trade}</option>
              )}
              {(options.trades ?? []).map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.label}
                </option>
              ))}
            </select>
            {options.trades_state === 'ready' ? null : (
              <p className="notice" id={`${scopeId}-trades-notice`} data-testid="trades-notice">
                {TRADES_NOTICE[options.trades_state]}
              </p>
            )}
            <p className="help">
              Where both apply, the version for one trade is used before the one for every trade of
              the same place.
            </p>
          </>
        ) : null}
        {scopeProblem ? (
          <p className="field-error" id={`${scopeId}-problem`}>
            {scope.problem}
          </p>
        ) : null}
        {scopeServer === undefined ? null : (
          <ServerMark id={`${scopeId}-server`} text={scopeServer} />
        )}
        {options.markets_state === 'ready' ? null : (
          <p className="notice" data-testid="markets-notice">
            {MARKETS_NOTICE[options.markets_state]}
          </p>
        )}
      </fieldset>
      <fieldset>
        <legend>Values</legend>
        {names.length === 0 ? <p>This policy has no settings.</p> : null}
        {marked('values') ? (
          <ServerMark id={`${id}-values-server`} text="The server did not accept the values." />
        ) : null}
        {names.map((name) => (
          <ParameterField
            key={name}
            base={base}
            name={name}
            kind={parameters[name] ?? 'string'}
            field={fields[name] ?? EMPTY_FIELD}
            onChange={(field) => {
              setField(name, field);
            }}
            serverMarked={marked('values')}
          />
        ))}
        {names.length === 0 ? null : (
          <Codes items={names.map((name) => ({ name: plainSetting(name), code: name }))} />
        )}
      </fieldset>
      <fieldset>
        <legend>When it is in force (optional)</legend>
        <p className="help">
          Both are times of your computer ({ownZone()}). Leave both empty to take effect when it is
          activated.
        </p>
        <div className="fields">
          <div>
            <label htmlFor={`${id}-from`}>From</label>
            <input
              id={`${id}-from`}
              type="datetime-local"
              value={from}
              aria-invalid={fromProblem || marked('effective_from') ? true : undefined}
              aria-describedby={fromDescribedBy}
              onChange={(event) => {
                setFrom(event.target.value);
              }}
            />
            <TwiceNote value={from} id={`${id}-from-twice`} />
            {!window.ok && window.field === 'effective_from' ? (
              <p className="field-error" id={`${id}-from-problem`}>
                {window.problem}
              </p>
            ) : null}
            {marked('effective_from') ? (
              <ServerMark id={`${id}-from-server`} text="The server did not accept this start." />
            ) : null}
          </div>
          <div>
            <label htmlFor={`${id}-to`}>Until</label>
            <input
              id={`${id}-to`}
              type="datetime-local"
              value={to}
              aria-invalid={toProblem || marked('effective_to') ? true : undefined}
              aria-describedby={toDescribedBy}
              onChange={(event) => {
                setTo(event.target.value);
              }}
            />
            <TwiceNote value={to} id={`${id}-to-twice`} />
            {!window.ok && window.field === 'effective_to' ? (
              <p className="field-error" id={`${id}-to-problem`}>
                {window.problem}
              </p>
            ) : null}
            {marked('effective_to') ? (
              <ServerMark id={`${id}-to-server`} text="The server did not accept this end." />
            ) : null}
          </div>
        </div>
      </fieldset>
    </Command>
  );
}

/** The parameter fields as kept in one draft (JSON of text only); anything else reads as empty. */
function fieldsFrom(json: string, names: readonly string[]): Readonly<Record<string, FieldText>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    parsed = {};
  }
  const kept = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Record<
    string,
    unknown
  >;
  const fields: Record<string, FieldText> = {};
  for (const name of names) {
    const value = kept[name] as Partial<FieldText> | undefined;
    fields[name] = {
      mode: value?.mode === 'unresolved' ? 'unresolved' : 'value',
      text: typeof value?.text === 'string' ? value.text : '',
      decision: typeof value?.decision === 'string' ? value.decision : '',
    };
  }
  return fields;
}

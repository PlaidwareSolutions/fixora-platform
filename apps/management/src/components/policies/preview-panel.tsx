'use client';

import { oncePerPress } from '@fixora/staff-shell';
import type { PolicyPreviewResponse, PreviewPolicyRequest } from '@fixora/api-client';
import { type SyntheticEvent, useState } from 'react';

import { useDraft } from '../../lib/commands/use-draft';
import { previewPolicy } from '../../lib/policies/lifecycle-api';
import { POLICIES_SCOPE } from '../../lib/policies/policies-api';
import { type PolicyRefusal, policyRefusalCopy } from '../../lib/policies/refusals';
import { RefusalNotice } from '../common/refusal-notice';
import { Fold } from '../common/screen';
import type { FormContext } from './version-form';

/**
 * "Simulate" (FIX-MGMT-005 D-7; journey 1; OD-W8-21 A): the outcome a chosen request would get from
 * the version in force, through `previewPolicy` (FIX-RISK-014), which records nothing. It evaluates
 * the version in force only, never a draft (G-RISK-014-1): the screen says so. The subject path is
 * typed as its levels; the context is the JSON object the policy reads (its schema is the policy's
 * own, so the server checks it and names what is wrong). Online only, like every call here.
 */

const SUBJECT_TYPE = /^[a-z][a-z0-9_-]*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const OUTCOME_TEXT: Readonly<Record<PolicyPreviewResponse['outcome'], string>> = Object.freeze({
  allow: 'Allowed',
  deny: 'Refused',
  review: 'Sent to a person for review',
});

export interface PreviewText {
  readonly subjectType: string;
  readonly subjectId: string;
  readonly country: string;
  readonly state: string;
  readonly market: string;
  readonly serviceRegion: string;
  readonly trade: string;
  readonly context: string;
}

export type PreviewParsed =
  | { readonly ok: true; readonly body: PreviewPolicyRequest }
  | { readonly ok: false; readonly field: keyof PreviewText; readonly problem: string };

/** The request body from what was typed, or the first problem; the server checks everything again. */
export function previewOf(text: PreviewText): PreviewParsed {
  const subjectType = text.subjectType.trim();
  if (subjectType.length > 64 || !SUBJECT_TYPE.test(subjectType)) {
    return {
      ok: false,
      field: 'subjectType',
      problem: 'The subject type is lower-case letters, digits, - or _.',
    };
  }
  const subjectId = text.subjectId.trim();
  if (subjectId === '' || subjectId.length > 256) {
    return { ok: false, field: 'subjectId', problem: 'Give the subject identifier.' };
  }
  const levels = {
    country: text.country.trim(),
    state: text.state.trim(),
    market: text.market.trim(),
    service_region: text.serviceRegion.trim(),
  };
  const order = ['country', 'state', 'market', 'service_region'] as const;
  const deepest = order.reduce((at, level, index) => (levels[level] === '' ? at : index), -1);
  const missing = order.slice(0, deepest + 1).find((level) => levels[level] === '');
  if (missing !== undefined) {
    return {
      ok: false,
      field: missing === 'service_region' ? 'serviceRegion' : missing,
      problem: 'Give every level above the deepest one (country, state, market, region).',
    };
  }
  if (levels.market !== '' && !UUID.test(levels.market)) {
    return { ok: false, field: 'market', problem: 'A market is its identifier.' };
  }
  if (levels.service_region !== '' && !UUID.test(levels.service_region)) {
    return { ok: false, field: 'serviceRegion', problem: 'A service region is its identifier.' };
  }
  const trade = text.trade.trim();
  let context: unknown;
  try {
    context = JSON.parse(text.context === '' ? '{}' : text.context);
  } catch {
    return { ok: false, field: 'context', problem: 'The context is not valid JSON.' };
  }
  if (typeof context !== 'object' || context === null || Array.isArray(context)) {
    return { ok: false, field: 'context', problem: 'The context must be a JSON object.' };
  }
  const entries: [string, string][] = order
    .filter((l) => levels[l] !== '')
    .map((l): [string, string] => [l, levels[l]]);
  // trade is its own dimension (ADR-0010 PE-1): no ancestor
  if (trade !== '') entries.push(['trade', trade]);
  const scope: Record<string, string> = Object.fromEntries(entries);
  return { ok: true, body: { subject_type: subjectType, subject_id: subjectId, scope, context } };
}

const FIELDS = [
  ['subjectType', 'Subject type (for example property)'],
  ['subjectId', 'Subject identifier'],
  ['country', 'Country code (optional)'],
  ['state', 'State code (optional)'],
  ['market', 'Market identifier (optional)'],
  ['serviceRegion', 'Service region identifier (optional)'],
  ['trade', 'Trade identifier (optional)'],
] as const;

export function PreviewPanel({
  context: screen,
  policyName,
}: {
  readonly context: FormContext;
  readonly policyName: string;
}) {
  const { deps } = screen;
  const base = `${POLICIES_SCOPE}:preview:${policyName}`;
  const [json, setJson] = useDraft(`${base}:fields`, '{}');
  const [answer, setAnswer] = useState<
    | { readonly ok: true; readonly data: PolicyPreviewResponse }
    | { readonly ok: false; readonly refusal: PolicyRefusal }
    | undefined
  >(undefined);
  const [sending, setSending] = useState(false);
  let kept: Partial<Record<keyof PreviewText, unknown>> = {};
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed === 'object' && parsed !== null) kept = parsed;
  } catch {
    kept = {};
  }
  const field = (name: keyof PreviewText): string =>
    typeof kept[name] === 'string' ? kept[name] : '';
  const text: PreviewText = {
    subjectType: field('subjectType'),
    subjectId: field('subjectId'),
    country: field('country'),
    state: field('state'),
    market: field('market'),
    serviceRegion: field('serviceRegion'),
    trade: field('trade'),
    context: field('context'),
  };
  const set = (name: keyof PreviewText, value: string): void => {
    setJson(JSON.stringify({ ...text, [name]: value }));
  };
  const parsed = previewOf(text);
  const touched = text.subjectType !== '' || text.subjectId !== '';
  const fault = touched && !parsed.ok ? parsed.field : undefined;
  const marks = (name: keyof PreviewText) =>
    fault === name
      ? ({ 'aria-invalid': true, 'aria-describedby': 'preview-problem' } as const)
      : ({} as const);
  // the screen's own reason to hold actions (a stale or running read), as the steps do
  const held = screen.blocked !== undefined;

  const onSubmit = (event: SyntheticEvent): void => {
    event.preventDefault();
    if (!parsed.ok || sending || held) return;
    setSending(true);
    void previewPolicy(deps, policyName, parsed.body).then((result) => {
      setSending(false);
      if (!result.ok && result.refusal.effect === 'second_factor') {
        // as every command does: the second factor replaces the screen
        screen.onBlock(result.refusal);
        return;
      }
      setAnswer(
        result.ok ? { ok: true, data: result.data } : { ok: false, refusal: result.refusal },
      );
    });
  };

  return (
    <Fold id="preview" title="Simulate a request" testId="preview">
      <p className="help" data-testid="preview-scope-note">
        This shows what the version <strong>in force</strong> would answer for one request. It
        records nothing and decides nothing. It cannot evaluate a draft or a version that is not yet
        active: to see a draft&apos;s effect, validate it and read its values.
      </p>
      <form onKeyDown={oncePerPress} onSubmit={onSubmit}>
        <div className="fields">
          {FIELDS.map(([name, label]) => (
            <div key={name}>
              <label htmlFor={`preview-${name}`}>{label}</label>
              <input
                id={`preview-${name}`}
                value={text[name]}
                autoComplete="off"
                spellCheck={false}
                {...marks(name)}
                onChange={(event) => {
                  set(name, event.target.value);
                }}
              />
            </div>
          ))}
        </div>
        <label htmlFor="preview-context">Context the policy reads (a JSON object)</label>
        <textarea
          id="preview-context"
          rows={4}
          value={text.context}
          spellCheck={false}
          {...marks('context')}
          onChange={(event) => {
            set('context', event.target.value);
          }}
        />
        {touched && !parsed.ok ? (
          <p className="field-error" id="preview-problem">
            {parsed.problem}
          </p>
        ) : null}
        <div className="actions">
          <button type="submit" className="secondary" disabled={!parsed.ok || sending || held}>
            {sending ? 'Simulating' : 'Simulate'}
          </button>
        </div>
      </form>
      {answer === undefined ? null : answer.ok ? (
        <section className="notice-box" role="status" data-testid="preview-answer">
          <h3>
            {answer.data.policy_version}:{' '}
            {(OUTCOME_TEXT as Readonly<Record<string, string | undefined>>)[answer.data.outcome] ??
              'An outcome this screen does not know'}
          </h3>
          <p>
            Reason codes:{' '}
            {answer.data.reason_codes.length === 0
              ? 'none'
              : answer.data.reason_codes.map((code) => <code key={code}>{code} </code>)}
          </p>
          <p>Nothing was recorded.</p>
        </section>
      ) : (
        <RefusalNotice
          id={answer.refusal.id}
          copy={policyRefusalCopy(answer.refusal)}
          reference={answer.refusal.reference}
        />
      )}
    </Fold>
  );
}

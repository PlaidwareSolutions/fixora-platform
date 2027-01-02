'use client';

import { CODE_PATTERN } from '../../lib/credentials/bodies';
import { reviseSkills } from '../../lib/credentials/credential-api';
import {
  SKILLS_REVISE_PERMISSION,
  TRADES_READ_PERMISSION,
} from '../../lib/credentials/permissions';
import {
  MAX_SKILLS,
  type SkillChoice,
  planSkills,
  readChanges,
  skillChoices,
  switchSkill,
} from '../../lib/credentials/skills';
import {
  type SkillsData,
  type WorkbenchData,
  useSkills,
} from '../../lib/credentials/use-credential-data';
import { useDraft } from '../../lib/review/use-draft';
import { ShellContext, useShell } from '../../lib/shell-context';
import { CheckedField } from '../checked-field';
import { CredentialNotice } from './credential-notice';
import { Decision, type DecisionContext } from './decision-forms';
import { Fact, Loading } from '../blocks';

/**
 * The skills of a technician in review or later (`reviseTechnicianSkills`, FIX-SUP-006; Part 2,
 * P2-6): a staff power action that replaces the complete set, at the version the set was read at. The
 * list to choose from is `listTradesWithSkills`, so the panel needs both keys. No list of reason codes
 * is approved for it (founder round 34 item 4), so the code is typed and checked for its shape.
 */
const names = (skills: readonly SkillChoice[]): string => skills.map((s) => s.name).join('; ');

function ReviseSkills({
  context,
  technicianId,
  data,
}: {
  readonly context: DecisionContext;
  readonly technicianId: string;
  readonly data: SkillsData;
}) {
  const { deps, scope } = context;
  const [text, setText] = useDraft(`${scope}:skills-changes`);
  const [reason, setReason] = useDraft(`${scope}:skills-reason`);
  const { held, version, trades } = data;
  const changes = readChanges(text);
  const choices = skillChoices(trades, held);
  const plan = planSkills(choices, held, changes);
  const changed = plan.added.length > 0 || plan.removed.length > 0;
  const tooMany = plan.next.length > MAX_SKILLS;
  if (choices.length === 0) {
    return (
      <p className="nothing-yet" data-testid="skills-none">
        There is no skill to choose from. Trades and skills are entered in the Management app.
      </p>
    );
  }
  return (
    <Decision
      key={version}
      context={context}
      id="skills"
      reportAs="revise_skills"
      title="Change the technician’s skills"
      statement={`This replaces the technician’s complete set of skills. ${plan.added.length === 0 ? '' : `Given: ${names(plan.added)}. `}${plan.removed.length === 0 ? '' : `Taken away: ${names(plan.removed)}. `}The technician then holds ${String(plan.next.length)}. The change is recorded with your account and the reason code. It needs a sign-in from the last 15 minutes, and Fixora refuses it if you belong to the company or are the technician.`}
      valid={changed && !tooMany && CODE_PATTERN.test(reason)}
      send={() => reviseSkills(deps, scope, technicianId, version, plan.next, reason)}
      done={() => {
        setText('');
        setReason('');
        return 'The technician’s skills are changed.';
      }}
    >
      <ul className="picks wide" aria-label="Skills">
        {choices.map((choice) => (
          <li key={choice.id}>
            <label>
              <input
                id={`skill-${choice.id}`}
                type="checkbox"
                checked={plan.next.includes(choice.id)}
                onChange={(event) => {
                  setText(switchSkill(changes, held, choice.id, event.target.checked));
                }}
              />{' '}
              {choice.name}
              {choice.retired ? ' (retired: once taken away it cannot be given back)' : ''}
            </label>
          </li>
        ))}
      </ul>
      <details className="support" data-testid="skill-codes">
        <summary>Details for support</summary>
        <dl className="facts">
          {choices.map((choice) =>
            choice.code === null ? null : (
              <Fact key={choice.id} label={choice.name}>
                <code>{choice.code}</code>
              </Fact>
            ),
          )}
        </dl>
      </details>
      {tooMany ? (
        <p className="field-error">A technician holds at most {MAX_SKILLS} skills.</p>
      ) : null}
      <CheckedField
        id="skills-reason"
        label="Reason code for the skills"
        value={reason}
        invalid={reason !== '' && !CODE_PATTERN.test(reason)}
        error="Use capital letters, digits and underscores, starting with a letter, at most 64."
        hint="A short code that says why, for example PILOT_TRADE_ONBOARDING. No free text and no name."
        onChange={setReason}
      />
    </Decision>
  );
}

function Skills({
  context,
  technicianId,
  record,
}: {
  readonly context: DecisionContext;
  readonly technicianId: string;
  readonly record: WorkbenchData;
}) {
  const { state, refresh, busy } = useSkills(technicianId, record);
  const shell = useShell();
  if (state.phase === 'loading') return <Loading>Reading the skills.</Loading>;
  if (state.phase === 'failed') return <CredentialNotice refusal={state.refusal} reads="unsaid" />;
  // a set older than the technician just read is on its way out: no change may start from it
  // (after a failed read none is on its way: the panel is switched off, and nobody waits for it)
  const behind =
    busy || (state.stale === undefined && state.data.version < record.technician.version);
  return (
    <ShellContext.Provider
      value={{
        ...shell,
        staleLists: shell.staleLists === true || state.stale !== undefined,
        readingAgain: shell.readingAgain === true || behind,
      }}
    >
      {state.stale === undefined ? null : <CredentialNotice refusal={state.stale} reads="unsaid" />}
      <ReviseSkills
        context={{
          ...context,
          onRefetch: () => {
            context.onRefetch();
            refresh();
          },
        }}
        technicianId={technicianId}
        data={state.data}
      />
    </ShellContext.Provider>
  );
}

export function SkillsPanel(props: {
  readonly context: DecisionContext;
  readonly technicianId: string;
  readonly record: WorkbenchData;
}) {
  const { permissions = [] } = useShell();
  if (
    !permissions.includes(SKILLS_REVISE_PERMISSION) ||
    !permissions.includes(TRADES_READ_PERMISSION)
  ) {
    return null;
  }
  return (
    <section className="card single" aria-labelledby="skills-section-title" data-section="skills">
      <h2 id="skills-section-title">Skills</h2>
      <Skills {...props} />
    </section>
  );
}

'use client';

import {
  Command as CommonCommand,
  type FormContext as CommonFormContext,
  type Outcome as CommonOutcome,
  applied,
} from '../common/command';
import { useDraft } from '../../lib/commands/use-draft';
import type { ActionReportNames } from '../../lib/commands/use-action';
import { codeProblem, isCode } from '../../lib/trades/codes';
import type { TradeRefusal } from '../../lib/trades/refusals';
import {
  TRADES_SCOPE,
  createSkill,
  createTrade,
  retireSkill,
  retireTrade,
} from '../../lib/trades/trades-api';
import type { Skill, Trade } from '../../lib/trades/use-trades';

/**
 * The trade and skill commands as confirmed forms (FIX-MGMT-003 D-4, D-5). Each is a staff power
 * action: the statement says it needs a sign-in from the last 15 minutes, and a refusal for it
 * opens the sign-in in place, keeping what was typed. A code is confirmed exactly as typed, in full.
 */

/**
 * OD-W8-26 A: section 15 gives examples only; trades get their own closed names on the pattern of
 * `market_configuration_changed` and `market_action`.
 */
export const TRADE_REPORTS: ActionReportNames = Object.freeze({
  ok: 'trade_configuration_changed',
  failed: 'trade_action',
  route: '/manage/trades',
});

export type Outcome = CommonOutcome<TradeRefusal>;
export type FormContext = CommonFormContext<TradeRefusal>;

function Command<T>(props: Omit<Parameters<typeof CommonCommand<T, TradeRefusal>>[0], 'reports'>) {
  return <CommonCommand<T, TradeRefusal> {...props} reports={TRADE_REPORTS} />;
}

const POWER =
  'This is a power action: the server asks for a sign-in from the last 15 minutes, and if yours is older you are asked to sign in again first; what you typed is kept.';

function CodeField({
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
  const problem = codeProblem(value);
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
      <p className="notice" id={`${id}-hint`}>
        Capital letters, digits and underscores, starting with a letter; at most 64 characters.
      </p>
      {problem === undefined ? null : (
        <p className="field-error" id={`${id}-error`}>
          {problem}
        </p>
      )}
    </>
  );
}

/** `createTrade`. */
export function CreateTradeForm({ context }: { readonly context: FormContext }) {
  const [code, setCode, resetCode] = useDraft(`${TRADES_SCOPE}:new-trade-code`);
  return (
    <Command
      context={context}
      id="create-trade"
      reportAs="create_trade"
      title="Create a trade"
      level={2}
      statement={
        <>
          <p>
            This creates the trade <code data-testid="create-trade-code">{code}</code> in this
            environment. A code cannot be corrected or deleted afterwards: a mistyped code can only
            be retired. Check every character.
          </p>
          <p>{POWER}</p>
        </>
      }
      valid={isCode(code)}
      send={() => createTrade(context.deps, code)}
      done={(data, replayed) => {
        resetCode();
        return {
          title: 'The trade was created',
          detail: `${data.trade_code}.${applied(replayed)}`,
        };
      }}
    >
      <CodeField id="create-trade-input" label="New trade code" value={code} onChange={setCode} />
    </Command>
  );
}

/** `createSkill`, under one active trade. */
export function CreateSkillForm({
  context,
  trade,
}: {
  readonly context: FormContext;
  readonly trade: Trade;
}) {
  const id = `create-skill-${trade.id}`;
  const [code, setCode, resetCode] = useDraft(`${TRADES_SCOPE}:new-skill-code:${trade.id}`);
  return (
    <Command
      context={context}
      id={id}
      reportAs="create_skill"
      title={`Add a skill to ${trade.trade_code}`}
      level={3}
      statement={
        <>
          <p>
            This creates the skill <code data-testid={`${id}-code`}>{code}</code> under the trade{' '}
            <code>{trade.trade_code}</code>. A code cannot be corrected or deleted afterwards: a
            mistyped code can only be retired. Check every character.
          </p>
          <p>{POWER}</p>
        </>
      }
      valid={isCode(code)}
      send={() => createSkill(context.deps, trade.id, code)}
      done={(data, replayed) => {
        resetCode();
        return {
          title: 'The skill was created',
          detail: `${data.skill_code} under ${data.trade_code}.${applied(replayed)}`,
        };
      }}
    >
      <CodeField
        id={`${id}-input`}
        label={`New skill code for ${trade.trade_code}`}
        value={code}
        onChange={setCode}
      />
    </Command>
  );
}

function ReasonField({
  id,
  subject,
  value,
  onChange,
}: {
  readonly id: string;
  readonly subject: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <CodeField
      id={id}
      label={`Reason code for retiring ${subject}`}
      value={value}
      onChange={onChange}
    />
  );
}

/** `retireTrade` (FIX-SUP-007, OD-W8-23 A). */
export function RetireTradeForm({
  context,
  trade,
}: {
  readonly context: FormContext;
  readonly trade: Trade;
}) {
  const id = `retire-trade-${trade.id}`;
  const [reason, setReason, resetReason] = useDraft(`${TRADES_SCOPE}:retire-trade:${trade.id}`);
  const active = trade.skills.filter((skill) => skill.retired_at === null).length;
  return (
    <Command
      context={context}
      id={id}
      reportAs="retire_trade"
      title={`Retire the trade ${trade.trade_code}`}
      level={3}
      statement={
        <>
          <p>
            This retires <code>{trade.trade_code}</code> with the reason{' '}
            <code data-testid={`${id}-reason`}>{reason}</code>. It is hidden from new choices and
            refused for new results; every record that holds it keeps it.{' '}
            {active === 0
              ? 'It has no active skill.'
              : `Its ${active === 1 ? 'active skill is' : `${String(active)} active skills are`} retired with it: no technician can be given ${active === 1 ? 'it' : 'them'} afterwards.`}{' '}
            A retired code cannot be brought back, renamed or deleted.
          </p>
          <p>{POWER}</p>
        </>
      }
      valid={isCode(reason)}
      send={() => retireTrade(context.deps, trade.id, reason)}
      done={(data, replayed) => {
        resetReason();
        return {
          title: 'The trade was retired',
          detail: `${data.trade_code}.${applied(replayed)}`,
        };
      }}
    >
      <ReasonField
        id={`${id}-input`}
        subject={trade.trade_code}
        value={reason}
        onChange={setReason}
      />
    </Command>
  );
}

/** `retireSkill` (FIX-SUP-007, OD-W8-23 A). */
export function RetireSkillForm({
  context,
  trade,
  skill,
}: {
  readonly context: FormContext;
  readonly trade: Trade;
  readonly skill: Skill;
}) {
  const id = `retire-skill-${skill.id}`;
  const [reason, setReason, resetReason] = useDraft(`${TRADES_SCOPE}:retire-skill:${skill.id}`);
  return (
    <Command
      context={context}
      id={id}
      reportAs="retire_skill"
      title={`Retire the skill ${skill.skill_code} of ${trade.trade_code}`}
      level={3}
      statement={
        <>
          <p>
            This retires <code>{skill.skill_code}</code> of <code>{trade.trade_code}</code> with the
            reason <code data-testid={`${id}-reason`}>{reason}</code>. It is refused as a new choice
            for a technician; every technician who holds it keeps it. A retired code cannot be
            brought back, renamed or deleted.
          </p>
          <p>{POWER}</p>
        </>
      }
      valid={isCode(reason)}
      send={() => retireSkill(context.deps, skill.id, reason)}
      done={(data, replayed) => {
        resetReason();
        return {
          title: 'The skill was retired',
          detail: `${data.skill_code} of ${data.trade_code}.${applied(replayed)}`,
        };
      }}
    >
      <ReasonField
        id={`${id}-input`}
        subject={`${skill.skill_code} of ${trade.trade_code}`}
        value={reason}
        onChange={setReason}
      />
    </Command>
  );
}

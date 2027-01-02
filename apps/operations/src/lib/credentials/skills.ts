import type { TradeResponse } from '@fixora/api-client';

import { readableCode } from '../words';
import { UUID } from './bodies';

/**
 * The choice of a technician's skills (FIX-OPSW-007 Part 2, P2-6). The server replaces the complete
 * set, so what the person changed is kept as changes (`+id`, `-id`) against the set the server last
 * returned: when someone else changed the set meanwhile, the new set is read, the same changes are
 * laid over it, and nothing of theirs is taken back unseen.
 */

/** Supply's bound on a list of identifiers (`MAX_LIST_ITEMS`). */
export const MAX_SKILLS = 200;

export interface SkillChanges {
  readonly add: ReadonlySet<string>;
  readonly remove: ReadonlySet<string>;
}

export function readChanges(text: string): SkillChanges {
  const add = new Set<string>();
  const remove = new Set<string>();
  for (const entry of text.split(' ')) {
    const id = entry.slice(1);
    if (!UUID.test(id)) continue;
    if (entry.startsWith('+')) add.add(id);
    else if (entry.startsWith('-')) remove.add(id);
  }
  return { add, remove };
}

/** The changes with one skill switched on or off, against the held set. */
export function switchSkill(
  changes: SkillChanges,
  held: readonly string[],
  id: string,
  on: boolean,
): string {
  const add = new Set(changes.add);
  const remove = new Set(changes.remove);
  add.delete(id);
  remove.delete(id);
  if (on && !held.includes(id)) add.add(id);
  if (!on && held.includes(id)) remove.add(id);
  return [...[...add].map((s) => `+${s}`), ...[...remove].map((s) => `-${s}`)].join(' ');
}

export interface SkillChoice {
  readonly id: string;
  /** In words: the trade, then the skill. */
  readonly name: string;
  /** The same as the system names it, for support; null for a skill that is not in the list. */
  readonly code: string | null;
  readonly retired: boolean;
}

/** Every skill that may be ticked: the active ones, and a retired or unlisted one only while held. */
export function skillChoices(
  trades: readonly TradeResponse[],
  held: readonly string[],
): readonly SkillChoice[] {
  const listed = trades.flatMap((trade) =>
    trade.skills.map((skill) => ({
      id: skill.id,
      name: `${readableCode(trade.trade_code)}: ${readableCode(skill.skill_code)}`,
      code: `${trade.trade_code}: ${skill.skill_code}`,
      retired: skill.retired_at !== null || trade.retired_at !== null,
    })),
  );
  const known = new Set(listed.map((choice) => choice.id));
  return [
    ...listed.filter((choice) => !choice.retired || held.includes(choice.id)),
    ...held
      .filter((id) => !known.has(id))
      .map((id) => ({
        id,
        name: `Skill ${id.slice(0, 8)}, not in the list`,
        code: null,
        retired: true,
      })),
  ];
}

export interface SkillPlan {
  /** The complete set to send. */
  readonly next: readonly string[];
  readonly added: readonly SkillChoice[];
  readonly removed: readonly SkillChoice[];
}

/** The complete set after the changes; a change to a skill that cannot be chosen now is dropped. */
export function planSkills(
  choices: readonly SkillChoice[],
  held: readonly string[],
  changes: SkillChanges,
): SkillPlan {
  const added = choices.filter((c) => changes.add.has(c.id) && !held.includes(c.id));
  const removed = choices.filter((c) => changes.remove.has(c.id) && held.includes(c.id));
  const gone = new Set(removed.map((c) => c.id));
  return {
    next: [...held.filter((id) => !gone.has(id)), ...added.map((c) => c.id)],
    added,
    removed,
  };
}

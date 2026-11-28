/**
 * What the preference screen reads of Customer & Identity (FIX-HO-017 Part 2, plan D-19): field
 * allowlists over `CommunicationPreferencesResponse.choices` and `CommunicationPreferenceResponse`.
 * The choices are the server's statement of what the person may set (G-HO-017-1 option A): which
 * channels are switched on, which topics, the value and whether switching on is possible now. Nothing
 * here holds a channel or topic list, and nothing is computed. A choice that cannot be read whole,
 * or two choices for one channel and topic, make the whole list unreadable: a choice is never
 * dropped or merged silently. `preferences` (the stored rows) is not read.
 */

type Raw = Record<string, unknown>;
/** The `0006` key grammar the server's tokens follow; anything else is not a token this app shows. */
const TOKEN = /^[a-z][a-z0-9_]{0,63}$/;
const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (from: Raw, key: string): unknown => (Object.hasOwn(from, key) ? from[key] : undefined);
const isToken = (value: unknown): value is string => typeof value === 'string' && TOKEN.test(value);

export interface Choice {
  readonly channel: string;
  readonly topic: string;
  /** The stored value; false when never set (the server's statement). */
  readonly enabled: boolean;
  /** Whether the server would accept switching it on now. */
  readonly canEnable: boolean;
}

export type ParsedChoices =
  | { readonly kind: 'choices'; readonly choices: readonly Choice[] }
  | { readonly kind: 'unreadable' };

const UNREADABLE: ParsedChoices = Object.freeze({ kind: 'unreadable' });

function readChoice(raw: unknown): Choice | undefined {
  if (!isRecord(raw)) return undefined;
  const channel = own(raw, 'channel');
  const topic = own(raw, 'topic');
  const enabled = own(raw, 'enabled');
  const canEnable = own(raw, 'can_enable');
  if (!isToken(channel) || !isToken(topic)) return undefined;
  if (typeof enabled !== 'boolean' || typeof canEnable !== 'boolean') return undefined;
  return Object.freeze({ channel, topic, enabled, canEnable });
}

export const choiceKey = (choice: { readonly channel: string; readonly topic: string }): string =>
  `${choice.channel}:${choice.topic}`;

/** The choices in the server's order, or unreadable. */
export function parseChoices(data: unknown): ParsedChoices {
  if (!isRecord(data)) return UNREADABLE;
  const raw = own(data, 'choices');
  if (!Array.isArray(raw)) return UNREADABLE;
  const choices: Choice[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const choice = readChoice(item);
    if (choice === undefined) return UNREADABLE;
    const key = choiceKey(choice);
    if (seen.has(key)) return UNREADABLE;
    seen.add(key);
    choices.push(choice);
  }
  return Object.freeze({ kind: 'choices', choices: Object.freeze(choices) });
}

/** The server's answer to one change: `{ channel, topic, enabled }` naming the choice sent, or undefined. */
export interface ChangeAnswer {
  readonly channel: string;
  readonly topic: string;
  readonly enabled: boolean;
}

export function parseChangeAnswer(
  data: unknown,
  sent: { readonly channel: string; readonly topic: string },
): ChangeAnswer | undefined {
  if (!isRecord(data)) return undefined;
  const channel = own(data, 'channel');
  const topic = own(data, 'topic');
  const enabled = own(data, 'enabled');
  if (channel !== sent.channel || topic !== sent.topic || typeof enabled !== 'boolean') {
    return undefined;
  }
  return Object.freeze({ channel, topic, enabled });
}

/** The choices grouped by channel, channels and topics in the server's order (presentation only). */
export function byChannel(
  choices: readonly Choice[],
): readonly { readonly channel: string; readonly choices: readonly Choice[] }[] {
  const groups: { channel: string; choices: Choice[] }[] = [];
  for (const choice of choices) {
    const group = groups.find((g) => g.channel === choice.channel);
    if (group === undefined) groups.push({ channel: choice.channel, choices: [choice] });
    else group.choices.push(choice);
  }
  return groups;
}

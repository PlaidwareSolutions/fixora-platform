/** Contract-shaped fixtures of the preference read and update (FIX-HO-017 Part 2); `read.test.ts` holds them to the published schemas. */
export const C = '99999999-9999-4999-8999-999999999999';

export function wireChoice(
  topic: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return { channel: 'in_app', topic, enabled: false, can_enable: true, ...over };
}

/** The read as the server answers it today for a person without the marketing consent. */
export function choicesAnswer(
  choices: readonly Record<string, unknown>[] = [
    wireChoice('account_notices'),
    wireChoice('marketing', { can_enable: false }),
    wireChoice('service_updates'),
  ],
  preferences: readonly Record<string, unknown>[] = [],
): Record<string, unknown> {
  return { preferences, choices };
}

export function changeAnswer(topic: string, enabled: boolean, channel = 'in_app') {
  return { channel, topic, enabled };
}

import { describe, expect, it } from 'vitest';

import { schema, validate } from '../property-dashboard/contract-schema.test-support';
import { changeAnswer, choicesAnswer, wireChoice } from './fixtures.test-support';
import { byChannel, parseChangeAnswer, parseChoices } from './read';

const choicesOf = (raw: unknown) => {
  const parsed = parseChoices(raw);
  if (parsed.kind !== 'choices') throw new Error('unreadable');
  return parsed.choices;
};

describe('FIX-HO-017 Part 2 D-19: what the preference screen reads', () => {
  it('the fixtures are the published contract', () => {
    expect(validate(schema('CommunicationPreferencesResponse'), choicesAnswer())).toEqual([]);
    expect(
      validate(schema('CommunicationPreferenceResponse'), changeAnswer('marketing', true)),
    ).toEqual([]);
  });

  it('copies exactly channel, topic, enabled and can_enable, in the server order', () => {
    const choices = choicesOf(
      choicesAnswer([
        wireChoice('service_updates', { enabled: true, extra: 'x' }),
        wireChoice('account_notices'),
      ]),
    );
    expect(choices).toEqual([
      { channel: 'in_app', topic: 'service_updates', enabled: true, canEnable: true },
      { channel: 'in_app', topic: 'account_notices', enabled: false, canEnable: true },
    ]);
  });

  it('AC-3: only the choices are read, never the stored rows: an email row shows nothing', () => {
    const choices = choicesOf(
      choicesAnswer(
        [wireChoice('service_updates')],
        [{ channel: 'email', topic: 'service_updates', enabled: true }],
      ),
    );
    expect(choices.map((c) => c.channel)).toEqual(['in_app']);
  });

  it('renders whatever the server lists: no client list adds or drops a choice', () => {
    expect(choicesOf(choicesAnswer([]))).toEqual([]);
    const other = choicesOf(choicesAnswer([wireChoice('new_topic', { channel: 'new_channel' })]));
    expect(other).toEqual([
      { channel: 'new_channel', topic: 'new_topic', enabled: false, canEnable: true },
    ]);
  });

  it('a choice it cannot read whole, or a repeated choice, makes the whole list unreadable', () => {
    const bad = [
      undefined,
      null,
      {},
      { choices: null },
      { choices: [{ ...wireChoice('marketing'), can_enable: 'yes' }] },
      { choices: [{ ...wireChoice('marketing'), enabled: undefined }] },
      { choices: [{ channel: 'in_app', topic: 'marketing', enabled: false }] },
      { choices: [wireChoice('Marketing')] },
      { choices: [wireChoice('marketing', { channel: '' })] },
      { choices: [wireChoice('marketing'), 'x'] },
      { choices: [wireChoice('marketing'), wireChoice('marketing', { enabled: true })] },
    ];
    for (const raw of bad)
      expect(parseChoices(raw), JSON.stringify(raw)).toEqual({ kind: 'unreadable' });
  });

  it('an update answer counts only when it names the choice sent', () => {
    const sent = { channel: 'in_app', topic: 'service_updates' };
    expect(parseChangeAnswer(changeAnswer('service_updates', false), sent)).toEqual({
      channel: 'in_app',
      topic: 'service_updates',
      enabled: false,
    });
    expect(parseChangeAnswer(changeAnswer('marketing', false), sent)).toBeUndefined();
    expect(
      parseChangeAnswer(changeAnswer('service_updates', false, 'email'), sent),
    ).toBeUndefined();
    expect(parseChangeAnswer({ ...sent, enabled: 'false' }, sent)).toBeUndefined();
    expect(parseChangeAnswer(null, sent)).toBeUndefined();
  });

  it('groups by channel in the server order without reordering topics', () => {
    const groups = byChannel(
      choicesOf(
        choicesAnswer([
          wireChoice('b', { channel: 'x' }),
          wireChoice('a', { channel: 'y' }),
          wireChoice('a', { channel: 'x' }),
        ]),
      ),
    );
    expect(groups.map((g) => [g.channel, g.choices.map((c) => c.topic)])).toEqual([
      ['x', ['b', 'a']],
      ['y', ['a']],
    ]);
  });
});

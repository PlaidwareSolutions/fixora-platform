import { describe, expect, it } from 'vitest';

import { choicesAnswer, wireChoice } from '../preferences/fixtures.test-support';
import { parseChoices } from '../preferences/read';
import { serviceUpdatesOff } from './service-updates';

const off = (...choices: Record<string, unknown>[]) =>
  serviceUpdatesOff(parseChoices(choicesAnswer(choices)));

describe('the empty inbox: whether the server says "Service updates" is off', () => {
  it('is off when the server offers it and no channel has it on', () => {
    expect(off(wireChoice('service_updates'))).toBe(true);
    expect(off(wireChoice('service_updates', { can_enable: false }))).toBe(true);
  });

  it('is not off when any channel has it on, whatever the other topics say', () => {
    expect(off(wireChoice('service_updates', { enabled: true }), wireChoice('marketing'))).toBe(
      false,
    );
    expect(
      off(
        wireChoice('service_updates'),
        wireChoice('service_updates', { channel: 'other', enabled: true }),
      ),
    ).toBe(false);
  });

  it('says nothing when the choice is not offered or the answer cannot be read', () => {
    expect(off(wireChoice('marketing'))).toBe(false);
    expect(off()).toBe(false);
    expect(serviceUpdatesOff(parseChoices({ choices: 'x' }))).toBe(false);
  });
});

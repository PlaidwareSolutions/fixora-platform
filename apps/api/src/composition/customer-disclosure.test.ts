import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { composeCustomerDisclosure, createServiceAddressAdapter } from './customer-disclosure.js';

const home = (answer: () => Promise<{ readonly address: string | null }>) => {
  const asked: string[] = [];
  return {
    asked,
    getServiceAddressForTechnician: (propertyId: string) => {
      asked.push(propertyId);
      return answer();
    },
  };
};

describe('OD-W4-09: the address port over Home Intelligence', () => {
  test('the switch off composes no port, on composes it', () => {
    const source = home(() => Promise.resolve({ address: 'a line' }));
    expect(composeCustomerDisclosure(false, source)).toEqual({});
    expect(Object.keys(composeCustomerDisclosure(true, source))).toEqual(['serviceAddresses']);
    expect(source.asked).toEqual([]);
  });

  test('the bootstrap composes it once, with the setting and nothing in its place', () => {
    const bootstrap = readFileSync(new URL('../bootstrap.ts', import.meta.url), 'utf8');
    const calls = [...bootstrap.matchAll(/composeCustomerDisclosure\(\s*([^,]*?)\s*,/g)];
    expect(calls.map((call) => call[1])).toEqual(['settings.technicianCustomerDisclosure']);
    // the port has no other way in, and nothing else in the bootstrap touches the setting
    expect(bootstrap.match(/technicianCustomerDisclosure/g)).toHaveLength(1);
    expect(bootstrap).not.toMatch(/serviceAddresses|createServiceAddressAdapter/);
  });

  test('it answers the line, or null for a home without one', async () => {
    const source = home(() => Promise.resolve({ address: 'a line' }));
    expect(await createServiceAddressAdapter(source).addressOf('home-1')).toBe('a line');
    expect(source.asked).toEqual(['home-1']);
    const none = home(() => Promise.resolve({ address: null }));
    expect(await createServiceAddressAdapter(none).addressOf('home-1')).toBeNull();
  });

  test('an unknown or archived home is "none"; every other failure rejects, never "none"', async () => {
    const gone = home(() =>
      Promise.reject(Object.assign(new Error('gone'), { code: 'HOME_PROPERTY_NOT_FOUND' })),
    );
    expect(await createServiceAddressAdapter(gone).addressOf('home-1')).toBeNull();
    const down = home(() => Promise.reject(new Error('no answer')));
    await expect(createServiceAddressAdapter(down).addressOf('home-1')).rejects.toThrow(
      'no answer',
    );
  });
});

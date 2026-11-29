import dns from 'node:dns';
import { lookup as promisesLookup } from 'node:dns/promises';
import net from 'node:net';

import { describe, expect, test } from 'vitest';

import { systemResolver } from '../transport/resolver.js';
import { NetworkRefusedInTests } from './no-network.js';

/** FIX-ECO-006 plan D-15: the guard every test of this package runs under. */
describe('the no-network guard', () => {
  test('refuses every DNS lookup of a name, including the system resolver of the transport', async () => {
    expect(() => {
      dns.lookup('example.com', () => undefined);
    }).toThrow(NetworkRefusedInTests);
    expect(() => promisesLookup('example.com')).toThrow(NetworkRefusedInTests);
    await expect(systemResolver('hooks.partner.co')).rejects.toThrow(NetworkRefusedInTests);
  });

  test('refuses a connection to any address that is not loopback', () => {
    expect(() => net.connect({ host: '93.184.216.34', port: 443 })).toThrow(NetworkRefusedInTests);
    expect(() => net.connect(443, '8.8.8.8')).toThrow(NetworkRefusedInTests);
  });
});

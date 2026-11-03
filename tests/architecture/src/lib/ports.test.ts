import { describe, expect, test } from 'vitest';

import { PortsBlockError, readDeclaredPorts } from './ports.js';

describe('readDeclaredPorts (FIX-HOME-006 D9)', () => {
  test('reads the block form of the manifests, ignoring comments and the keys around it', () => {
    const text = [
      'domain: home-intelligence',
      'sync_dependencies:',
      '  - Something.',
      '# a comment',
      'ports:',
      '  - port: WaitlistConsent # why',
      '    provider: customer-identity',
      "    operation: 'GetEffectiveConsent'",
      '    kind: query',
      'allowed_dependencies:',
      '  - own-internals',
      '',
    ].join('\n');
    expect(readDeclaredPorts(text)).toEqual([
      {
        port: 'WaitlistConsent',
        provider: 'customer-identity',
        operation: 'GetEffectiveConsent',
        kind: 'query',
      },
    ]);
  });

  test('no ports key, or an explicit empty list, is no port', () => {
    expect(readDeclaredPorts('domain: x\n')).toEqual([]);
    expect(readDeclaredPorts('domain: x\nports: []\n')).toEqual([]);
  });

  test('anything else fails closed', () => {
    for (const text of [
      'ports: [{port: A}]\n',
      'ports:\n  - port: A\n    provider: b\n    operation: C\n',
      'ports:\n  - port: A\n    provider: b\n    operation: C\n    kind: query\n    note: x\n',
      'ports:\n  - port: A\n    port: B\n    provider: b\n    operation: C\n    kind: query\n',
      'ports:\n  - port: "A"\n    provider: b\n    operation: C\n    kind: query\n',
      'ports:\n   - port: A\n',
    ]) {
      expect(() => readDeclaredPorts(text), text).toThrow(PortsBlockError);
    }
  });
});

import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { integrationsVendorNeutralRule, rawNetworkImportRule } from './integrations.js';

const roots: string[] = [];
const pkg = (name: string) =>
  JSON.stringify({ name, version: '0.0.0', private: true, type: 'module' });
const scanOf = (files: Record<string, string>) => {
  const root = makeFixture({
    'platform/integrations/package.json': pkg('@fixora/platform-integrations'),
    'domains/ecosystem/package.json': pkg('@fixora/domain-ecosystem'),
    ...files,
  });
  roots.push(root);
  return scanWorkspace(root);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('ARCH_INTEGRATIONS_PORT_VENDOR_NEUTRAL (FIX-ECO-006 plan D-14)', () => {
  test('a third-party import in the integrations package fails; built-ins and vitest in a test pass', () => {
    const scan = scanOf({
      'platform/integrations/src/a.ts': "import got from 'got';\nexport const g = got;\n",
      'platform/integrations/src/b.ts':
        "import { Agent } from 'undici';\nexport const u = Agent;\n",
      'platform/integrations/src/c.ts':
        "import { createHmac } from 'node:crypto';\nexport const c = createHmac;\n",
      'platform/integrations/src/c.test.ts':
        "import { test } from 'vitest';\nexport const t = test;\n",
    });
    expect(scan.failures).toEqual([]);
    const found = integrationsVendorNeutralRule(scan);
    expect(found.map((v) => v.path)).toEqual([
      'platform/integrations/src/a.ts',
      'platform/integrations/src/b.ts',
    ]);
    expect(found[0]?.code).toBe('ARCH_INTEGRATIONS_PORT_VENDOR_NEUTRAL');
  });
});

describe('ARCH_RAW_NETWORK_IMPORT (FIX-ECO-006 plan D-14)', () => {
  test('a domain importing a network built-in fails, in every spelling', () => {
    const scan = scanOf({
      'domains/ecosystem/src/a.ts': "import https from 'node:https';\nexport const a = https;\n",
      'domains/ecosystem/src/b.ts':
        "import { lookup } from 'dns/promises';\nexport const b = lookup;\n",
      'domains/ecosystem/src/c.ts': "import type { Socket } from 'net';\nexport type C = Socket;\n",
      'domains/ecosystem/src/d.ts':
        "import { createHash } from 'node:crypto';\nexport const d = createHash;\n",
    });
    const found = rawNetworkImportRule(scan);
    expect(found.map((v) => v.path)).toEqual([
      'domains/ecosystem/src/a.ts',
      'domains/ecosystem/src/b.ts',
      'domains/ecosystem/src/c.ts',
    ]);
    expect(found[0]?.code).toBe('ARCH_RAW_NETWORK_IMPORT');
  });

  test('inside platform/integrations only the requester and the resolver may; tests and test-support may', () => {
    const scan = scanOf({
      'platform/integrations/src/transport/requester.ts':
        "import { request } from 'node:https';\nexport const r = request;\n",
      'platform/integrations/src/transport/resolver.ts':
        "import { lookup } from 'node:dns/promises';\nexport const l = lookup;\n",
      'platform/integrations/src/transport/transport.ts':
        "import { connect } from 'node:tls';\nexport const t = connect;\n",
      'platform/integrations/src/transport/requester.test.ts':
        "import { createServer } from 'node:net';\nexport const s = createServer;\n",
      'platform/integrations/src/test-support/no-network.ts':
        "import net from 'node:net';\nexport const n = net;\n",
      'platform/other/package.json': pkg('@fixora/platform-other'),
      'platform/other/src/x.ts': "import http from 'node:http';\nexport const h = http;\n",
    });
    expect(rawNetworkImportRule(scan).map((v) => v.path)).toEqual([
      'platform/integrations/src/transport/transport.ts',
    ]);
  });
});

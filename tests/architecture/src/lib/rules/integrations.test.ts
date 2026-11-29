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

  test('global clients and loaders that need no import are refused in the governed paths (review R-4)', () => {
    const scan = scanOf({
      'domains/ecosystem/src/a.ts': "export const a = () => fetch('https://x.co');\n",
      'domains/ecosystem/src/b.ts': "export const b = () => new WebSocket('wss://x.co');\n",
      'domains/ecosystem/src/c.ts': "export const c = () => new EventSource('https://x.co');\n",
      'domains/ecosystem/src/d.ts': 'export const d = () => new XMLHttpRequest();\n',
      'domains/ecosystem/src/e.ts':
        "import { createRequire } from 'node:module';\nexport const e = createRequire;\n",
      'domains/ecosystem/src/f.ts':
        "export const f = () => process.getBuiltinModule('node:https');\n",
      'domains/ecosystem/src/g.ts': "export const g = () => globalThis.fetch('https://x.co');\n",
      'domains/ecosystem/src/h.ts': "export const h = () => globalThis['fetch']('https://x.co');\n",
      'platform/integrations/src/transport/transport.ts':
        "export const t = () => fetch('https://x.co');\n",
    });
    expect(scan.failures).toEqual([]);
    const paths = [...new Set(rawNetworkImportRule(scan).map((v) => v.path))].sort();
    expect(paths).toEqual([
      'domains/ecosystem/src/a.ts',
      'domains/ecosystem/src/b.ts',
      'domains/ecosystem/src/c.ts',
      'domains/ecosystem/src/d.ts',
      'domains/ecosystem/src/e.ts',
      'domains/ecosystem/src/f.ts',
      'domains/ecosystem/src/g.ts',
      'domains/ecosystem/src/h.ts',
      'platform/integrations/src/transport/transport.ts',
    ]);
  });

  test('a member or key that only shares a name, a test file, and ungoverned packages pass', () => {
    const scan = scanOf({
      'domains/ecosystem/src/a.ts':
        'export interface Port { fetch(): void }\nexport const o = { fetch: 1 };\nexport const p = (port: { fetch(): void }) => port.fetch();\nexport interface HomeEventSource { id: string }\n',
      'domains/ecosystem/src/a.test.ts': "export const t = () => fetch('http://127.0.0.1');\n",
      'platform/integrations/src/transport/requester.ts':
        "export const r = () => fetch('https://x.co');\n",
      'apps/ai-worker/package.json': pkg('@fixora/ai-worker'),
      'apps/ai-worker/src/anthropic.ts':
        "export const a = () => fetch('https://api.example.co');\n",
    });
    expect(rawNetworkImportRule(scan)).toEqual([]);
  });
});

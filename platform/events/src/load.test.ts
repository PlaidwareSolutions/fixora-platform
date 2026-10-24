import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';

import { EventContractsError } from './errors.js';
import { eventContractPaths, loadEventContracts } from './load.js';
import { makeRepositoryFixture, removeRepositoryFixture } from './test-support/fixtures.js';

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) removeRepositoryFixture(root);
});

function fixture(mutate?: (root: string) => void): string {
  const root = makeRepositoryFixture();
  roots.push(root);
  mutate?.(root);
  return root;
}

async function findingsOf(root: string): Promise<string[]> {
  try {
    await loadEventContracts(eventContractPaths(root));
    return [];
  } catch (error) {
    if (!(error instanceof EventContractsError)) throw error;
    return error.findings.map((finding) => `${finding.code} ${finding.path}`);
  }
}

describe('loadEventContracts', () => {
  test('loads an on-disk repository fixture into frozen contracts', async () => {
    const contracts = await loadEventContracts(eventContractPaths(fixture()));
    expect(contracts.summary).toEqual({ cataloged: 2, registered: 1, pending: 1 });
    expect(Object.isFrozen(contracts)).toBe(true);
  });

  test('the standard paths', () => {
    const paths = eventContractPaths('/repo');
    expect(paths.contractsRoot.replaceAll('\\', '/')).toMatch(/\/repo\/contracts\/events$/);
    expect(paths.catalogPath.replaceAll('\\', '/')).toMatch(
      /\/repo\/docs\/05-platform\/canonical-event-registry\.yaml$/,
    );
    expect(paths.domainsRoot.replaceAll('\\', '/')).toMatch(/\/repo\/domains$/);
  });

  test('missing inputs are EVT_INPUT_UNREADABLE; nothing is partly usable', async () => {
    const root = fixture((dir) => {
      rmSync(join(dir, 'contracts/events/registry.yaml'));
      rmSync(join(dir, 'docs'), { recursive: true });
    });
    expect(await findingsOf(root)).toEqual([
      'EVT_INPUT_UNREADABLE docs/05-platform/canonical-event-registry.yaml',
      'EVT_INPUT_UNREADABLE contracts/events/registry.yaml',
    ]);
    const noContracts = fixture((dir) => {
      rmSync(join(dir, 'contracts'), { recursive: true });
    });
    expect(await findingsOf(noContracts)).toContain('EVT_INPUT_UNREADABLE contracts/events');
    const noDomains = fixture((dir) => {
      rmSync(join(dir, 'domains'), { recursive: true });
    });
    expect(await findingsOf(noDomains)).toContain('EVT_INPUT_UNREADABLE domains');
  });

  test('a YAML subset violation or invalid JSON is reported with its file', async () => {
    const root = fixture((dir) => {
      writeFileSync(join(dir, 'contracts/events/registry.yaml'), 'version: 1\nevents: [x]\n');
    });
    expect(await findingsOf(root)).toEqual(['EVT_REGISTRY_INVALID contracts/events/registry.yaml']);
    const schema = fixture((dir) => {
      writeFileSync(join(dir, 'contracts/events/fixture/thing_happened.v1.schema.json'), '{');
    });
    expect(await findingsOf(schema)).toEqual([
      'EVT_SCHEMA_INVALID contracts/events/fixture/thing_happened.v1.schema.json',
    ]);
  });

  test('an owner whose domain directory has no manifest is rejected by the catalog check', async () => {
    const root = fixture((dir) => {
      rmSync(join(dir, 'domains/fixture/manifest.yaml'));
    });
    expect(await findingsOf(root)).toContain(
      'EVT_CATALOG_INVALID docs/05-platform/canonical-event-registry.yaml#/events/0',
    );
  });

  test('a symbolic link below the contracts root is refused, never followed outside it', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'fixora-events-outside-'));
    roots.push(outside);
    mkdirSync(join(outside, 'payloads'));
    writeFileSync(join(outside, 'payloads', 'outside.v1.schema.json'), '{}');
    const root = fixture((dir) => {
      // A directory junction needs no privilege on Windows and is a symbolic link elsewhere.
      symlinkSync(join(outside, 'payloads'), join(dir, 'contracts/events/linked'), 'junction');
    });
    expect(await findingsOf(root)).toEqual(['EVT_SCHEMA_INVALID contracts/events/linked']);
  });
});

/**
 * Linked inputs are refused before they are opened (FIX-EVT-001, plan section 1.13.5, founder
 * decision D4). Creating a file symbolic link needs a privilege on Windows, so `lstat` and `open`
 * are wrapped: a path in `probe.linked` reports as a symbolic link, a path in `probe.swapped` is a
 * regular file at `lstat` time but opens another file (a link swapped in after the check), and
 * every open is recorded. Each refused file holds a synthetic marker that must never be opened,
 * parsed or echoed in a finding, an error message or CLI output.
 */
import { writeFileSync } from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { runCli } from './cli.js';
import { EventContractsError } from './errors.js';
import { eventContractPaths, loadEventContracts } from './load.js';
import { makeRepositoryFixture, removeRepositoryFixture } from './test-support/fixtures.js';

const probe = vi.hoisted(() => ({
  linked: new Set<string>(),
  swapped: new Map<string, string>(),
  opened: [] as string[],
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  const nodePath = await import('node:path');
  const key = (path: unknown): string => nodePath.resolve(String(path));
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const stats = await actual.lstat(...args);
      if (!probe.linked.has(key(args[0]))) return stats;
      return Object.assign(Object.create(stats) as typeof stats, {
        isSymbolicLink: () => true,
        isFile: () => false,
      });
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = key(args[0]);
      probe.opened.push(path);
      const replacement = probe.swapped.get(path);
      return replacement === undefined
        ? actual.open(...args)
        : actual.open(replacement, args[1], args[2]);
    },
  };
});

const MARKER = 'SECRET-MARKER-c41a';
/** Content that would produce a parse diagnostic quoting the marker if it were ever read. */
const LINKED_CONTENT: Readonly<Record<string, string>> = {
  'registry.yaml': `${MARKER}: [${MARKER}]\n${MARKER} ${MARKER}\n`,
  'registry.schema.json': `{"${MARKER}": ${MARKER}`,
  'envelope.v1.schema.json': `{"${MARKER}": ${MARKER}`,
};

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) removeRepositoryFixture(root);
});
beforeEach(() => {
  probe.linked.clear();
  probe.swapped.clear();
  probe.opened.length = 0;
});

function fixture(): string {
  const root = makeRepositoryFixture();
  roots.push(root);
  return root;
}

async function loadError(root: string): Promise<EventContractsError> {
  try {
    await loadEventContracts(eventContractPaths(root));
  } catch (error) {
    if (error instanceof EventContractsError) return error;
    throw error;
  }
  throw new Error('expected EventContractsError');
}

async function cliOutput(root: string, json: boolean): Promise<{ code: number; text: string }> {
  const lines: string[] = [];
  const io = {
    stdout: (line: string) => lines.push(line),
    stderr: (line: string) => lines.push(line),
  };
  const code = await runCli(['validate', '--root', root, ...(json ? ['--json'] : [])], io);
  return { code, text: lines.join('\n') };
}

describe('linked root contract files are refused before they are read', () => {
  test.each(Object.keys(LINKED_CONTENT))('a linked %s', async (file) => {
    const root = fixture();
    const absolute = resolve(join(root, 'contracts/events', file));
    writeFileSync(absolute, LINKED_CONTENT[file] ?? '');
    probe.linked.add(absolute);

    const error = await loadError(root);
    expect(error.findings.map((finding) => `${finding.code} ${finding.path}`)).toEqual([
      `EVT_SCHEMA_INVALID contracts/events/${file}`,
    ]);
    expect(error.findings[0]?.message).toMatch(/symbolic links are not followed/);
    expect(probe.opened).not.toContain(absolute);
    expect(error.message).not.toContain(MARKER);
    expect(JSON.stringify(error.findings)).not.toContain(MARKER);

    for (const json of [false, true]) {
      const output = await cliOutput(root, json);
      expect(output.code).toBe(1);
      expect(output.text).toContain(`contracts/events/${file}`);
      expect(output.text).not.toContain(MARKER);
    }
    expect(probe.opened).not.toContain(absolute);
  });

  test('a linked documentation catalog is refused before it is read', async () => {
    const root = fixture();
    const absolute = resolve(join(root, 'docs/05-platform/canonical-event-registry.yaml'));
    writeFileSync(absolute, `${MARKER}: [${MARKER}]\n`);
    probe.linked.add(absolute);

    const error = await loadError(root);
    expect(error.findings.map((finding) => `${finding.code} ${finding.path}`)).toEqual([
      'EVT_INPUT_UNREADABLE docs/05-platform/canonical-event-registry.yaml',
    ]);
    expect(probe.opened).not.toContain(absolute);
    expect(error.message).not.toContain(MARKER);
  });

  test('a link swapped in between the check and the open is refused, not read', async () => {
    const root = fixture();
    const absolute = resolve(join(root, 'contracts/events/registry.yaml'));
    const target = resolve(join(root, 'outside.yaml'));
    writeFileSync(target, `${MARKER}: [${MARKER}]\n`);
    probe.swapped.set(absolute, target);

    const error = await loadError(root);
    expect(error.findings.map((finding) => `${finding.code} ${finding.path}`)).toEqual([
      'EVT_SCHEMA_INVALID contracts/events/registry.yaml',
    ]);
    expect(error.message).not.toContain(MARKER);
  });

  test('a linked payload schema below the contracts root is refused before it is read', async () => {
    const root = fixture();
    const absolute = resolve(join(root, 'contracts/events/fixture/thing_happened.v1.schema.json'));
    writeFileSync(absolute, `{"${MARKER}": ${MARKER}`);
    probe.linked.add(absolute);

    const error = await loadError(root);
    expect(error.findings.map((finding) => `${finding.code} ${finding.path}`)).toContain(
      'EVT_SCHEMA_INVALID contracts/events/fixture/thing_happened.v1.schema.json',
    );
    expect(probe.opened).not.toContain(absolute);
    expect(error.message).not.toContain(MARKER);
  });

  test('unlinked inputs still load', async () => {
    const contracts = await loadEventContracts(eventContractPaths(fixture()));
    expect(contracts.summary).toEqual({ cataloged: 2, registered: 1, pending: 1 });
  });
});

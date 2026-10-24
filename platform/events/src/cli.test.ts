import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';

import { USAGE, runCli } from './cli.js';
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

async function run(argv: string[]): Promise<{ code: number; stdout: string[]; stderr: string[] }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli(argv, {
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  return { code, stdout, stderr };
}

describe('fixora-events validate', () => {
  test('exit 0 with counts when the tree is clean', async () => {
    const result = await run(['validate', '--root', fixture()]);
    expect(result).toEqual({
      code: 0,
      stdout: ['events:validate OK: 2 cataloged, 1 registered, 1 pending'],
      stderr: [],
    });
  });

  test('--json prints one document', async () => {
    const result = await run(['validate', '--root', fixture(), '--json']);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout.join('\n'))).toEqual({
      ok: true,
      findings: [],
      summary: { cataloged: 2, registered: 1, pending: 1 },
    });
  });

  test('exit 1 with every finding when the tree breaks a rule', async () => {
    const root = fixture((dir) => {
      writeFileSync(join(dir, 'contracts/events/fixture/orphan.v1.schema.json'), '{}');
    });
    const text = await run(['validate', '--root', root]);
    expect(text.code).toBe(1);
    expect(text.stderr).toEqual([
      'EVT_SCHEMA_UNREGISTERED [contracts/events/fixture/orphan.v1.schema.json]: this contract file belongs to no entry of contracts/events/registry.yaml; register the event or remove the file',
      'events:validate FAIL: 1 finding',
    ]);
    const json = await run(['validate', '--root', root, '--json']);
    expect(json.code).toBe(1);
    expect(JSON.parse(json.stdout.join('\n'))).toEqual({
      ok: false,
      findings: [
        {
          code: 'EVT_SCHEMA_UNREGISTERED',
          path: 'contracts/events/fixture/orphan.v1.schema.json',
          message:
            'this contract file belongs to no entry of contracts/events/registry.yaml; register the event or remove the file',
        },
      ],
    });
  });

  test('exit 2 when an input cannot be read', async () => {
    const root = fixture((dir) => {
      rmSync(join(dir, 'contracts/events/envelope.v1.schema.json'));
    });
    const result = await run(['validate', '--root', root]);
    expect(result.code).toBe(2);
    expect(result.stderr[0]).toBe(
      'EVT_INPUT_UNREADABLE [contracts/events/envelope.v1.schema.json]: the envelope schema cannot be read',
    );
  });

  test('exit 2 on usage errors', async () => {
    for (const argv of [[], ['check'], ['validate', 'extra'], ['validate', '--bogus']]) {
      const result = await run(argv);
      expect(result.code, argv.join(' ')).toBe(2);
      expect(result.stderr.slice(-USAGE.length)).toEqual(USAGE);
    }
  });

  test('findings never contain file contents', async () => {
    const marker = 'SECRET-MARKER-5c0f';
    const root = fixture((dir) => {
      writeFileSync(
        join(dir, 'contracts/events/fixture/thing_happened.v1.examples.json'),
        JSON.stringify({
          examples: [
            {
              name: 'leak',
              description: 'd',
              event: { event_id: marker, payload: { thing_id: marker } },
            },
          ],
        }),
      );
    });
    const result = await run(['validate', '--root', root, '--json']);
    expect(result.code).toBe(1);
    expect(result.stdout.join('\n')).not.toContain(marker);
  });
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, test } from 'vitest';

import { main } from './cli.js';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function run(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = main(argv, { log: (line) => out.push(line), error: (line) => err.push(line) });
  return { code, out, err };
}

describe('events:validate', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'fixora-events-'));
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  test('exit 0 on the repository tree, with counts and no file contents', () => {
    const { code, out, err } = run(['validate', '--root', repositoryRoot]);
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(
      /^events:validate OK \d+ catalogued event types, [1-9]\d* registered contracts with valid examples, envelope v1$/,
    );
  });

  test('exit 1 with one line per finding when the tree is invalid', () => {
    const root = join(tmp, 'invalid');
    mkdirSync(join(root, 'contracts', 'events'), { recursive: true });
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages: []\n');
    writeFileSync(
      join(root, 'contracts', 'events', 'registry.schema.json'),
      JSON.stringify({
        type: 'object',
        required: ['events'],
        properties: { events: { type: 'array' } },
      }),
    );
    writeFileSync(
      join(root, 'contracts', 'events', 'registry.json'),
      JSON.stringify({
        version: 1,
        envelope: { version: 1, schema: 'envelope.v1.schema.json' },
        events: [
          {
            constant: 'X',
            event_type: 'fixora.wrong.x',
            owner: 'commerce',
            version: 1,
            classification: 'business_fact',
            status: 'pending',
          },
        ],
      }),
    );
    writeFileSync(
      join(root, 'contracts', 'events', 'envelope.v1.schema.json'),
      JSON.stringify({ type: 'object' }),
    );
    const { code, out, err } = run(['validate', '--root', root]);
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(err).toEqual([
      'events:validate FAIL EVT_REGISTRY_NAMING [registry.json#/events/0]: event type fixora.wrong.x must be fixora.commerce.x (owner commerce, constant X)',
    ]);
  });

  test('exit 2 for usage errors and an unreadable registry', () => {
    expect(run([]).code).toBe(2);
    expect(run(['validate', 'extra']).code).toBe(2);
    expect(run(['validate', '--bogus']).code).toBe(2);
    const empty = join(tmp, 'empty');
    mkdirSync(empty, { recursive: true });
    const { code, err } = run(['validate', '--root', empty]);
    expect(code).toBe(2);
    expect(err[0]).toMatch(/^events:validate ERROR /);
  });
});

import { afterEach, describe, expect, test } from 'vitest';

import { main } from './cli.js';
import { type FixtureRepository, createFixtureRepository, fixtureDocument } from './testing.js';

const open: FixtureRepository[] = [];
afterEach(() => {
  for (const fixture of open.splice(0)) fixture.remove();
});
function run(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = main(argv, { log: (line) => out.push(line), error: (line) => err.push(line) });
  return { code, out, err };
}

describe('contracts:validate and contracts:generate', () => {
  test('exit 0 on a valid fixture with current artefacts, naming counts and never contents', () => {
    const repo = createFixtureRepository();
    open.push(repo);
    const { code, out, err } = run(['validate', '--root', repo.root, '--no-baseline']);
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out).toEqual([
      'contracts:validate OK 1 operation(s), contract version 1.0.0, generated artefacts current, baseline skipped',
    ]);
  });

  test('exit 1 with one line per finding; generate then validate passes', () => {
    const repo = createFixtureRepository({ generated: 'missing' });
    open.push(repo);
    const failed = run(['validate', '--root', repo.root, '--no-baseline']);
    expect(failed.code).toBe(1);
    expect(failed.err).toEqual([
      'contracts:validate FAIL OAS_GENERATED_STALE [contracts/generated/api/openapi.json]: missing; run pnpm contracts:generate',
      'contracts:validate FAIL OAS_GENERATED_STALE [contracts/generated/api/operations.json]: missing; run pnpm contracts:generate',
    ]);
    const generated = run(['generate', '--root', repo.root]);
    expect(generated).toEqual({
      code: 0,
      out: ['contracts:generate OK wrote openapi.json, operations.json'],
      err: [],
    });
    expect(run(['generate', '--root', repo.root]).out).toEqual([
      'contracts:generate OK every generated artefact was already current',
    ]);
    expect(run(['validate', '--root', repo.root, '--no-baseline']).code).toBe(0);
    const invalid = fixtureDocument();
    invalid.openapi = '2.0';
    const broken = createFixtureRepository({ document: invalid, generated: 'missing' });
    open.push(broken);
    expect(run(['generate', '--root', broken.root])).toMatchObject({
      code: 1,
      err: [
        'contracts:generate FAIL OAS_SYNTAX [/openapi]: openapi must be a 3.1.x version string',
      ],
    });
  });

  test('exit 2 for a usage error; exit 1 when the named root holds no contract', () => {
    expect(run([]).code).toBe(2);
    expect(run(['frobnicate']).code).toBe(2);
    expect(run(['validate', '--bogus']).code).toBe(2);
    const unreadable = run(['validate', '--root', '/', '--no-baseline']);
    expect(unreadable.code).toBe(1);
    expect(unreadable.err).toEqual([
      'contracts:validate FAIL OAS_FILE_UNREADABLE [contracts/api/openapi.yaml]: cannot be read (ENOENT)',
    ]);
  });
  test('--baseline names the reference to compare with; an unresolvable or option-shaped reference fails closed', () => {
    const repo = createFixtureRepository();
    open.push(repo);
    for (const ref of [
      'refs/heads/fixora-no-such-baseline',
      '--output=/tmp/fixora-should-not-exist',
    ]) {
      const result = run(['validate', '--root', repo.root, `--baseline=${ref}`]);
      expect(result.code, ref).toBe(1);
      expect(result.err[0], ref).toMatch(/^contracts:validate FAIL OAS_BASELINE_UNREADABLE \[\/\]/);
    }
  });
});

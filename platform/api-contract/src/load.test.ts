import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { ApiContractError } from './errors.js';
import {
  GENERATED_DIRECTORY,
  analyseContract,
  loadApiContract,
  parseContract,
  writeGeneratedArtefacts,
} from './load.js';
import { type FixtureRepository, createFixtureRepository, fixtureDocument } from './testing.js';

const open: FixtureRepository[] = [];
afterEach(() => {
  for (const fixture of open.splice(0)) fixture.remove();
});
const fixture = (options?: Parameters<typeof createFixtureRepository>[0]): FixtureRepository => {
  const created = createFixtureRepository(options);
  open.push(created);
  return created;
};
const codesOf = (fn: () => unknown): string[] => {
  try {
    fn();
  } catch (error) {
    if (error instanceof ApiContractError)
      return error.findings.map((f) => `${f.code} ${f.pointer}`);
    throw error;
  }
  return [];
};

describe('parseContract', () => {
  test('parses YAML into the document and reports a syntax error by line, never by text', () => {
    expect(parseContract('openapi: 3.1.0\ninfo:\n  title: t\n').document).toEqual({
      openapi: '3.1.0',
      info: { title: 't' },
    });
    const broken = parseContract('openapi: 3.1.0\ninfo: [\n  secret-value');
    expect(broken.document).toBeUndefined();
    expect(broken.findings).toHaveLength(1);
    expect(broken.findings[0]).toMatchObject({ code: 'OAS_SYNTAX', pointer: '/' });
    expect(broken.findings[0]?.message).toMatch(/line \d+/);
    expect(JSON.stringify(broken.findings)).not.toContain('secret-value');
    expect(parseContract('a: 1\na: 2\n').findings[0]?.code).toBe('OAS_SYNTAX'); // duplicate keys refused
    const aliased = parseContract('components: &c\n  schemas:\n    X: *c\n');
    expect(aliased.findings[0]?.code).toBe('OAS_SYNTAX');
    expect(aliased.findings[0]?.message).toContain('aliases');
    const tagged = parseContract('openapi: !vault secret-value\n');
    expect(tagged.document).toBeUndefined();
    expect(tagged.findings[0]?.code).toBe('OAS_SYNTAX');
    expect(JSON.stringify(tagged.findings)).not.toContain('secret-value');
    expect(parseContract('%YAML 1.1\n---\nopenapi: 3.1.0\n').findings[0]?.message).toContain(
      'YAML 1.2',
    );
  });
});

describe('loadApiContract', () => {
  test('loads a valid fixture repository with current artefacts, skipping or reporting the baseline as asked', () => {
    const repo = fixture();
    const contract = loadApiContract({ repositoryRoot: repo.root, baseline: false });
    expect(contract.info).toEqual({ title: 'Fixora API (fixture)', version: '1.0.0' });
    expect(contract.operations).toEqual([
      {
        operationId: 'getApiRoot',
        method: 'GET',
        path: '/api/v1',
        security: [],
        idempotent: false,
        versioned: false,
        stream: false,
        errorCodes: [],
      },
    ]);
    expect(contract.baseline).toBe('skipped');
    expect(Object.isFrozen(contract.document)).toBe(true);
    expect(Object.isFrozen((contract.document as { paths: unknown }).paths)).toBe(true);
  });

  test('stale or missing generated artefacts are OAS_GENERATED_STALE', () => {
    expect(
      codesOf(() =>
        loadApiContract({ repositoryRoot: fixture({ generated: 'stale' }).root, baseline: false }),
      ),
    ).toEqual([
      `OAS_GENERATED_STALE ${GENERATED_DIRECTORY}/openapi.json`,
      `OAS_GENERATED_STALE ${GENERATED_DIRECTORY}/operations.json`,
    ]);
    expect(
      codesOf(() =>
        loadApiContract({
          repositoryRoot: fixture({ generated: 'missing' }).root,
          baseline: false,
        }),
      ),
    ).toEqual([
      `OAS_GENERATED_STALE ${GENERATED_DIRECTORY}/openapi.json`,
      `OAS_GENERATED_STALE ${GENERATED_DIRECTORY}/operations.json`,
    ]);
  });

  test('an unreadable or unparseable document, an invalid document and an unreadable baseline fail closed', () => {
    const empty = fixture({ document: 'openapi: 3.1.0\ninfo: {\n' });
    expect(codesOf(() => loadApiContract({ repositoryRoot: empty.root, baseline: false }))).toEqual(
      ['OAS_SYNTAX /'],
    );
    const invalid = fixtureDocument();
    const invalidPaths = invalid.paths as Record<string, Record<string, Record<string, unknown>>>;
    const invalidOperation = invalidPaths['/api/v1']?.get ?? {};
    delete invalidOperation.security;
    expect(
      codesOf(() =>
        loadApiContract({ repositoryRoot: fixture({ document: invalid }).root, baseline: false }),
      ),
    ).toEqual(['OAS_SECURITY /paths/~1api~1v1/get/security']);
    const noContract = fixture();
    expect(
      codesOf(() =>
        loadApiContract({ repositoryRoot: join(noContract.root, 'nowhere'), baseline: false }),
      ),
    ).toEqual(['OAS_FILE_UNREADABLE contracts/api/openapi.yaml']);
    // the fixture directory is not a git repository, so a baseline reference cannot be read: fail closed
    expect(
      codesOf(() =>
        loadApiContract({
          repositoryRoot: fixture().root,
          baseline: 'refs/heads/fixora-no-such-baseline',
        }),
      ),
    ).toEqual(['OAS_BASELINE_UNREADABLE /']);
  });

  test('analyseContract reports a breaking change only for an otherwise valid document and names the baseline state', () => {
    const current = fixtureDocument();
    delete (
      (current.paths as Record<string, Record<string, Record<string, unknown>>>)[
        '/api/v1'
      ] as Record<string, unknown>
    ).get;
    const text = JSON.stringify(current);
    const compared = analyseContract({
      text,
      baseline: () => ({ kind: 'document', document: fixtureDocument() }),
    });
    expect(compared.baseline).toBe('compared');
    expect(compared.findings.map((f) => f.code)).toEqual(['OAS_BREAKING']);
    const absent = analyseContract({
      text: JSON.stringify(fixtureDocument()),
      baseline: () => ({ kind: 'absent', reason: 'none yet' }),
    });
    expect(absent.baseline).toBe('absent');
    expect(absent.findings).toEqual([]);
    let reads = 0;
    const broken = { ...fixtureDocument(), servers: [] };
    const removedToo = analyseContract({
      text: JSON.stringify(broken),
      baseline: () => {
        reads += 1;
        return {
          kind: 'document',
          document: { ...fixtureDocument(), paths: { '/api/v1/gone': {} } },
        };
      },
    });
    expect(reads).toBe(0); // an invalid document never runs git, and its breaking changes are not reported on top
    expect(removedToo.findings.map((f) => f.code)).toEqual(['OAS_SHAPE']);
    expect(removedToo.baseline).toBe('skipped');
  });
});

describe('writeGeneratedArtefacts', () => {
  test('writes the artefacts for a valid document, reports what changed, and refuses an invalid document', () => {
    const repo = fixture({ generated: 'missing' });
    expect(writeGeneratedArtefacts(repo.root)).toEqual(['openapi.json', 'operations.json']);
    expect(writeGeneratedArtefacts(repo.root)).toEqual([]);
    expect(readFileSync(join(repo.root, GENERATED_DIRECTORY, 'operations.json'), 'utf8')).toContain(
      '"getApiRoot"',
    );
    expect(() => loadApiContract({ repositoryRoot: repo.root, baseline: false })).not.toThrow();
    const invalid = fixtureDocument();
    invalid.servers = [];
    const broken = fixture({ document: invalid, generated: 'missing' });
    expect(codesOf(() => writeGeneratedArtefacts(broken.root))).toEqual(['OAS_SHAPE /servers']);
  });
});

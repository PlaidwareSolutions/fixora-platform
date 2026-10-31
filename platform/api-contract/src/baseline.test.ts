import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'vitest';

import { BASELINE_PATH, compareContracts, readBaseline } from './baseline.js';
import { fixtureDocument } from './testing.js';

type Doc = Record<string, unknown>;
const op = (doc: Doc): Doc => ((doc.paths as Doc)['/api/v1'] as Doc).get as Doc;
const schemas = (doc: Doc): Doc => (doc.components as Doc).schemas as Doc;
const breaking = (current: Doc, baseline: Doc = fixtureDocument()): string[] =>
  compareContracts(baseline, current).map((f) => `${f.pointer}: ${f.message}`);

describe('compareContracts', () => {
  test('an identical or additive document breaks nothing', () => {
    expect(breaking(fixtureDocument())).toEqual([]);
    const additive = fixtureDocument();
    (additive.paths as Doc)['/api/v1/new'] = { get: { ...op(additive), operationId: 'getNew' } };
    (schemas(additive).ApiIdentityResponse as Doc).properties = {
      ...((schemas(additive).ApiIdentityResponse as Doc).properties as Doc),
      extra: { type: 'string' },
    };
    (op(additive).responses as Doc)['404'] = { $ref: '#/components/responses/Unauthorized' };
    expect(breaking(additive)).toEqual([]);
  });

  test('a removed path, operation, response status or component schema breaks', () => {
    const removedPath = fixtureDocument();
    delete (removedPath.paths as Doc)['/api/v1'];
    expect(breaking(removedPath)).toEqual(['/paths/~1api~1v1: path removed']);
    const removedOp = fixtureDocument();
    delete ((removedOp.paths as Doc)['/api/v1'] as Doc).get;
    expect(breaking(removedOp)).toEqual(['/paths/~1api~1v1/get: operation removed']);
    const removedStatus = fixtureDocument();
    delete (op(removedStatus).responses as Doc)['401'];
    expect(breaking(removedStatus)).toEqual([
      '/paths/~1api~1v1/get/responses/401: response status removed',
    ]);
    const removedSchema = fixtureDocument();
    delete schemas(removedSchema).ErrorBody;
    expect(breaking(removedSchema)).toEqual([
      '/components/schemas/ErrorBody: component schema removed',
    ]);
  });

  test('a changed operation id and a response property removed, retyped or no longer guaranteed break', () => {
    const renamed = fixtureDocument();
    op(renamed).operationId = 'getRoot';
    expect(breaking(renamed)).toEqual(['/paths/~1api~1v1/get/operationId: operationId changed']);
    const identity = (doc: Doc): Doc => schemas(doc).ApiIdentityResponse as Doc;
    const removedProperty = fixtureDocument();
    delete (identity(removedProperty).properties as Doc).api_version;
    identity(removedProperty).required = ['service_name'];
    expect(breaking(removedProperty)).toEqual([
      '/paths/~1api~1v1/get/responses/200/content/application~1json/schema/properties/data/properties/api_version: property removed',
      '/paths/~1api~1v1/get/responses/200/content/application~1json/schema/properties/data/required: property "api_version" is no longer guaranteed',
    ]);
    const retyped = fixtureDocument();
    (identity(retyped).properties as Doc).service_name = { type: 'integer' };
    expect(breaking(retyped)).toEqual([
      '/paths/~1api~1v1/get/responses/200/content/application~1json/schema/properties/data/properties/service_name: type changed from string to integer',
    ]);
  });

  test('a request body: a new required body, a new required property, a removed property, a removed enum value break; a relaxed requirement does not', () => {
    const withBody = (required: string[], properties: Doc, enumValues?: string[]): Doc => {
      const doc = fixtureDocument();
      schemas(doc).CreateThingRequest = {
        type: 'object',
        required,
        properties: {
          ...properties,
          ...(enumValues === undefined ? {} : { kind: { type: 'string', enum: enumValues } }),
        },
      };
      op(doc).requestBody = {
        required: true,
        content: {
          'application/json': { schema: { $ref: '#/components/schemas/CreateThingRequest' } },
        },
      };
      return doc;
    };
    const base = withBody(['name'], { name: { type: 'string' }, note: { type: 'string' } }, [
      'a',
      'b',
    ]);
    expect(
      breaking(
        withBody(['name'], { name: { type: 'string' }, note: { type: 'string' } }, ['a', 'b']),
        base,
      ),
    ).toEqual([]);
    expect(
      breaking(
        withBody([], { name: { type: 'string' }, note: { type: 'string' } }, ['a', 'b']),
        base,
      ),
    ).toEqual([]);
    expect(
      breaking(
        withBody(['name', 'note'], { name: { type: 'string' }, note: { type: 'string' } }, [
          'a',
          'b',
        ]),
        base,
      ),
    ).toEqual([
      '/paths/~1api~1v1/get/requestBody/content/application~1json/schema/required: property "note" became required',
    ]);
    expect(breaking(withBody(['name'], { name: { type: 'string' } }, ['a', 'b']), base)).toEqual([
      '/paths/~1api~1v1/get/requestBody/content/application~1json/schema/properties/note: property removed',
    ]);
    expect(
      breaking(
        withBody(['name'], { name: { type: 'string' }, note: { type: 'string' } }, ['a']),
        base,
      ),
    ).toEqual([
      '/paths/~1api~1v1/get/requestBody/content/application~1json/schema/properties/kind/enum: a value a client may send was removed',
    ]);
    expect(
      breaking(
        withBody(['name'], { name: { type: 'string' }, note: { type: 'string' } }, ['a', 'b']),
        fixtureDocument(),
      ),
    ).toEqual(['/paths/~1api~1v1/get/requestBody: a required request body was added']);
  });
});

describe('readBaseline', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'fixora-api-contract-git-'));
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });
  const git = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: tmp,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@t',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@t',
      },
    });

  test('reads the last accepted contract from a reference, reports an absent file, and fails closed on an unreadable reference', () => {
    git('init', '-q', '-b', 'main');
    writeFileSync(join(tmp, 'README.md'), 'x\n');
    git('add', '.');
    git('commit', '-q', '-m', 'first');
    expect(readBaseline(tmp, 'HEAD')).toEqual({
      kind: 'absent',
      reason: `HEAD has no ${BASELINE_PATH}`,
    });
    mkdirSync(join(tmp, 'contracts', 'generated', 'api'), { recursive: true });
    writeFileSync(join(tmp, BASELINE_PATH), JSON.stringify(fixtureDocument()));
    git('add', '.');
    git('commit', '-q', '-m', 'contract');
    expect(readBaseline(tmp, 'HEAD')).toEqual({ kind: 'document', document: fixtureDocument() });
    expect(readBaseline(tmp, 'no-such-ref').kind).toBe('unreadable');
  });
});

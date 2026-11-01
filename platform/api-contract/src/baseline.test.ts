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

describe('compareContracts, what clients rely on beyond schemas', () => {
  test('an anonymous operation that now requires a credential, or a scheme no longer accepted, breaks', () => {
    const now = fixtureDocument();
    op(now).security = [{ bearerAuth: [] }];
    expect(breaking(now)).toEqual([
      '/paths/~1api~1v1/get/security: an anonymous operation now requires a credential',
    ]);
    const base = fixtureDocument();
    op(base).security = [{ bearerAuth: [] }];
    const dropped = fixtureDocument();
    op(dropped).security = [];
    expect(breaking(dropped, base)).toEqual([
      '/paths/~1api~1v1/get/security: security scheme "bearerAuth" is no longer accepted',
    ]);
    const widened = fixtureDocument();
    ((widened.components as Doc).securitySchemes as Doc).apiKey = {
      type: 'apiKey',
      in: 'header',
      name: 'x',
    };
    op(widened).security = [{ bearerAuth: [] }, { apiKey: [] }];
    expect(breaking(widened, base)).toEqual([]);
  });

  test('a parameter removed, made required or added as required breaks; an optional addition does not', () => {
    const withParameters = (parameters: Doc[]): Doc => {
      const doc = fixtureDocument();
      op(doc).parameters = parameters;
      return doc;
    };
    const q = (required: boolean): Doc => ({
      name: 'q',
      in: 'query',
      required,
      schema: { type: 'string' },
    });
    const base = withParameters([q(false)]);
    expect(
      breaking(
        withParameters([q(false), { name: 'page', in: 'query', schema: { type: 'integer' } }]),
        base,
      ),
    ).toEqual([]);
    expect(breaking(withParameters([]), base)).toEqual([
      '/paths/~1api~1v1/get/parameters: query parameter "q" removed',
    ]);
    expect(breaking(withParameters([q(true)]), base)).toEqual([
      '/paths/~1api~1v1/get/parameters: query parameter "q" became required',
    ]);
    expect(
      breaking(
        withParameters([
          q(false),
          { name: 'tenant', in: 'header', required: true, schema: { type: 'string' } },
        ]),
        base,
      ),
    ).toEqual(['/paths/~1api~1v1/get/parameters: a required header parameter "tenant" was added']);
    expect(breaking(withParameters([{ ...q(false), schema: { type: 'integer' } }]), base)).toEqual([
      '/paths/~1api~1v1/get/parameters/query:q: type changed from string to integer',
    ]);
  });

  test('a value set imposed on a free request field, a changed const, a changed format, forbidden additional properties and a changed composition break', () => {
    const withRequest = (schema: Doc): Doc => {
      const doc = fixtureDocument();
      schemas(doc).CreateThingRequest = schema;
      op(doc).requestBody = {
        required: true,
        content: {
          'application/json': { schema: { $ref: '#/components/schemas/CreateThingRequest' } },
        },
      };
      return doc;
    };
    const base = withRequest({
      type: 'object',
      properties: {
        status: { type: 'string' },
        when: { type: 'string', format: 'date-time' },
        kind: { type: 'string', const: 'a' },
      },
    });
    const at = '/paths/~1api~1v1/get/requestBody/content/application~1json/schema';
    expect(
      breaking(
        withRequest({
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['open'] },
            when: { type: 'string', format: 'date-time' },
            kind: { type: 'string', const: 'a' },
          },
        }),
        base,
      ),
    ).toEqual([
      `${at}/properties/status/enum: a value set was imposed on a field clients could send freely`,
    ]);
    expect(
      breaking(
        withRequest({
          type: 'object',
          properties: {
            status: { type: 'string' },
            when: { type: 'string', format: 'date' },
            kind: { type: 'string', const: 'b' },
          },
        }),
        base,
      ),
    ).toEqual([
      `${at}/properties/when/format: format changed`,
      `${at}/properties/kind/const: const changed`,
    ]);
    expect(
      breaking(
        withRequest({
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string' },
            when: { type: 'string', format: 'date-time' },
            kind: { type: 'string', const: 'a' },
          },
        }),
        base,
      ),
    ).toEqual([
      `${at}/additionalProperties: additional properties clients could send are now refused`,
    ]);
    const composed = withRequest({
      allOf: [{ type: 'object', properties: { a: { type: 'string' } } }],
    });
    expect(
      breaking(
        withRequest({ allOf: [{ type: 'object', properties: { a: { type: 'integer' } } }] }),
        composed,
      ),
    ).toEqual([`${at}/allOf/0/properties/a: type changed from string to integer`]);
    expect(breaking(withRequest({ allOf: [] }), composed)).toEqual([`${at}/allOf: allOf changed`]);
  });

  test('a baseline reference that is not a plain git reference is refused before git runs', () => {
    expect(readBaseline('/', '--output=/tmp/x').kind).toBe('unreadable');
    expect(readBaseline('/', '-h').kind).toBe('unreadable');
    expect(readBaseline('/', 'origin/main; rm -rf').kind).toBe('unreadable');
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
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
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

describe('compareContracts, shared envelope and request constraints', () => {
  test('a change to the error envelope every client reads breaks; a new request constraint breaks', () => {
    const envelope = fixtureDocument();
    const body = schemas(envelope).ErrorBody as Doc;
    delete (body.properties as Doc).retryable;
    body.required = ['code', 'message'];
    expect(breaking(envelope)).toEqual([
      '/components/schemas/ErrorEnvelope/properties/error/properties/retryable: property removed',
      '/components/schemas/ErrorEnvelope/properties/error/required: property "retryable" is no longer guaranteed',
    ]);
    const withRequest = (name: Doc): Doc => {
      const doc = fixtureDocument();
      schemas(doc).CreateThingRequest = { type: 'object', properties: { name } };
      op(doc).requestBody = {
        required: true,
        content: {
          'application/json': { schema: { $ref: '#/components/schemas/CreateThingRequest' } },
        },
      };
      return doc;
    };
    expect(
      breaking(withRequest({ type: 'string', maxLength: 10 }), withRequest({ type: 'string' })),
    ).toEqual([
      '/paths/~1api~1v1/get/requestBody/content/application~1json/schema/properties/name/maxLength: maxLength was introduced or changed on what clients send',
    ]);
    expect(
      breaking(withRequest({ type: 'string' }), withRequest({ type: 'string', maxLength: 10 })),
    ).toEqual([]);
  });

  test('a baseline that is not an OpenAPI document with paths is unreadable, never an empty comparison', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fixora-api-contract-null-'));
    try {
      const run = (...args: string[]): string =>
        execFileSync('git', args, {
          cwd: tmp,
          encoding: 'utf8',
          env: {
            ...process.env,
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_AUTHOR_NAME: 't',
            GIT_AUTHOR_EMAIL: 't@t',
            GIT_COMMITTER_NAME: 't',
            GIT_COMMITTER_EMAIL: 't@t',
          },
        });
      run('init', '-q', '-b', 'main');
      mkdirSync(join(tmp, 'contracts', 'generated', 'api'), { recursive: true });
      writeFileSync(join(tmp, BASELINE_PATH), 'null\n');
      run('add', '.');
      run('commit', '-q', '-m', 'null baseline');
      expect(readBaseline(tmp, 'HEAD').kind).toBe('unreadable');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

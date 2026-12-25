import { describe, expect, test } from 'vitest';

import { analyseComponentResponses, analyseDocument, parseRef } from './rules.js';
import { fixtureDocument } from './testing.js';

type Doc = Record<string, unknown>;
const paths = (doc: Doc): Record<string, Record<string, Record<string, unknown>>> =>
  doc.paths as Record<string, Record<string, Record<string, unknown>>>;
const components = (doc: Doc): Record<string, Record<string, unknown>> =>
  doc.components as Record<string, Record<string, unknown>>;
const codes = (doc: unknown): string[] =>
  analyseDocument(doc).findings.map((f) => `${f.code} ${f.pointer}`);

describe('analyseDocument', () => {
  test('the fixture document passes and summarises its one anonymous operation', () => {
    const analysis = analyseDocument(fixtureDocument());
    expect(analysis.findings).toEqual([]);
    expect(analysis.operations).toEqual([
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
    expect(analyseComponentResponses(fixtureDocument())).toEqual([]);
  });

  test('OAS_SYNTAX: not a mapping, a wrong openapi version, a missing info or paths', () => {
    expect(codes('text')).toEqual(['OAS_SYNTAX /']);
    const doc = fixtureDocument();
    doc.openapi = '3.0.3';
    delete doc.info;
    delete doc.paths;
    expect(codes(doc)).toEqual(
      expect.arrayContaining(['OAS_SYNTAX /openapi', 'OAS_SYNTAX /info', 'OAS_SYNTAX /paths']),
    );
  });

  test('OAS_SHAPE: servers, unknown keys, a non-JSON media type, a default response, a 204 with content', () => {
    const doc = fixtureDocument();
    doc.servers = [{ url: 'https://api.example' }];
    (doc.info as Doc).contact = {};
    const get = paths(doc)['/api/v1']?.get as Doc;
    get.callbacks = {};
    (get.responses as Doc).default = { description: 'x' };
    (get.responses as Doc)['204'] = { description: 'x', content: {} };
    (paths(doc)['/api/v1'] as Doc).options = {};
    expect(codes(doc)).toEqual(
      expect.arrayContaining([
        'OAS_SHAPE /servers',
        'OAS_SHAPE /info/contact',
        'OAS_SHAPE /paths/~1api~1v1/get/callbacks',
        'OAS_SHAPE /paths/~1api~1v1/get/responses/default',
        'OAS_SHAPE /paths/~1api~1v1/get/responses/204/content',
        'OAS_SHAPE /paths/~1api~1v1/options',
      ]),
    );
    const xml = fixtureDocument();
    const okResponse = (paths(xml)['/api/v1']?.get?.responses as Doc)['200'] as Doc;
    okResponse.content = { 'application/xml': { schema: {} } };
    expect(codes(xml)).toContain('OAS_SHAPE /paths/~1api~1v1/get/responses/200/content');
  });

  test('OAS_PATH: outside the namespaces, a trailing slash, an upper-case segment, a bad parameter, a duplicate parameter', () => {
    const doc = fixtureDocument();
    const op = paths(doc)['/api/v1']?.get as Doc;
    const route = (id: string): Doc => ({ ...op, operationId: id });
    paths(doc)['/things'] = { get: route('a') };
    paths(doc)['/api/v1/things/'] = { get: route('b') };
    paths(doc)['/api/v1/Things'] = { get: route('c') };
    paths(doc)['/api/v1/things/{Id}'] = { get: route('d') };
    paths(doc)['/api/v1/{id}/x/{id}'] = { get: route('e') };
    paths(doc)['/health/live'] = { get: route('f') };
    paths(doc)['/webhooks/payments/{provider}'] = {
      post: {
        ...route('g'),
        security: [],
        responses: {
          ...(op.responses as Doc),
          '401': { $ref: '#/components/responses/Unauthorized' },
        },
        parameters: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string' } }],
      },
    };
    const found = codes(doc);
    expect(found).toEqual(
      expect.arrayContaining([
        'OAS_PATH /paths/~1things',
        'OAS_PATH /paths/~1api~1v1~1things~1',
        'OAS_PATH /paths/~1api~1v1~1Things',
        'OAS_PATH /paths/~1api~1v1~1things~1{Id}',
        'OAS_PATH /paths/~1api~1v1~1{id}~1x~1{id}',
      ]),
    );
    expect(found.filter((c) => c.includes('~1health') || c.includes('~1webhooks'))).toEqual([]);
  });

  test('OAS_OPERATION_ID: missing, ill-formed and duplicate ids', () => {
    const doc = fixtureDocument();
    const op = paths(doc)['/api/v1']?.get as Doc;
    paths(doc)['/api/v1/a'] = { get: { ...op, operationId: undefined } };
    paths(doc)['/api/v1/b'] = { get: { ...op, operationId: '1bad' } };
    paths(doc)['/api/v1/c'] = { get: { ...op, operationId: 'getApiRoot' } };
    expect(codes(doc)).toEqual(
      expect.arrayContaining([
        'OAS_OPERATION_ID /paths/~1api~1v1~1a/get/operationId',
        'OAS_OPERATION_ID /paths/~1api~1v1~1b/get/operationId',
        'OAS_OPERATION_ID /paths/~1api~1v1~1c/get/operationId',
      ]),
    );
    expect(analyseDocument(doc).operations.map((o) => o.operationId)).toEqual(['getApiRoot']);
  });

  test('OAS_SECURITY: missing security, an undeclared scheme, a non-array; a declared scheme is summarised', () => {
    const doc = fixtureDocument();
    const op = paths(doc)['/api/v1']?.get as Doc;
    paths(doc)['/api/v1/a'] = { get: { ...op, operationId: 'a', security: undefined } };
    paths(doc)['/api/v1/b'] = { get: { ...op, operationId: 'b', security: [{ apiKey: [] }] } };
    paths(doc)['/api/v1/c'] = { get: { ...op, operationId: 'c', security: 'bearerAuth' } };
    paths(doc)['/api/v1/d'] = { get: { ...op, operationId: 'd', security: [{ bearerAuth: [] }] } };
    const analysis = analyseDocument(doc);
    expect(analysis.findings.map((f) => `${f.code} ${f.pointer}`)).toEqual(
      expect.arrayContaining([
        'OAS_SECURITY /paths/~1api~1v1~1a/get/security',
        'OAS_SECURITY /paths/~1api~1v1~1b/get/security/0/apiKey',
        'OAS_SECURITY /paths/~1api~1v1~1c/get/security',
      ]),
    );
    expect(analysis.operations.find((o) => o.operationId === 'd')?.security).toEqual([
      'bearerAuth',
    ]);
  });

  test('OAS_ERROR_RESPONSE: a status outside the permitted set, a body that is not the envelope, a missing envelope schema, a reusable response without it', () => {
    const doc = fixtureDocument();
    const responses = paths(doc)['/api/v1']?.get?.responses as Doc;
    responses['405'] = { $ref: '#/components/responses/Unauthorized' };
    responses['418'] = {
      description: 'x',
      content: { 'application/json': { schema: { type: 'object' } } },
    };
    responses['404'] = {
      description: 'x',
      content: {
        'application/json': { schema: { $ref: '#/components/schemas/ApiIdentityResponse' } },
      },
    };
    expect(codes(doc)).toEqual(
      expect.arrayContaining([
        'OAS_ERROR_RESPONSE /paths/~1api~1v1/get/responses/405',
        'OAS_ERROR_RESPONSE /paths/~1api~1v1/get/responses/418',
        'OAS_ERROR_RESPONSE /paths/~1api~1v1/get/responses/404/content/application~1json/schema',
      ]),
    );
    const noEnvelope = fixtureDocument();
    delete (components(noEnvelope).schemas as Doc).ErrorEnvelope;
    expect(codes(noEnvelope)).toContain('OAS_ERROR_RESPONSE /components/schemas/ErrorEnvelope');
    const reusable = fixtureDocument();
    (components(reusable).responses as Doc).Odd = {
      description: 'x',
      content: { 'application/json': { schema: { type: 'string' } } },
    };
    expect(analyseComponentResponses(reusable).map((f) => `${f.code} ${f.pointer}`)).toEqual([
      'OAS_ERROR_RESPONSE /components/responses/Odd/content/application~1json/schema',
    ]);
  });

  test('OAS_REF: a remote reference, an undeclared component, a non-string', () => {
    const doc = fixtureDocument();
    const schemas = components(doc).schemas as Doc;
    schemas.Other = { $ref: 'https://example.com/schema.json' };
    schemas.Missing = { $ref: '#/components/schemas/Nope' };
    schemas.Bad = { $ref: 7 };
    expect(codes(doc)).toEqual(
      expect.arrayContaining([
        'OAS_REF /components/schemas/Other/$ref',
        'OAS_REF /components/schemas/Missing/$ref',
        'OAS_REF /components/schemas/Bad/$ref',
      ]),
    );
    expect(parseRef('#/components/schemas/ErrorEnvelope')).toEqual({
      kind: 'schemas',
      name: 'ErrorEnvelope',
    });
    expect(parseRef('#/paths/x')).toBeUndefined();
  });

  test('OAS_DTO_NAME: a request body not a *Request reference, a success body not a *Response component, an inline data', () => {
    const doc = fixtureDocument();
    const op = paths(doc)['/api/v1']?.get as Doc;
    const schemas = components(doc).schemas as Doc;
    schemas.CreateThing = { type: 'object' };
    schemas.ThingResponse = { type: 'object' };
    paths(doc)['/api/v1/things'] = {
      post: {
        ...op,
        operationId: 'createThing',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateThing' } } },
        },
        responses: {
          '201': {
            description: 'x',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { data: { type: 'object' } } },
              },
            },
          },
        },
      },
      put: {
        ...op,
        operationId: 'replaceThing',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object' } } },
        },
        responses: {
          '200': {
            description: 'x',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/CreateThing' } },
            },
          },
        },
      },
      patch: {
        ...op,
        operationId: 'patchThing',
        responses: {
          '200': {
            description: 'x',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data', 'meta'],
                  properties: {
                    data: { $ref: '#/components/schemas/ThingResponse' },
                    meta: { $ref: '#/components/schemas/ResponseMeta' },
                  },
                },
              },
            },
          },
        },
      },
    };
    const found = codes(doc);
    expect(found).toEqual(
      expect.arrayContaining([
        'OAS_DTO_NAME /paths/~1api~1v1~1things/post/requestBody/content/application~1json/schema',
        'OAS_DTO_NAME /paths/~1api~1v1~1things/post/responses/201/content/application~1json/schema/properties/data',
        'OAS_DTO_NAME /paths/~1api~1v1~1things/put/requestBody/content/application~1json/schema',
        'OAS_DTO_NAME /paths/~1api~1v1~1things/put/responses/200/content/application~1json/schema',
      ]),
    );
    expect(found.filter((c) => c.includes('/patch/'))).toEqual([]);
  });
});

describe('analyseDocument, parameters and ordering', () => {
  test('OAS_SHAPE: a path parameter must be declared once as required, with a schema, in a known location; nothing undeclared', () => {
    const doc = fixtureDocument();
    const op = paths(doc)['/api/v1']?.get as Doc;
    const sketch = (parameters: unknown, id: string): Doc => ({
      ...op,
      operationId: id,
      parameters,
    });
    paths(doc)['/api/v1/things/{id}'] = { get: sketch(undefined, 'a') }; // {id} undeclared
    (paths(doc) as Doc)['/api/v1/items/{id}'] = {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      get: sketch([{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], 'b'), // declared twice
    };
    paths(doc)['/api/v1/others'] = {
      get: sketch(
        [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } }, // not in the path
          { name: 'q', in: 'query', required: 'yes', schema: { type: 'string' } }, // required not boolean
          { name: 'session', in: 'cookie', schema: { type: 'string' } }, // unknown location
          { name: 'x', in: 'query', schema: { type: 'string' }, style: 'form' }, // unknown key
          { name: 'y', in: 'header' }, // no schema
          'oops',
        ],
        'c',
      ),
    };
    paths(doc)['/api/v1/fine/{thingId}'] = {
      get: sketch(
        [
          {
            name: 'thingId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          { name: 'q', in: 'query', schema: { type: 'string' } },
        ],
        'd',
      ),
    };
    const found = codes(doc);
    expect(found).toEqual(
      expect.arrayContaining([
        'OAS_SHAPE /paths/~1api~1v1~1things~1{id}/get/parameters',
        'OAS_SHAPE /paths/~1api~1v1~1items~1{id}/get/parameters/0/name',
        'OAS_SHAPE /paths/~1api~1v1~1others/get/parameters/0/name',
        'OAS_SHAPE /paths/~1api~1v1~1others/get/parameters/1/required',
        'OAS_SHAPE /paths/~1api~1v1~1others/get/parameters/2/in',
        'OAS_SHAPE /paths/~1api~1v1~1others/get/parameters/3/style',
        'OAS_SHAPE /paths/~1api~1v1~1others/get/parameters/4/schema',
        'OAS_SHAPE /paths/~1api~1v1~1others/get/parameters/5',
      ]),
    );
    expect(found.filter((c) => c.includes('~1fine~1'))).toEqual([]);
    const nonArray = fixtureDocument();
    (paths(nonArray)['/api/v1']?.get as Doc).parameters = 'q';
    expect(codes(nonArray)).toContain('OAS_SHAPE /paths/~1api~1v1/get/parameters');
  });

  test('operations are ordered by code point, the same on every machine', () => {
    const doc = fixtureDocument();
    const op = paths(doc)['/api/v1']?.get as Doc;
    paths(doc)['/api/v1/items/{id}'] = {
      get: {
        ...op,
        operationId: 'byId',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      },
      delete: {
        ...op,
        operationId: 'remove',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      },
    };
    paths(doc)['/api/v1/items/all'] = { get: { ...op, operationId: 'all' } };
    expect(analyseDocument(doc).operations.map((o) => `${o.method} ${o.path}`)).toEqual([
      'GET /api/v1',
      'GET /api/v1/items/all',
      'DELETE /api/v1/items/{id}',
      'GET /api/v1/items/{id}',
    ]);
  });
});

describe('analyseDocument, references, security forms, envelopes and path shapes', () => {
  test('OAS_REF and OAS_SHAPE: a response referencing a schema, a success response shared from components, a data reference to a response component', () => {
    const doc = fixtureDocument();
    const responses = paths(doc)['/api/v1']?.get?.responses as Doc;
    responses['401'] = { $ref: '#/components/schemas/ErrorEnvelope' };
    responses['201'] = { $ref: '#/components/responses/Unauthorized' };
    const data = fixtureDocument();
    const ok = ((paths(data)['/api/v1']?.get?.responses as Doc)['200'] as Doc).content as Doc;
    (((ok['application/json'] as Doc).schema as Doc).properties as Doc).data = {
      $ref: '#/components/responses/Unauthorized',
    };
    expect(codes(doc)).toEqual(
      expect.arrayContaining([
        'OAS_REF /paths/~1api~1v1/get/responses/401/$ref',
        'OAS_SHAPE /paths/~1api~1v1/get/responses/201',
      ]),
    );
    expect(codes(data)).toContain(
      'OAS_REF /paths/~1api~1v1/get/responses/200/content/application~1json/schema/properties/data/$ref',
    );
  });

  test('OAS_SECURITY: optional or alternative requirements and a requirement naming two schemes are refused', () => {
    for (const security of [[{ bearerAuth: [] }, {}], [{}], [{ bearerAuth: [], other: [] }]]) {
      const doc = fixtureDocument();
      (paths(doc)['/api/v1']?.get as Doc).security = security;
      expect(
        codes(doc).some((c) => c.startsWith('OAS_SECURITY /paths/~1api~1v1/get/security')),
        JSON.stringify(security),
      ).toBe(true);
    }
  });

  test('a success body must be the full envelope; a collection of *Response components is accepted', () => {
    const bare = fixtureDocument();
    const okOf = (doc: Doc): Doc =>
      (((paths(doc)['/api/v1']?.get?.responses as Doc)['200'] as Doc).content as Doc)[
        'application/json'
      ] as Doc;
    okOf(bare).schema = { $ref: '#/components/schemas/ApiIdentityResponse' };
    expect(codes(bare)).toContain(
      'OAS_DTO_NAME /paths/~1api~1v1/get/responses/200/content/application~1json/schema',
    );
    const noMeta = fixtureDocument();
    const schema = okOf(noMeta).schema as Doc;
    schema.required = ['data'];
    delete (schema.properties as Doc).meta;
    expect(codes(noMeta)).toEqual(
      expect.arrayContaining([
        'OAS_SHAPE /paths/~1api~1v1/get/responses/200/content/application~1json/schema/required',
        'OAS_SHAPE /paths/~1api~1v1/get/responses/200/content/application~1json/schema/properties/meta',
      ]),
    );
    const list = fixtureDocument();
    ((okOf(list).schema as Doc).properties as Doc).data = {
      type: 'array',
      items: { $ref: '#/components/schemas/ApiIdentityResponse' },
    };
    expect(codes(list)).toEqual([]);
  });

  test('OAS_PATH: two paths that differ only in parameter names are refused', () => {
    const doc = fixtureDocument();
    const op = paths(doc)['/api/v1']?.get as Doc;
    const param = (name: string): Doc[] => [
      { name, in: 'path', required: true, schema: { type: 'string' } },
    ];
    (paths(doc) as Doc)['/api/v1/things/{id}'] = {
      get: { ...op, operationId: 'a', parameters: param('id') },
    };
    (paths(doc) as Doc)['/api/v1/things/{thingId}'] = {
      delete: { ...op, operationId: 'b', parameters: param('thingId') },
    };
    expect(codes(doc)).toContain('OAS_PATH /paths/~1api~1v1~1things~1{thingId}');
  });
});

describe('analyseDocument, idempotent operations (FIX-API-003)', () => {
  test('a required Idempotency-Key header marks the operation idempotent; an optional one is refused', () => {
    const doc = fixtureDocument();
    const op = paths(doc)['/api/v1']?.get as Doc;
    const key = (required: boolean): Doc => ({
      name: 'Idempotency-Key',
      in: 'header',
      required,
      schema: { type: 'string' },
    });
    (paths(doc) as Doc)['/api/v1/things'] = {
      post: {
        ...op,
        operationId: 'createThing',
        security: [{ bearerAuth: [] }],
        parameters: [key(true)],
      },
      put: {
        ...op,
        operationId: 'replaceThing',
        security: [{ bearerAuth: [] }],
        parameters: [key(false)],
      },
    };
    const analysis = analyseDocument(doc);
    expect(analysis.operations.find((o) => o.operationId === 'createThing')?.idempotent).toBe(true);
    expect(analysis.operations.find((o) => o.operationId === 'replaceThing')?.idempotent).toBe(
      false,
    );
    expect(analysis.operations.find((o) => o.operationId === 'getApiRoot')?.idempotent).toBe(false);
    expect(codes(doc)).toContain('OAS_SHAPE /paths/~1api~1v1~1things/put/parameters/0/required');
    // FIX-DIAG-013: an operation no client repeats by itself, only where a key exists
    const things = (paths(doc) as Record<string, { post: Doc; put: Doc }>)['/api/v1/things'];
    if (things === undefined) throw new Error('no things');
    expect(analysis.operations.find((o) => o.operationId === 'createThing')).not.toHaveProperty(
      'singleAttempt',
    );
    const marks = () => codes(doc).filter((code) => code.endsWith('x-fixora-single-attempt'));
    things.post['x-fixora-single-attempt'] = true;
    expect(marks()).toEqual([]);
    expect(
      analyseDocument(doc).operations.find((o) => o.operationId === 'createThing')?.singleAttempt,
    ).toBe(true);
    things.post['x-fixora-single-attempt'] = 'yes';
    things.put['x-fixora-single-attempt'] = true;
    expect(marks()).toEqual([
      'OAS_SHAPE /paths/~1api~1v1~1things/post/x-fixora-single-attempt',
      'OAS_SHAPE /paths/~1api~1v1~1things/put/x-fixora-single-attempt',
    ]);
    const misplaced = fixtureDocument();
    (paths(misplaced) as Doc)['/api/v1/items'] = {
      parameters: [key(true)],
      post: { ...op, operationId: 'createItem', security: [{ bearerAuth: [] }] },
    };
    (paths(misplaced) as Doc)['/api/v1/reads'] = {
      get: { ...op, operationId: 'readThing', parameters: [key(true)] },
    };
    expect(codes(misplaced)).toEqual(
      expect.arrayContaining([
        'OAS_SHAPE /paths/~1api~1v1~1items/parameters/0/name',
        'OAS_SHAPE /paths/~1api~1v1~1reads/get/parameters',
      ]),
    );
  });
});

describe('analyseDocument, versioned operations (FIX-API-004)', () => {
  test('a request requiring expected_version marks the operation versioned, and it must declare a 409', () => {
    const doc = fixtureDocument();
    const op = paths(doc)['/api/v1']?.get as Doc;
    (components(doc).schemas as Doc).RenameThingRequest = {
      type: 'object',
      required: ['name', 'expected_version'],
      properties: { name: { type: 'string' }, expected_version: { type: 'integer', minimum: 1 } },
    };
    const body = {
      required: true,
      content: {
        'application/json': { schema: { $ref: '#/components/schemas/RenameThingRequest' } },
      },
    };
    (paths(doc) as Doc)['/api/v1/things'] = {
      patch: {
        ...op,
        operationId: 'renameThing',
        requestBody: body,
        responses: {
          ...(op.responses as Doc),
          '409': { $ref: '#/components/responses/Unauthorized' },
        },
      },
      put: { ...op, operationId: 'replaceThing', requestBody: body },
    };
    const analysis = analyseDocument(doc);
    expect(analysis.operations.find((o) => o.operationId === 'renameThing')?.versioned).toBe(true);
    expect(analysis.operations.find((o) => o.operationId === 'getApiRoot')?.versioned).toBe(false);
    expect(codes(doc)).toContain('OAS_ERROR_RESPONSE /paths/~1api~1v1~1things/put/responses');
    expect(codes(doc).filter((c) => c.includes('/patch/responses'))).toEqual([]);
  });

  test('expected_version required through an allOf member, inline or referenced, is versioned too', () => {
    const doc = fixtureDocument();
    const op = paths(doc)['/api/v1']?.get as Doc;
    const schemas = components(doc).schemas as Doc;
    schemas.VersionedRequest = {
      type: 'object',
      required: ['expected_version'],
      properties: { expected_version: { type: 'integer', minimum: 1 } },
    };
    schemas.ArchiveThingRequest = { allOf: [{ $ref: '#/components/schemas/VersionedRequest' }] };
    schemas.CloseThingRequest = {
      allOf: [
        { $ref: '#/components/schemas/CloseThingRequest' },
        { required: ['expected_version'] },
      ],
    };
    const bodyOf = (name: string) => ({
      required: true,
      content: { 'application/json': { schema: { $ref: `#/components/schemas/${name}` } } },
    });
    (paths(doc) as Doc)['/api/v1/things'] = {
      post: { ...op, operationId: 'archiveThing', requestBody: bodyOf('ArchiveThingRequest') },
      patch: { ...op, operationId: 'closeThing', requestBody: bodyOf('CloseThingRequest') },
    };
    const analysis = analyseDocument(doc);
    for (const id of ['archiveThing', 'closeThing'])
      expect(analysis.operations.find((o) => o.operationId === id)?.versioned, id).toBe(true);
    expect(codes(doc)).toContain('OAS_ERROR_RESPONSE /paths/~1api~1v1~1things/post/responses');
    expect(codes(doc)).toContain('OAS_ERROR_RESPONSE /paths/~1api~1v1~1things/patch/responses');
  });
});

describe('analyseDocument, webhook operations (FIX-API-005)', () => {
  test('a webhook is a POST with security [], a 401 and no request body; anything else is refused', () => {
    const doc = fixtureDocument();
    const op = paths(doc)['/api/v1']?.get as Doc;
    const unauthorized = { $ref: '#/components/responses/Unauthorized' };
    const webhook = (overrides: Doc): Doc => ({
      ...op,
      security: [],
      responses: { ...(op.responses as Doc), '401': unauthorized },
      ...overrides,
    });
    (paths(doc) as Doc)['/webhooks/payments/acme'] = {
      post: webhook({ operationId: 'receiveAcme' }),
    };
    expect(codes(doc).filter((c) => c.includes('~1webhooks'))).toEqual([]);

    (paths(doc) as Doc)['/webhooks/payments/acme'] = {
      get: webhook({ operationId: 'readAcme' }),
      post: webhook({
        operationId: 'receiveAcme',
        responses: Object.fromEntries(
          Object.entries(op.responses as Doc).filter(([status]) => status !== '401'),
        ),
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
          },
        },
      }),
    };
    (paths(doc) as Doc)['/webhooks/messaging/sms'] = {
      post: webhook({ operationId: 'receiveSms', security: undefined }),
    };
    const found = codes(doc).filter((c) => c.includes('~1webhooks'));
    expect(found).toEqual(
      expect.arrayContaining([
        'OAS_SHAPE /paths/~1webhooks~1payments~1acme/get',
        'OAS_ERROR_RESPONSE /paths/~1webhooks~1payments~1acme/post/responses',
        'OAS_SHAPE /paths/~1webhooks~1payments~1acme/post/requestBody',
      ]),
    );
    expect(
      found.some(
        (c) =>
          c.startsWith('OAS_SECURITY /paths/~1webhooks~1messaging~1sms') ||
          c.startsWith('OAS_SHAPE /paths/~1webhooks~1messaging~1sms'),
      ),
    ).toBe(true);
  });
});

describe('analyseDocument, stream operations (FIX-API-006)', () => {
  const sse = {
    description: 'The status stream',
    content: { 'text/event-stream': { schema: { type: 'string' } } },
  };
  const ref = (name: string) => ({ $ref: `#/components/responses/${name}` });

  test('a stream is an authenticated GET ending in /events whose 200 is text/event-stream, declaring 401, 403 and 503', () => {
    const doc = fixtureDocument();
    const op = paths(doc)['/api/v1']?.get as Doc;
    const responses = {
      ...(op.responses as Doc),
      '200': sse,
      '401': ref('Unauthorized'),
      '403': ref('Unauthorized'),
      '503': ref('Unauthorized'),
    };
    (paths(doc) as Doc)['/api/v1/work-orders/{id}/events'] = {
      get: {
        ...op,
        operationId: 'watchWorkOrder',
        'x-fixora-stream': 'sse',
        security: [{ bearerAuth: [] }],
        responses,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      },
    };
    const analysis = analyseDocument(doc);
    expect(analysis.operations.find((o) => o.operationId === 'watchWorkOrder')?.stream).toBe(true);
    expect(analysis.operations.find((o) => o.operationId === 'getApiRoot')?.stream).toBe(false);
    expect(codes(doc).filter((c) => c.includes('events'))).toEqual([]);
  });

  test('x-fixora-error-codes publishes an operation error catalog: distinct codes in the grammar, summarised in code-point order (FIX-ID-002 D13)', () => {
    const doc = fixtureDocument();
    const op = paths(doc)['/api/v1']?.get as Doc;
    op['x-fixora-error-codes'] = [
      'TEST_THING_NOT_FOUND',
      'AUTH_REQUIRED',
      'API_ACTOR_NOT_REGISTERED',
    ];
    const analysis = analyseDocument(doc);
    expect(analysis.findings).toEqual([]);
    expect(analysis.operations[0]?.errorCodes).toEqual([
      'API_ACTOR_NOT_REGISTERED',
      'AUTH_REQUIRED',
      'TEST_THING_NOT_FOUND',
    ]);
    for (const bad of [
      [],
      'AUTH_REQUIRED',
      ['auth_required'],
      ['AUTH__REQUIRED'],
      ['_AUTH'],
      ['AUTH_REQUIRED', 'AUTH_REQUIRED'],
      [1],
    ]) {
      op['x-fixora-error-codes'] = bad;
      expect(codes(doc), JSON.stringify(bad)).toEqual([
        'OAS_SHAPE /paths/~1api~1v1/get/x-fixora-error-codes',
      ]);
      expect(analyseDocument(doc).operations[0]?.errorCodes).toEqual([]);
    }
  });

  test('anything else is refused, and event-stream content outside a stream operation stays refused', () => {
    const doc = fixtureDocument();
    const op = paths(doc)['/api/v1']?.get as Doc;
    (paths(doc) as Doc)['/api/v1/work-orders/{id}/feed'] = {
      get: {
        ...op,
        operationId: 'badStream',
        'x-fixora-stream': 'websocket',
        security: [],
        responses: {
          ...(op.responses as Doc),
          '200': {
            description: 'x',
            content: { 'application/json': { schema: { type: 'string' } } },
          },
        },
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      },
    };
    (paths(doc) as Doc)['/api/v1/silent/events'] = {
      get: {
        ...op,
        operationId: 'silentStream',
        'x-fixora-stream': 'sse',
        security: [{ bearerAuth: [] }],
        responses: {
          '401': ref('Unauthorized'),
          '403': ref('Unauthorized'),
          '503': ref('Unauthorized'),
        },
      },
    };
    (paths(doc) as Doc)['/api/v1/plain/events'] = {
      get: { ...op, operationId: 'unmarked', responses: { ...(op.responses as Doc), '200': sse } },
    };
    const found = codes(doc);
    expect(found).toEqual(
      expect.arrayContaining([
        'OAS_SHAPE /paths/~1api~1v1~1work-orders~1{id}~1feed/get/x-fixora-stream',
        'OAS_SHAPE /paths/~1api~1v1~1work-orders~1{id}~1feed/get',
        'OAS_ERROR_RESPONSE /paths/~1api~1v1~1work-orders~1{id}~1feed/get/responses',
        'OAS_SHAPE /paths/~1api~1v1~1work-orders~1{id}~1feed/get/responses/200',
      ]),
    );
    expect(found).toContain('OAS_SHAPE /paths/~1api~1v1~1silent~1events/get/responses');
    expect(
      found.some((c) =>
        c.startsWith('OAS_SHAPE /paths/~1api~1v1~1plain~1events/get/responses/200'),
      ),
    ).toBe(true);
  });
});

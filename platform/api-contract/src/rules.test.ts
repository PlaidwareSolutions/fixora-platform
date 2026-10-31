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
      { operationId: 'getApiRoot', method: 'GET', path: '/api/v1', security: [] },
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
      post: { ...route('g'), responses: op.responses },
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
              'application/json': { schema: { $ref: '#/components/schemas/ThingResponse' } },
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

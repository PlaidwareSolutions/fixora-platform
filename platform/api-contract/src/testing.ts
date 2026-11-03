/**
 * @fixora/platform-api-contract/testing (FIX-API-002).
 *
 * A fixture repository for the tests of this package and of the deployables' contract tests: a
 * temporary directory with `pnpm-workspace.yaml`, `contracts/api/openapi.yaml` and, on request,
 * current, stale or missing generated artefacts. The same loader and rules as the real tree, so a
 * fixture that would fail on disk fails here too. Test-only by contract; the lint preset refuses
 * the import outside test files. JSON is valid YAML, so a test may mutate `fixtureDocument()` and
 * write it with `JSON.stringify`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generatedArtefacts } from './generate.js';
import { CONTRACT_PATH, GENERATED_DIRECTORY } from './load.js';
import { analyseDocument } from './rules.js';

const errorResponse = (description: string): Record<string, unknown> => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } },
});

/** A minimal valid document with the one operation of FIX-API-001, as a fresh mutable object. */
export function fixtureDocument(): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: { title: 'Fixora API (fixture)', version: '1.0.0' },
    paths: {
      '/api/v1': {
        get: {
          operationId: 'getApiRoot',
          security: [],
          responses: {
            '200': {
              description: 'The API identity.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['data', 'meta'],
                    additionalProperties: false,
                    properties: {
                      data: { $ref: '#/components/schemas/ApiIdentityResponse' },
                      meta: { $ref: '#/components/schemas/ResponseMeta' },
                    },
                  },
                },
              },
            },
            '401': { $ref: '#/components/responses/Unauthorized' },
            '500': { $ref: '#/components/responses/InternalError' },
          },
        },
      },
    },
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
      schemas: {
        ResponseMeta: {
          type: 'object',
          required: ['request_id', 'correlation_id'],
          additionalProperties: false,
          properties: {
            request_id: { type: 'string', format: 'uuid' },
            correlation_id: { type: 'string', format: 'uuid' },
          },
        },
        ErrorBody: {
          type: 'object',
          required: ['code', 'message', 'retryable'],
          additionalProperties: false,
          properties: {
            code: { type: 'string' },
            message: { type: 'string' },
            retryable: { type: 'boolean' },
            details: { type: 'object' },
          },
        },
        ErrorEnvelope: {
          type: 'object',
          required: ['error', 'meta'],
          additionalProperties: false,
          properties: {
            error: { $ref: '#/components/schemas/ErrorBody' },
            meta: { $ref: '#/components/schemas/ResponseMeta' },
          },
        },
        ApiIdentityResponse: {
          type: 'object',
          required: ['service_name', 'api_version'],
          additionalProperties: false,
          properties: { service_name: { type: 'string' }, api_version: { type: 'string' } },
        },
      },
      responses: {
        Unauthorized: errorResponse('The credential was refused.'),
        InternalError: errorResponse('An unexpected failure.'),
      },
    },
  };
}

export interface FixtureRepositoryOptions {
  /** The document, as an object (written as JSON, which is valid YAML) or as YAML text; the fixture document by default. */
  readonly document?: Record<string, unknown> | string;
  /** Whether the generated artefacts are written current, written stale, or left out; `current` by default. */
  readonly generated?: 'current' | 'stale' | 'missing';
}

export interface FixtureRepository {
  /** The temporary repository root. */
  readonly root: string;
  remove(): void;
}

/** Writes a fixture repository into a fresh temporary directory. */
export function createFixtureRepository(options: FixtureRepositoryOptions = {}): FixtureRepository {
  const root = mkdtempSync(join(tmpdir(), 'fixora-api-contract-'));
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages: []\n');
  const document = options.document ?? fixtureDocument();
  const text = typeof document === 'string' ? document : `${JSON.stringify(document, null, 2)}\n`;
  mkdirSync(join(root, 'contracts', 'api'), { recursive: true });
  writeFileSync(join(root, CONTRACT_PATH), text);
  const generated = options.generated ?? 'current';
  if (generated !== 'missing' && typeof document !== 'string') {
    const directory = join(root, GENERATED_DIRECTORY);
    mkdirSync(directory, { recursive: true });
    for (const [file, content] of generatedArtefacts(
      document,
      analyseDocument(document).operations,
    )) {
      writeFileSync(join(directory, file), generated === 'stale' ? `${content}\n` : content);
    }
  }
  return {
    root,
    remove() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/**
 * The response-schema checker of the integration suites (FIX-ID-002 decision D13): a body against
 * the schema its operation declares for the status, refusing any keyword it does not implement.
 */
export { ResponseSchemaMismatch, assertResponseMatchesSchema } from './response-schema.js';

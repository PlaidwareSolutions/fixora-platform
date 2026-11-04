import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ClientGenerationError, generatedClientArtefacts, renderSchema } from './client.js';
import { analyseContract } from './load.js';
import type { OperationSummary } from './rules.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const text = readFileSync(resolve(root, 'contracts/api/openapi.yaml'), 'utf8');

describe('the generated client (FIX-HO-001 D1, AC-01)', () => {
  it('is a pure function of the document: two runs are byte-equal', () => {
    const analysis = analyseContract({ text });
    const first = generatedClientArtefacts(analysis.document, analysis.operations);
    const second = generatedClientArtefacts(analysis.document, analysis.operations);
    expect([...first.keys()]).toEqual(['types.ts', 'operations.ts']);
    for (const [file, content] of first) expect(second.get(file)).toBe(content);
    expect(first.get('types.ts')).not.toMatch(/\r|\d{4}-\d{2}-\d{2}T/);
  });

  it('renders every accepted schema form', () => {
    const pointer = '/components/schemas/X';
    expect(renderSchema({ type: 'string', format: 'uuid', pattern: '^a' }, pointer)).toBe('string');
    expect(renderSchema({ type: ['string', 'null'] }, pointer)).toBe('string | null');
    expect(renderSchema({ type: ['string', 'number', 'boolean'] }, pointer)).toBe(
      'string | number | boolean',
    );
    expect(renderSchema({ type: 'integer', minimum: 1, maximum: 9 }, pointer)).toBe('number');
    expect(renderSchema({ enum: ['A', 'B'] }, pointer)).toBe('"A" | "B"');
    expect(renderSchema({ const: 'v1' }, pointer)).toBe('"v1"');
    expect(renderSchema({ $ref: '#/components/schemas/Other' }, pointer)).toBe('Other');
    expect(
      renderSchema({ oneOf: [{ $ref: '#/components/schemas/A' }, { type: 'null' }] }, pointer),
    ).toBe('A | null');
    expect(renderSchema({ type: 'array', items: { type: 'string' }, minItems: 1 }, pointer)).toBe(
      'readonly string[]',
    );
    expect(renderSchema({ type: 'array', items: { enum: ['a', 'b'] } }, pointer)).toBe(
      'ReadonlyArray<"a" | "b">',
    );
    expect(renderSchema({ type: 'object' }, pointer)).toBe('Readonly<Record<string, unknown>>');
    expect(
      renderSchema(
        {
          type: 'object',
          required: ['a'],
          additionalProperties: false,
          properties: {
            a: { type: 'string' },
            'b-c': { type: 'object', properties: { d: { type: 'boolean' } } },
          },
        },
        pointer,
      ),
    ).toBe('{\n  readonly a: string;\n  readonly "b-c"?: {\n    readonly d?: boolean;\n  };\n}');
  });

  it('throws on a keyword outside the closed vocabulary, naming where', () => {
    expect(() => renderSchema({ type: 'object', properties: { a: { allOf: [] } } }, '/x')).toThrow(
      ClientGenerationError,
    );
    expect(() => renderSchema({ $ref: 'https://example.test/a' }, '/x')).toThrow(
      /components\/schemas/,
    );
  });

  it('reports a stale or missing client file and an unsupported form as findings', () => {
    const analysis = analyseContract({ text });
    const files = generatedClientArtefacts(analysis.document, analysis.operations);
    const stale = analyseContract({
      text,
      generatedClient: new Map([
        ['types.ts', `${files.get('types.ts') ?? ''}// edited\n`],
        ['operations.ts', undefined],
      ]),
    });
    expect(stale.findings.map((finding) => [finding.code, finding.pointer])).toEqual([
      ['OAS_GENERATED_STALE', 'packages/api-client/src/generated/types.ts'],
      ['OAS_GENERATED_STALE', 'packages/api-client/src/generated/operations.ts'],
    ]);
    const current = analyseContract({ text, generatedClient: new Map(files) });
    expect(current.findings).toEqual([]);
  });

  it('carries path and query parameters, statuses and the idempotency flag of each operation', () => {
    const analysis = analyseContract({ text });
    const operations =
      generatedClientArtefacts(analysis.document, analysis.operations).get('operations.ts') ?? '';
    const entry = (id: string): string => {
      const start = operations.indexOf(`  ${id}: {\n`);
      return operations.slice(start, operations.indexOf('\n  },', start));
    };
    expect(entry('registerUser')).toContain('method: "POST",');
    expect(entry('registerUser')).toContain('idempotent: true,');
    expect(entry('registerUser')).toContain('successStatuses: [200, 201],');
    expect(entry('getHousehold')).toContain('pathParams: ["householdId"],');
    expect(entry('checkServiceability')).toContain('queryParams: ["postal_code"],');
  });

  it('refuses a non-scalar query parameter', () => {
    const document = {
      paths: {
        '/api/v1/x': {
          get: {
            parameters: [{ name: 'q', in: 'query', schema: { type: 'object' } }],
            responses: {},
          },
        },
      },
    };
    const summary: OperationSummary = {
      operationId: 'x',
      method: 'GET',
      path: '/api/v1/x',
      security: [],
      idempotent: false,
      versioned: false,
      stream: false,
      errorCodes: [],
    };
    expect(() => generatedClientArtefacts(document, [summary])).toThrow(/scalar/);
  });
});

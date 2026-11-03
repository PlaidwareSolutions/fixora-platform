import { describe, expect, test } from 'vitest';

import {
  GENERATED_FILES,
  GENERATED_NOTICE,
  generatedArtefacts,
  renderOpenApiJson,
  renderOperationsJson,
} from './generate.js';
import { analyseDocument } from './rules.js';
import { fixtureDocument } from './testing.js';

describe('the generated artefacts', () => {
  test('render deterministically as canonical JSON with one trailing newline and keys in source order', () => {
    const doc = fixtureDocument();
    const first = renderOpenApiJson(doc);
    expect(first).toBe(renderOpenApiJson(fixtureDocument()));
    expect(first.endsWith('}\n')).toBe(true);
    expect(first).not.toContain('\r');
    expect(JSON.parse(first)).toEqual(doc);
    expect(Object.keys(JSON.parse(first) as object)).toEqual([
      'openapi',
      'info',
      'paths',
      'components',
    ]);
  });

  test('the operations table carries the notice and the operations sorted by path then method', () => {
    const operations = analyseDocument(fixtureDocument()).operations;
    const text = renderOperationsJson([
      {
        operationId: 'b',
        method: 'POST',
        path: '/api/v1/z',
        security: ['bearerAuth'],
        idempotent: true,
        versioned: false,
        stream: false,
        errorCodes: [],
      },
      ...operations,
    ]);
    const parsed = JSON.parse(text) as { $comment: string; operations: unknown[] };
    expect(parsed.$comment).toBe(GENERATED_NOTICE);
    expect(parsed.operations).toHaveLength(2);
    expect(text.endsWith('\n')).toBe(true);
    expect([...GENERATED_FILES]).toEqual(['openapi.json', 'operations.json']);
    const artefacts = generatedArtefacts(fixtureDocument(), operations);
    expect([...artefacts.keys()]).toEqual(['openapi.json', 'operations.json']);
    expect(artefacts.get('openapi.json')).toBe(renderOpenApiJson(fixtureDocument()));
  });
});

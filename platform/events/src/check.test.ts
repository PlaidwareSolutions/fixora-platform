import { describe, expect, test } from 'vitest';

import { type ContractTree, buildEventContracts } from './check.js';
import { EventContractsError } from './errors.js';
import { fixtureEnvelope, fixtureTree, withFiles } from './test-support/fixtures.js';

const SCHEMA = 'fixture/thing_happened.v1.schema.json';
const EXAMPLES = 'fixture/thing_happened.v1.examples.json';

function findingsOf(tree: ContractTree): string[] {
  try {
    buildEventContracts(tree);
    return [];
  } catch (error) {
    if (!(error instanceof EventContractsError)) throw error;
    return error.findings.map((finding) => `${finding.code} ${finding.path}`);
  }
}

const schemaDocument = (tree: ContractTree): Record<string, unknown> => {
  const file = tree.files.get(SCHEMA);
  if (file?.kind !== 'json') throw new Error('fixture schema missing');
  return file.document as Record<string, unknown>;
};

const replaceSchema = (tree: ContractTree, edit: (schema: Record<string, unknown>) => void) =>
  withFiles(tree, (files) => {
    const schema = structuredClone(schemaDocument(tree));
    edit(schema);
    files.set(SCHEMA, { kind: 'json', document: schema });
  });

describe('buildEventContracts', () => {
  test('a valid fixture tree loads: one registered, one pending, frozen', async () => {
    const contracts = buildEventContracts(await fixtureTree());
    expect(contracts.summary).toEqual({ cataloged: 2, registered: 1, pending: 1 });
    expect(contracts.registered.map((entry) => entry.event_type)).toEqual([
      'fixora.fixture.thing_happened',
    ]);
    expect(Object.isFrozen(contracts)).toBe(true);
    expect(Object.isFrozen(contracts.catalog)).toBe(true);
    expect(Object.isFrozen(contracts.registered)).toBe(true);
    expect(Object.isFrozen(contracts.summary)).toBe(true);
  });

  test('the error lists every finding at once', async () => {
    const tree = await fixtureTree();
    const broken = withFiles(tree, (files) => {
      files.delete(EXAMPLES);
      files.set('fixture/orphan.v1.schema.json', { kind: 'json', document: {} });
    });
    expect(findingsOf(broken)).toEqual([
      `EVT_EXAMPLE_INVALID fixture/contracts/${EXAMPLES}`,
      'EVT_SCHEMA_UNREGISTERED fixture/contracts/fixture/orphan.v1.schema.json',
    ]);
  });
});

describe('asynchronous schemas never reach the synchronous validator', () => {
  /** Runs `body` and returns every unhandled rejection raised while it and its promises settle. */
  async function unhandledDuring(body: () => unknown): Promise<unknown[]> {
    const rejections: unknown[] = [];
    const record = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', record);
    try {
      await body();
      await new Promise((settle) => setTimeout(settle, 20));
    } finally {
      process.off('unhandledRejection', record);
    }
    return rejections;
  }

  test('a payload schema declaring $async cannot load, so its invalid example cannot pass', async () => {
    const tree = replaceSchema(
      withFiles(await fixtureTree(), (files) => {
        files.set(EXAMPLES, {
          kind: 'json',
          document: {
            examples: [
              {
                name: 'missing-required',
                description: 'Lacks the required thing_id.',
                event: fixtureEnvelope({ payload: {} }),
              },
            ],
          },
        });
      }),
      (schema) => {
        schema.$async = true;
      },
    );
    let findings: string[] = [];
    const rejections = await unhandledDuring(() => {
      findings = findingsOf(tree);
    });
    expect(findings).toContain(`EVT_SCHEMA_INVALID fixture/contracts/${SCHEMA}#/$async`);
    expect(findings).toHaveLength(1);
    expect(rejections).toEqual([]);
  });

  test('$async anywhere in a payload or the envelope schema is refused', async () => {
    const nested = replaceSchema(await fixtureTree(), (schema) => {
      (schema.properties as Record<string, Record<string, unknown>>).thing_id = {
        $async: true,
        type: 'string',
      };
    });
    expect(findingsOf(nested)).toEqual([
      `EVT_SCHEMA_INVALID fixture/contracts/${SCHEMA}#/properties/thing_id/$async`,
    ]);
    const tree = await fixtureTree();
    const envelope = {
      ...tree,
      envelopeSchema: {
        ...tree.envelopeSchema,
        document: { ...(tree.envelopeSchema.document as Record<string, unknown>), $async: true },
      },
    };
    expect(findingsOf(envelope)).toEqual([
      'EVT_SCHEMA_INVALID fixture/contracts/envelope.v1.schema.json#/$async',
    ]);
  });
});

describe('EVT_SCHEMA_UNREGISTERED: every contract file belongs to a registry entry', () => {
  test('an orphan schema and orphan examples fail', async () => {
    const tree = withFiles(await fixtureTree(), (files) => {
      files.set('fixture/thing_pending.v1.schema.json', { kind: 'json', document: {} });
      files.set('fixture/thing_pending.v1.examples.json', { kind: 'json', document: {} });
      files.set('stray.schema.json', { kind: 'json', document: {} });
      files.set('fixture/notes.txt', { kind: 'other' });
    });
    expect(findingsOf(tree)).toEqual([
      'EVT_SCHEMA_UNREGISTERED fixture/contracts/fixture/thing_pending.v1.schema.json',
      'EVT_SCHEMA_UNREGISTERED fixture/contracts/fixture/thing_pending.v1.examples.json',
      'EVT_SCHEMA_UNREGISTERED fixture/contracts/stray.schema.json',
      'EVT_SCHEMA_UNREGISTERED fixture/contracts/fixture/notes.txt',
    ]);
  });

  test('README.md files are documentation, not contracts', async () => {
    const tree = withFiles(await fixtureTree(), (files) => {
      files.set('README.md', { kind: 'other' });
      files.set('fixture/README.md', { kind: 'other' });
    });
    expect(findingsOf(tree)).toEqual([]);
  });
});

describe('EVT_SCHEMA_INVALID: payload schemas are closed, strict, local and correctly identified', () => {
  test('a missing or unreadable payload schema', async () => {
    const tree = await fixtureTree();
    expect(findingsOf(withFiles(tree, (files) => files.delete(SCHEMA)))).toEqual([
      `EVT_SCHEMA_INVALID fixture/contracts/${SCHEMA}`,
    ]);
    expect(
      findingsOf(
        withFiles(tree, (files) =>
          files.set(SCHEMA, { kind: 'invalid', reason: 'not readable JSON' }),
        ),
      ),
    ).toEqual([`EVT_SCHEMA_INVALID fixture/contracts/${SCHEMA}`]);
  });

  test('a wrong $id', async () => {
    const tree = replaceSchema(await fixtureTree(), (schema) => {
      schema.$id = 'https://example.com/thing.json';
    });
    expect(findingsOf(tree)).toEqual([`EVT_SCHEMA_INVALID fixture/contracts/${SCHEMA}#/$id`]);
  });

  test('an open additionalProperties or a non-object type', async () => {
    const open = replaceSchema(await fixtureTree(), (schema) => {
      schema.additionalProperties = true;
    });
    expect(findingsOf(open)).toEqual([`EVT_SCHEMA_INVALID fixture/contracts/${SCHEMA}#`]);
    const array = replaceSchema(await fixtureTree(), (schema) => {
      delete schema.additionalProperties;
      delete schema.required;
      delete schema.properties;
      schema.type = 'array';
    });
    expect(findingsOf(array)).toEqual([`EVT_SCHEMA_INVALID fixture/contracts/${SCHEMA}#`]);
  });

  test('a remote $ref is rejected before compilation', async () => {
    const tree = replaceSchema(await fixtureTree(), (schema) => {
      (schema.properties as Record<string, unknown>).thing_id = {
        $ref: 'https://example.com/uuid.json',
      };
    });
    expect(findingsOf(tree)).toEqual([
      `EVT_SCHEMA_INVALID fixture/contracts/${SCHEMA}#/properties/thing_id/$ref`,
    ]);
  });

  test('an unknown format or keyword fails strict compilation', async () => {
    const format = replaceSchema(await fixtureTree(), (schema) => {
      (schema.properties as Record<string, unknown>).thing_id = { type: 'string', format: 'email' };
    });
    expect(findingsOf(format)).toEqual([`EVT_SCHEMA_INVALID fixture/contracts/${SCHEMA}`]);
    const keyword = replaceSchema(await fixtureTree(), (schema) => {
      schema.sensitivity = 'high';
    });
    expect(findingsOf(keyword)).toEqual([`EVT_SCHEMA_INVALID fixture/contracts/${SCHEMA}`]);
  });

  test('the envelope and registry schemas are checked the same way', async () => {
    const tree = await fixtureTree();
    const envelope = structuredClone(tree.envelopeSchema.document) as Record<string, unknown>;
    envelope.additionalProperties = true;
    expect(
      findingsOf({ ...tree, envelopeSchema: { ...tree.envelopeSchema, document: envelope } }),
    ).toEqual(['EVT_SCHEMA_INVALID fixture/contracts/envelope.v1.schema.json#']);
    const registry = structuredClone(tree.registrySchema.document) as Record<string, unknown>;
    registry.$id = 'urn:other';
    expect(
      findingsOf({ ...tree, registrySchema: { ...tree.registrySchema, document: registry } }),
    ).toEqual(['EVT_SCHEMA_INVALID fixture/contracts/registry.schema.json#/$id']);
  });
});

describe('EVT_EXAMPLE_INVALID: canonical examples exist and validate as their own event', () => {
  const setExamples = async (document: unknown): Promise<string[]> =>
    findingsOf(
      withFiles(await fixtureTree(), (files) => files.set(EXAMPLES, { kind: 'json', document })),
    );

  test('missing examples', async () => {
    expect(findingsOf(withFiles(await fixtureTree(), (files) => files.delete(EXAMPLES)))).toEqual([
      `EVT_EXAMPLE_INVALID fixture/contracts/${EXAMPLES}`,
    ]);
  });

  test('an empty or malformed examples document', async () => {
    expect(await setExamples({ examples: [] })).toEqual([
      `EVT_EXAMPLE_INVALID fixture/contracts/${EXAMPLES}`,
    ]);
    expect(await setExamples([fixtureEnvelope()])).toEqual([
      `EVT_EXAMPLE_INVALID fixture/contracts/${EXAMPLES}`,
    ]);
    expect(
      await setExamples({ examples: [{ name: '', description: 'd', event: fixtureEnvelope() }] }),
    ).toEqual([`EVT_EXAMPLE_INVALID fixture/contracts/${EXAMPLES}#/examples/0/name`]);
    expect(
      await setExamples({
        examples: [
          { name: 'a', description: 'd', event: fixtureEnvelope() },
          { name: 'a', description: 'd', event: fixtureEnvelope() },
        ],
      }),
    ).toEqual([`EVT_EXAMPLE_INVALID fixture/contracts/${EXAMPLES}#/examples/1/name`]);
    expect(await setExamples({ examples: [{ name: 'a', event: fixtureEnvelope() }] })).toEqual([
      `EVT_EXAMPLE_INVALID fixture/contracts/${EXAMPLES}#/examples/0`,
    ]);
  });

  test('a failing example names the issue pointer inside the example', async () => {
    expect(
      await setExamples({
        examples: [{ name: 'a', description: 'd', event: fixtureEnvelope({ payload: {} }) }],
      }),
    ).toEqual([
      `EVT_EXAMPLE_INVALID fixture/contracts/${EXAMPLES}#/examples/0/event/payload/thing_id`,
    ]);
  });

  test('an example of another registered event does not count', async () => {
    const tree = await fixtureTree([
      {
        owner: 'fixture',
        constant: 'THING_HAPPENED',
        payloadSchema: { type: 'object', additionalProperties: false },
        examples: [
          fixtureEnvelope({
            event_type: 'fixora.fixture.other_thing',
            payload: {},
            metadata: { producer: 'fixture', schema: 'fixora.fixture.other_thing.v1' },
          }),
        ],
      },
      {
        owner: 'fixture',
        constant: 'OTHER_THING',
        payloadSchema: { type: 'object', additionalProperties: false },
        examples: [
          fixtureEnvelope({
            event_type: 'fixora.fixture.other_thing',
            payload: {},
            metadata: { producer: 'fixture', schema: 'fixora.fixture.other_thing.v1' },
          }),
        ],
      },
    ]);
    expect(findingsOf(tree)).toEqual([
      `EVT_EXAMPLE_INVALID fixture/contracts/${EXAMPLES}#/examples/0/event`,
    ]);
  });
});

describe('the two levels: catalog validation plus the subset rule', () => {
  test('a registry entry absent from the catalog is EVT_REGISTRY_NOT_IN_CATALOG', async () => {
    const tree = await fixtureTree();
    const catalog = structuredClone(tree.catalog.document) as { events: unknown[] };
    catalog.events = catalog.events.slice(1);
    expect(findingsOf({ ...tree, catalog: { ...tree.catalog, document: catalog } })).toEqual([
      // The contract files of the rejected entry are still claimed by it, not reported as orphans.
      'EVT_REGISTRY_NOT_IN_CATALOG fixture/contracts/registry.yaml#/events/0',
    ]);
  });

  test('catalog identities need not all be registered (PENDING is allowed)', async () => {
    const contracts = buildEventContracts(await fixtureTree());
    expect(contracts.statusOf('fixora.fixture.thing_pending', 1)).toBe('PENDING');
  });

  test('read findings from the loader are kept', async () => {
    const tree = await fixtureTree();
    expect(
      findingsOf({
        ...tree,
        findings: [{ code: 'EVT_INPUT_UNREADABLE', path: 'x', message: 'cannot be read' }],
      }),
    ).toEqual(['EVT_INPUT_UNREADABLE x']);
  });
});

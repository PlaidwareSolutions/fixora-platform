import type { ApiContract } from '@fixora/platform-api-contract';

/**
 * FIX-PROD-005 (the log search): one request per operation, made from the contract alone. Every text
 * the contract lets a caller choose freely holds the given marker, so a search for the marker finds
 * whatever a caller typed, whichever operation took it. A value with a fixed form (a list of
 * choices, an id, a date, a pattern) is made in that form and cannot hold the marker.
 */
type Node = Readonly<Record<string, unknown>>;

export interface ContractRequest {
  /** The path values by name. */
  readonly path: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, string>>;
  readonly body: unknown;
  /** How many texts of the body and the query hold the marker. */
  readonly marked: number;
}

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function createContractRequests(contract: ApiContract, marker: string) {
  const document = contract.document as Node;
  const paths = document.paths as Readonly<Record<string, Node>>;

  const resolve = (value: unknown): Node => {
    let node = isNode(value) ? value : {};
    while (typeof node.$ref === 'string') {
      const found: unknown = node.$ref
        .replace(/^#\//, '')
        .split('/')
        .reduce<unknown>((at, key) => (isNode(at) ? at[key] : undefined), document);
      if (!isNode(found)) throw new Error('a reference of the contract leads nowhere');
      node = found;
    }
    return node;
  };

  function text(schema: Node, id: string, count: () => void): string {
    if (schema.format === 'uuid') return id;
    if (schema.format === 'date-time') return '2027-01-04T15:00:00.000Z';
    if (schema.format === 'date') return '2027-01-04';
    if (typeof schema.pattern === 'string') {
      const pattern = new RegExp(schema.pattern, 'u');
      const fits = [marker, id, 'US', 'TX', '99701', 'a', 'A', '1', 'a.b', '09:00', '2027-01-04']
        .concat('2027-01', 'America/Chicago', '1.0', 'a'.repeat(64), '+15550100000')
        .find((candidate) => pattern.test(candidate));
      if (fits === marker) count();
      return fits ?? marker;
    }
    count();
    const longest = typeof schema.maxLength === 'number' ? schema.maxLength : Infinity;
    const shortest = typeof schema.minLength === 'number' ? schema.minLength : 0;
    return marker.slice(0, longest).padEnd(shortest, 'x');
  }

  function make(value: unknown, id: string, count: () => void, depth = 0): unknown {
    const schema = resolve(value);
    if (depth > 12) return null;
    if ('const' in schema) return schema.const;
    if (Array.isArray(schema.enum)) return schema.enum[0];
    for (const choice of ['oneOf', 'anyOf'] as const) {
      const options = schema[choice];
      if (Array.isArray(options)) return make(options[0], id, count, depth + 1);
    }
    if (Array.isArray(schema.allOf)) {
      return Object.assign(
        {},
        ...schema.allOf.map((part) => make(part, id, count, depth + 1) as object),
      ) as unknown;
    }
    const type: unknown = Array.isArray(schema.type)
      ? schema.type.find((each) => each !== 'null')
      : schema.type;
    if (type === 'object' || isNode(schema.properties)) {
      return Object.fromEntries(
        Object.entries((schema.properties ?? {}) as Node).map(([name, each]) => [
          name,
          make(each, id, count, depth + 1),
        ]),
      );
    }
    if (type === 'array') return [make(schema.items, id, count, depth + 1)];
    if (type === 'integer' || type === 'number') {
      return typeof schema.minimum === 'number' ? schema.minimum : 1;
    }
    if (type === 'boolean') return true;
    return text(schema, id, count);
  }

  return {
    /** The request of one operation; every id in it is `id`. */
    of(operation: { readonly method: string; readonly path: string }, id: string): ContractRequest {
      let marked = 0;
      const count = (): void => {
        marked += 1;
      };
      const item = paths[operation.path] ?? {};
      const found = resolve(item[operation.method.toLowerCase()]);
      const parameters = [
        ...((item.parameters ?? []) as readonly unknown[]),
        ...((found.parameters ?? []) as readonly unknown[]),
      ].map(resolve);
      const values = (place: string): Record<string, string> =>
        Object.fromEntries(
          parameters
            .filter((each) => each.in === place)
            .map((each) => [String(each.name), String(make(each.schema, id, count))]),
        );
      const content = resolve(found.requestBody).content;
      const json = isNode(content) ? content['application/json'] : undefined;
      return {
        path: values('path'),
        query: values('query'),
        body: isNode(json) ? make(json.schema, id, count) : undefined,
        marked,
      };
    },
  };
}

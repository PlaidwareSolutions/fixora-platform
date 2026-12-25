import { createHash } from 'node:crypto';

import type { QueueConnection } from '@fixora/platform-queues';

/**
 * The search of the privacy drill (FIX-PROD-005 Part 1, plan section 3): what is left of one
 * synthetic person in PostgreSQL, Redis and the in-memory bucket. It answers with a place, a kind
 * and a count, never with a value. The list of tables comes from the database itself, so a table
 * nobody told the drill about is searched too.
 */

/** What a finding is: each kind is searched for and reported separately. */
export const NEEDLE_KINDS = ['account id', 'contact', 'street address', 'free text'] as const;
export type NeedleKind = (typeof NEEDLE_KINDS)[number];

export interface SyntheticPerson {
  readonly userId: string;
  readonly subject: string;
  readonly email: string;
  readonly phone: string;
  readonly street: string;
  /** The word every planted sentence carries. */
  readonly marker: string;
}

/** `place` to the kinds found there, each with its number of rows, keys or objects. */
export type Findings = ReadonlyMap<string, ReadonlyMap<NeedleKind, number>>;

type Rows = <Row extends Record<string, unknown>>(
  sql: string,
  params?: readonly (string | number | null)[],
) => Promise<Row[]>;

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
/** The Base64 text inside any longer Base64 text: each alignment, without its ragged ends. */
const base64Forms = (value: string): string[] =>
  [0, 1, 2].map((shift) => {
    const encoded = Buffer.from(`${' '.repeat(shift)}${value}`, 'utf8').toString('base64');
    return encoded.slice(shift === 0 ? 0 : 4, encoded.length - 4);
  });

/** Every form one value may be stored in: as it is, in lower case, hexadecimal, Base64 and its SHA-256. */
function forms(value: string): string[] {
  return [
    value,
    value.toLowerCase(),
    Buffer.from(value, 'utf8').toString('hex'),
    ...base64Forms(value),
    sha256(value),
    sha256(value.toLowerCase()),
  ];
}

export function needlesOf(
  person: SyntheticPerson,
): Readonly<Record<NeedleKind, readonly string[]>> {
  const digits = person.phone.replace(/\D/g, '');
  const unique = (values: readonly string[]): readonly string[] => [...new Set(values)];
  return Object.freeze({
    'account id': unique([...forms(person.userId), person.userId.replaceAll('-', '')]),
    contact: unique([
      ...forms(person.subject),
      ...forms(person.email),
      ...forms(person.phone),
      ...forms(digits),
    ]),
    'street address': unique(forms(person.street)),
    'free text': unique(forms(person.marker)),
  });
}

/** The kinds a text holds. Case is ignored except for Base64, which the exact forms cover. */
export function kindsIn(person: SyntheticPerson, text: string): NeedleKind[] {
  const lower = text.toLowerCase();
  const needles = needlesOf(person);
  return NEEDLE_KINDS.filter((kind) =>
    needles[kind].some((needle) => text.includes(needle) || lower.includes(needle.toLowerCase())),
  );
}

/** Every base table of every schema but PostgreSQL's own, as the database lists them. */
export async function listTables(rows: Rows): Promise<string[]> {
  const found = await rows<{ name: string }>(
    `SELECT n.nspname || '.' || c.relname AS name
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p', 'm', 'f')
        AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'
      ORDER BY 1`,
  );
  return found.map((row) => row.name);
}

const quoted = (table: string): string =>
  table
    .split('.')
    .map((part) => `"${part.replaceAll('"', '""')}"`)
    .join('.');

/** Each table's rows are read whole, as the text of their JSON, and matched in this process. */
export async function searchDatabase(rows: Rows, person: SyntheticPerson): Promise<Findings> {
  const findings = new Map<string, Map<NeedleKind, number>>();
  for (const table of await listTables(rows)) {
    const found = await rows<{ body: string }>(
      `SELECT to_jsonb(t)::text AS body FROM ${quoted(table)} t`,
    );
    for (const { body } of found) count(findings, table, kindsIn(person, body));
  }
  return findings;
}

/** Every key of the connection's logical database: its name and its whole value. */
export async function searchRedis(
  connection: QueueConnection,
  person: SyntheticPerson,
): Promise<Findings> {
  const { client } = connection;
  const findings = new Map<string, Map<NeedleKind, number>>();
  let cursor = '0';
  const keys = new Set<string>();
  do {
    const [next, page] = await client.scan(cursor, 'COUNT', 500);
    page.forEach((key) => keys.add(key));
    cursor = next;
  } while (cursor !== '0');
  for (const key of keys) {
    const type = await client.type(key);
    const value: unknown = await (async () => {
      switch (type) {
        case 'none': // it expired between the scan and the read
          return '';
        case 'string':
          return client.get(key);
        case 'hash':
          return client.hgetall(key);
        case 'list':
          return client.lrange(key, 0, -1);
        case 'set':
          return client.smembers(key);
        case 'zset':
          return client.zrange(key, 0, -1);
        case 'stream':
          return client.xrange(key, '-', '+');
        default:
          throw new Error(`the search cannot read a Redis key of type ${type}`);
      }
    })();
    // the queue's payloads are JSON inside JSON: escaped quotes do not split a needle
    count(findings, placeOfKey(key), kindsIn(person, `${key}\n${JSON.stringify(value)}`));
  }
  return findings;
}

/** `redis:<purpose>` for a key of the closed namespace `fixora:{environment}:{purpose}`, or `redis:unknown`. */
function placeOfKey(key: string): string {
  const [prefix, , purpose] = key.split(':');
  return prefix === 'fixora' && purpose !== undefined ? `redis:${purpose}` : 'redis:unknown';
}

/** The bucket as the search needs it: its keys and each object's bytes. */
export interface SearchableBucket {
  keys(): readonly string[];
  bytesOf(key: string): Uint8Array;
}

export function searchBucket(bucket: SearchableBucket, person: SyntheticPerson): Findings {
  const findings = new Map<string, Map<NeedleKind, number>>();
  for (const key of bucket.keys()) {
    const body = Buffer.from(bucket.bytesOf(key)).toString('utf8');
    count(findings, `files:${key.split('/')[0] ?? ''}`, kindsIn(person, `${key}\n${body}`));
  }
  return findings;
}

function count(
  findings: Map<string, Map<NeedleKind, number>>,
  place: string,
  kinds: readonly NeedleKind[],
): void {
  if (kinds.length === 0) return;
  const known = findings.get(place) ?? new Map<NeedleKind, number>();
  for (const kind of kinds) known.set(kind, (known.get(kind) ?? 0) + 1);
  findings.set(place, known);
}

/** `place: kind, kind` lines, sorted: what the drill compares and prints. */
export function summary(...all: readonly Findings[]): Record<string, NeedleKind[]> {
  return Object.fromEntries(
    all
      .flatMap((findings) => [...findings])
      .map(([place, kinds]): [string, NeedleKind[]] => [
        place,
        NEEDLE_KINDS.filter((kind) => kinds.has(kind)),
      ])
      .sort(([a], [b]) => a.localeCompare(b, 'en')),
  );
}

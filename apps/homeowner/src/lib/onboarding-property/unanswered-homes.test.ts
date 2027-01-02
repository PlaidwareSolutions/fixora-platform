import { type ApiResult, type PropertyResponse, runCommand } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { stateToSay } from '../commands';
import {
  UNANSWERED_HOMES,
  type UnansweredHome,
  type UnansweredHomes,
  addHome,
  createUnansweredHomes,
  mayBeIt,
} from './unanswered-homes';

/**
 * A home whose answer was lost: the same address stays the same request, in this page and after a
 * reload, and another address is added only once the person said that it is another home.
 */
const AT = '2026-12-01T09:00:00.000Z';
const A = '1 First Street';
const B = '2 Second Street';

function tab() {
  const data = new Map<string, string>();
  const on = { read: true, write: true };
  const allowed = (yes: boolean): void => {
    if (!yes) throw new Error('refused');
  };
  return {
    data,
    on,
    storage: () => ({
      getItem: (name: string) => {
        allowed(on.read);
        return data.get(name) ?? null;
      },
      setItem: (name: string, value: string) => {
        allowed(on.write);
        data.set(name, value);
      },
      removeItem: (name: string) => void data.delete(name),
    }),
  };
}

/** As the server: a known code is answered again for the same address and refused for another one. */
function server() {
  const made = new Map<string, string>();
  const keys: string[] = [];
  const next: ('lost' | 'down' | number)[] = [];
  const refused = (status: number, code: string): ApiResult<PropertyResponse> => ({
    ok: false,
    failure: {
      kind: 'api',
      status,
      code,
      message: 'x',
      retryable: false,
      details: {},
      correlationId: 'c',
    },
  });
  const send = (key: string, address: string) => (): Promise<ApiResult<PropertyResponse>> => {
    keys.push(key);
    const how = next.shift();
    const lost = { ok: false, failure: { kind: 'network', correlationId: 'c' } } as const;
    if (how === 'down') return Promise.resolve(lost);
    if (typeof how === 'number') return Promise.resolve(refused(how, 'X'));
    const known = made.get(key);
    if (known !== undefined && known !== address)
      return Promise.resolve(refused(409, 'IDEMPOTENCY_KEY_REUSED'));
    made.set(key, address);
    if (how === 'lost') return Promise.resolve(lost);
    const data = { property_id: `home of ${key}` } as PropertyResponse;
    return Promise.resolve({
      ok: true,
      status: 201,
      data,
      replayed: known !== undefined,
      correlationId: 'c',
    });
  };
  return { made, keys, next, send };
}

const LOST = ['lost', 'lost', 'lost'] as const;
const DOWN = ['down', 'down', 'down'] as const;
let count = 0;
const add = async (
  api: ReturnType<typeof server>,
  homes: UnansweredHomes,
  address: string,
  another = false,
): Promise<string> => {
  const added = await addHome({
    homes,
    person: 'p',
    household: 'h',
    content: address,
    another,
    now: () => new Date(AT),
    newKey: () => `k${String(++count)}`,
    send: (key) => runCommand(api.send(key, address), { sleep: () => Promise.resolve() }),
  });
  return added.kind === 'ask' ? 'ask' : added.outcome.ok ? 'added' : added.outcome.state;
};
/** What the page says of a send that was refused. */
const refusal = async (
  api: ReturnType<typeof server>,
  homes: UnansweredHomes,
  address: string,
): Promise<string> => {
  const added = await addHome({
    homes,
    person: 'p',
    household: 'h',
    content: address,
    another: false,
    now: () => new Date(AT),
    newKey: () => `k${String(++count)}`,
    send: (key) => runCommand(api.send(key, address), { sleep: () => Promise.resolve() }),
  });
  return added.kind === 'sent' && !added.outcome.ok ? stateToSay(added.outcome) : added.kind;
};
const homesAt = (api: ReturnType<typeof server>) => [...api.made.values()];

describe('a home whose answer was lost', () => {
  it('the same address again is the same home, also after a reload', async () => {
    const api = server();
    const { storage } = tab();
    api.next.push(...LOST, ...LOST);
    await add(api, createUnansweredHomes(storage), A);
    await add(api, createUnansweredHomes(storage), A);
    expect(await add(api, createUnansweredHomes(storage), A)).toBe('added');
    expect(homesAt(api)).toEqual([A]);
    expect(new Set(api.keys).size).toBe(1);
    // answered: the same address is another home from now on, as the server allows
    expect(createUnansweredHomes(storage).all('p')).toEqual([]);
    expect(await add(api, createUnansweredHomes(storage), A)).toBe('added');
    expect(homesAt(api)).toEqual([A, A]);
  });

  it('another address is asked about, in the page without sending it, and both keep their code', async () => {
    const api = server();
    const homes = createUnansweredHomes(tab().storage);
    api.next.push(...LOST);
    await add(api, homes, A);
    const sent = api.keys.length;
    expect(await add(api, homes, B)).toBe('ask');
    expect(api.keys).toHaveLength(sent);
    api.next.push(...LOST);
    await add(api, homes, B, true);
    await add(api, homes, A);
    await add(api, homes, B);
    expect(homesAt(api)).toEqual([A, B]);
    expect(homes.all('p')).toEqual([]);
  });

  it('after a reload the server tells another address: it is asked about and not added', async () => {
    const api = server();
    const { storage } = tab();
    api.next.push(...LOST);
    await add(api, createUnansweredHomes(storage), A);
    const homes = createUnansweredHomes(storage);
    expect(await add(api, homes, B)).toBe('ask');
    expect(homesAt(api)).toEqual([A]);
    expect(await add(api, homes, B, true)).toBe('added');
    expect(homesAt(api)).toEqual([A, B]);
    expect(homes.all('p')).toHaveLength(1);
  });

  it('one that never arrived leaves one home, whatever address is sent after the reload', async () => {
    const api = server();
    const { storage } = tab();
    api.next.push(...DOWN);
    await add(api, createUnansweredHomes(storage), A);
    expect(await add(api, createUnansweredHomes(storage), B)).toBe('added');
    expect(homesAt(api)).toEqual([B]);
  });

  it('a refused access or too many requests say nothing of the earlier try', async () => {
    const api = server();
    const { storage } = tab();
    const same = createUnansweredHomes(storage);
    api.next.push(...LOST);
    await add(api, same, A);
    // in the page that sent it, and after a reload
    for (const status of [403, 429])
      for (const homes of [same, createUnansweredHomes(storage)]) {
        api.next.push(status, status, status);
        await add(api, homes, A);
        expect(homes.all('p')).toHaveLength(1);
        api.next.length = 0; // a refused access is not tried again by itself
      }
    expect(await add(api, createUnansweredHomes(storage), A)).toBe('added');
    expect(homesAt(api)).toEqual([A]);
  });

  it('a refusal of what was sent ends it in the page; after a reload it may be about another address', async () => {
    const api = server();
    const { storage } = tab();
    const homes = createUnansweredHomes(storage);
    api.next.push(422);
    await add(api, homes, A);
    expect(homes.all('p')).toEqual([]);
    api.next.push(...DOWN);
    await add(api, homes, A);
    api.next.push(422);
    await add(api, homes, A);
    expect(homes.all('p')).toEqual([]);
    api.next.push(...LOST);
    await add(api, homes, A);
    const after = createUnansweredHomes(storage);
    api.next.push(422);
    await add(api, after, B);
    expect(after.all('p')).toHaveLength(1);
  });

  it('a refused access after an earlier try is not said to be the last word, also after a reload', async () => {
    const api = server();
    const { storage } = tab();
    const page = createUnansweredHomes(storage);
    api.next.push(403);
    expect(await refusal(api, page, A)).toBe('forbidden');
    api.next.push(...LOST);
    await add(api, page, A);
    for (const homes of [page, createUnansweredHomes(storage)]) {
      api.next.push(403);
      expect(await refusal(api, homes, A)).toBe('key_reused');
    }
  });

  it('two kept over a reload, and the first never arrived: asked about before anything is sent', async () => {
    const api = server();
    const { storage } = tab();
    const page = createUnansweredHomes(storage);
    api.next.push(...DOWN);
    await add(api, page, A);
    api.next.push(...LOST);
    await add(api, page, B, true);
    const sent = api.keys.length;
    const after = createUnansweredHomes(storage);
    expect(await add(api, after, B)).toBe('ask');
    expect(api.keys).toHaveLength(sent);
    expect(homesAt(api)).toEqual([B]);
    expect(after.all('p')).toHaveLength(2);
  });

  it('is kept before it is sent', async () => {
    const api = server();
    const { storage } = tab();
    const sending = add(api, createUnansweredHomes(storage), A);
    expect(createUnansweredHomes(storage).all('p')).toHaveLength(1);
    await sending;
    expect(createUnansweredHomes(storage).all('p')).toEqual([]);
  });
});

describe('what the tab keeps', () => {
  const home = (key: string): UnansweredHome => ({ key, household: 'h', at: AT, content: A });

  it('no address, in words or as a fingerprint: code, household, person and time only', () => {
    const { data, storage } = tab();
    createUnansweredHomes(storage).keep('p', home('k'));
    expect(JSON.parse(data.get(UNANSWERED_HOMES.key) ?? '')).toEqual({
      v: 1,
      person: 'p',
      homes: [{ key: 'k', household: 'h', at: AT }],
    });
  });

  it('is of one person only, and gone once cleared', () => {
    const { data, storage } = tab();
    createUnansweredHomes(storage).keep('p', home('k'));
    expect(createUnansweredHomes(storage).all('q')).toEqual([]);
    expect(data.size).toBe(0);
    createUnansweredHomes(storage).keep('p', home('k'));
    createUnansweredHomes(storage).clear();
    expect(data.size).toBe(0);
  });

  it('while nobody is known yet nothing is read, kept or dropped', () => {
    const { storage } = tab();
    createUnansweredHomes(storage).keep('p', home('k'));
    const homes = createUnansweredHomes(storage);
    expect(homes.all('')).toEqual([]);
    homes.keep('', home('other'));
    homes.remove('', 'k');
    expect(homes.all('p').map(({ key }) => key)).toEqual(['k']);
  });

  it('a storage that cannot be read or written is not written over, and the page knows its own', () => {
    const { data, on, storage } = tab();
    createUnansweredHomes(storage).keep('p', home('before'));
    const homes = createUnansweredHomes(storage);
    on.read = false;
    homes.keep('p', home('own'));
    expect(homes.all('p').map(({ key }) => key)).toEqual(['own']);
    expect(data.get(UNANSWERED_HOMES.key)).toContain('before');
    on.read = true;
    expect(homes.all('p').map(({ key }) => key)).toEqual(['before', 'own']);
    on.write = false;
    homes.keep('p', home('third'));
    expect(homes.all('p')).toHaveLength(3);
  });

  it('a record of another shape is dropped', () => {
    for (const text of ['{', '{"v":2}', '{"v":1,"person":"p","homes":[{"key":1}]}']) {
      const { data, storage } = tab();
      data.set(UNANSWERED_HOMES.key, text);
      expect(createUnansweredHomes(storage).all('p')).toEqual([]);
      expect(data.size).toBe(0);
    }
  });
});

it('a home made when it was sent, or later, may be the one; the clocks may differ a little', () => {
  const made = (at: string) => mayBeIt({ created_at: at }, { at: AT });
  expect(made('2026-12-01T09:00:03.000Z')).toBe(true);
  expect(made('2026-12-01T08:59:00.000Z')).toBe(true);
  expect(made('2026-12-01T08:55:00.000Z')).toBe(false);
  expect(made('2026-12-01T08:00:00.000Z')).toBe(false);
});

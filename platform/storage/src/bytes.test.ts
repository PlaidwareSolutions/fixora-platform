import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { privacyExportKey, withObjectBytes } from './index.js';
import { createMemoryObjectBytesStore, createMemoryObjectStore } from './testing.js';

const CONTEXT = {
  correlationId: '00000000-0000-4000-8000-000000000001',
  cancellation: NEVER_CANCELLED,
};
const EXPORT = '6b1f8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b';

describe('FIX-ID-006 Part C server-side object bytes', () => {
  test('the export key layout is one shared function: a lower-case uuid and a valid name', () => {
    expect(privacyExportKey(EXPORT, 'bundle.zip')).toBe(`exports/privacy/${EXPORT}/bundle.zip`);
    expect(() => privacyExportKey('not-a-uuid', 'bundle.zip')).toThrow(TypeError);
    expect(() => privacyExportKey(EXPORT, '../x')).toThrow(TypeError);
  });

  test('the memory bytes store writes once (a repeat counts as written), reads back and deletes', async () => {
    const store = createMemoryObjectBytesStore();
    const key = privacyExportKey(EXPORT, 'identity.json');
    expect(await store.read(key, CONTEXT)).toBeUndefined();
    await store.write(
      key,
      { bytes: new Uint8Array([1, 2, 3]), contentType: 'application/json' },
      CONTEXT,
    );
    await store.write(
      key,
      { bytes: new Uint8Array([9]), contentType: 'application/json' },
      CONTEXT,
    );
    expect([...((await store.read(key, CONTEXT)) ?? [])]).toEqual([1, 2, 3]);
    expect((await store.inspect(key, CONTEXT)).exists).toBe(true);
    await store.delete(key, CONTEXT);
    expect(await store.read(key, CONTEXT)).toBeUndefined();
  });

  test('withObjectBytes PUTs through the signed upload headers and GETs through a signed read, mapping the provider answers', async () => {
    const calls: { method: string; headers: Record<string, string> }[] = [];
    const base = createMemoryObjectStore();
    const answers = [200, 412, 403, 503];
    const fakeFetch = ((
      _url: string,
      init: { method: string; headers: Record<string, string> },
    ) => {
      calls.push({ method: init.method, headers: init.headers });
      if (init.method === 'GET') {
        return Promise.resolve(new Response(new Uint8Array([7, 8]), { status: 200 }));
      }
      return Promise.resolve(new Response(null, { status: answers.shift() ?? 200 }));
    }) as unknown as typeof fetch;
    const store = withObjectBytes(
      {
        ...base,
        signUpload: (i) => ({
          ...base.signUpload(i),
          url: new SecretValue('https://r2.invalid/x'),
        }),
        signRead: (i) => ({ ...base.signRead(i), url: new SecretValue('https://r2.invalid/y') }),
      },
      { fetch: fakeFetch },
    );
    const key = privacyExportKey(EXPORT, 'bundle.zip');
    const object = { bytes: new Uint8Array([1, 2]), contentType: 'application/zip' };
    await store.write(key, object, CONTEXT);
    await store.write(key, object, CONTEXT); // 412: already there, counts as written
    await expect(store.write(key, object, CONTEXT)).rejects.toMatchObject({
      code: 'PROVIDER_REJECTED',
    });
    await expect(store.write(key, object, CONTEXT)).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
    });
    expect(calls[0]?.headers['if-none-match']).toBe('*');
    expect(calls[0]?.headers['content-length']).toBe('2');
    expect([...((await store.read(key, CONTEXT)) ?? [])]).toEqual([7, 8]);
  });
});

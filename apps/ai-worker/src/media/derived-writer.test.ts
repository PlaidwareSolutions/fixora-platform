import { SecretValue } from '@fixora/platform-config';
import { createR2ObjectStore, withObjectBytes } from '@fixora/platform-storage';
import { createMemoryObjectBytesStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type LocalObjectStore,
  startLocalObjectStore,
} from '../test-support/local-object-store.js';
import { createStoreDerivedObjectWriter } from './derived-writer.js';

/**
 * FIX-DIAG-009 plan D-13: the real writer is create-only and returns the size of the object that is
 * stored, so a re-run whose encoder produced other bytes records the first object's size (the port
 * contract of FIX-DIAG-006 M3). Proved on the memory byte store and on the real R2 adapter against a
 * loopback stand-in of the bucket.
 */
const KEY =
  'diagnostics/6b1f8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b/frames/7c2f8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
const signal = new AbortController().signal;

describe('createStoreDerivedObjectWriter', () => {
  test('memory store: the first write is stored; a re-run with other bytes keeps it and returns its size', async () => {
    const store = createMemoryObjectBytesStore();
    const writer = createStoreDerivedObjectWriter(store);
    const first = await writer.write({
      key: KEY,
      contentType: 'image/jpeg',
      bytes: new Uint8Array(10).fill(1),
      signal,
    });
    expect(first).toEqual({ sizeBytes: 10 });
    const again = await writer.write({
      key: KEY,
      contentType: 'image/jpeg',
      bytes: new Uint8Array(25).fill(2),
      signal,
    });
    expect(again).toEqual({ sizeBytes: 10 });
    expect([
      ...((await store.read(KEY, { correlationId: 'x', cancellation: signal })) ?? []),
    ]).toEqual(new Array(10).fill(1));
  });

  test('an empty object is never written', async () => {
    const writer = createStoreDerivedObjectWriter(createMemoryObjectBytesStore());
    await expect(
      writer.write({ key: KEY, contentType: 'image/jpeg', bytes: new Uint8Array(0), signal }),
    ).rejects.toThrow(TypeError);
  });

  describe('over the real R2 adapter (loopback bucket)', () => {
    let bucket: LocalObjectStore | undefined;
    beforeAll(async () => {
      bucket = await startLocalObjectStore('fixora-test-private');
    });
    afterAll(async () => {
      await bucket?.close();
    });

    test('a signed create-only PUT, then a HEAD: the stored size, never an overwrite', async () => {
      const local = bucket;
      if (local === undefined) throw new Error('no bucket');
      const store = withObjectBytes(
        createR2ObjectStore({
          settings: {
            accountId: '0123456789abcdef0123456789abcdef',
            bucket: local.bucket,
            accessKeyId: new SecretValue('test-access-key'),
            secretAccessKey: new SecretValue('test-secret-key'),
            signedUrlTtlSeconds: 900,
          },
          endpoint: local.endpoint,
        }),
      );
      const writer = createStoreDerivedObjectWriter(store);
      expect(
        await writer.write({
          key: KEY,
          contentType: 'image/jpeg',
          bytes: new Uint8Array(7).fill(3),
          signal,
        }),
      ).toEqual({ sizeBytes: 7 });
      expect(
        await writer.write({
          key: KEY,
          contentType: 'image/jpeg',
          bytes: new Uint8Array(40).fill(4),
          signal,
        }),
      ).toEqual({ sizeBytes: 7 });
      expect(local.get(KEY)?.bytes.byteLength).toBe(7);
      expect(local.get(KEY)?.contentType).toBe('image/jpeg');
      expect(local.requests('PUT')).toBe(2);
    });
  });
});

import { randomUUID } from 'node:crypto';

import type { ObjectBytesStore } from '@fixora/platform-storage';
import { getContext } from '@fixora/platform-observability';

import type { DerivedObjectWriter } from './ports.js';

/**
 * The real `DerivedObjectWriter` (FIX-DIAG-009 plan D-13) over the platform byte store: a signed,
 * create-only `PUT` (`if-none-match: *`) to the private bucket, under the key the pipeline built from
 * the domain's `mediaObjectKey`. An object already at the key counts as written, as the port says,
 * and the size returned is the **stored** object's (read back with `inspect`), so a re-run whose
 * encoder produced other bytes records what is really there. Nothing is public; no key, link or byte
 * reaches a log or an error (the store's failures are the `PROVIDER_*` codes).
 */
export function createStoreDerivedObjectWriter(store: ObjectBytesStore): DerivedObjectWriter {
  const writer: DerivedObjectWriter = {
    async write({ key, contentType, bytes, signal }) {
      if (bytes.byteLength === 0) {
        throw new TypeError('DerivedObjectWriter: a derived object has at least one byte');
      }
      const context = {
        correlationId: getContext()?.correlation_id ?? randomUUID(),
        cancellation: signal,
      };
      await store.write(key, { bytes, contentType }, context);
      const stored = await store.inspect(key, context);
      if (!stored.exists) {
        // written and gone at once: never record a size for an object that is not there
        throw new TypeError('DerivedObjectWriter: the object is not stored after the write');
      }
      return { sizeBytes: stored.sizeBytes };
    },
  };
  return Object.freeze(writer);
}

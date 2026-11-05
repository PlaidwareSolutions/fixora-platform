import type { MemoryObjectStore } from '@fixora/platform-storage/testing';

import type {
  DerivedObjectWriter,
  ExtractedObject,
  MediaSource,
  MediaToolkit,
  PortCall,
  ProbeResult,
  TranscriptionProvider,
} from '../media/ports.js';

/**
 * Test-only fakes of the media ports (FIX-DIAG-006 plan D-9). They count their calls, so a test can
 * prove that nothing reached a port (AC-03), and they fail or hang on demand. The scripts are keyed
 * by the object key of the source, so one fake serves many assets.
 */

export type ToolkitMethod = 'probe' | 'extractFrames' | 'extractAudio';

export interface ToolkitScript {
  readonly probe: ProbeResult;
  readonly frames: number;
  /** False for a video with no audio track. */
  readonly audio: boolean;
}

export interface FakeToolkit extends MediaToolkit {
  script(key: string, script: ToolkitScript): void;
  /** The next `times` calls of `method` throw (a toolkit that cannot run). */
  failNext(method: ToolkitMethod, times: number): void;
  /** The next call of `method` never settles by itself: it ends when the call's signal aborts. */
  hangNext(method: ToolkitMethod): void;
  readonly calls: Readonly<Record<ToolkitMethod, number>>;
}

const bytes = (n: number): Uint8Array => new Uint8Array(n).fill(7);

export function createFakeToolkit(): FakeToolkit {
  const scripts = new Map<string, ToolkitScript>();
  const failures = new Map<ToolkitMethod, number>();
  const hangs = new Set<ToolkitMethod>();
  const calls: Record<ToolkitMethod, number> = { probe: 0, extractFrames: 0, extractAudio: 0 };

  async function enter(method: ToolkitMethod, source: MediaSource, call: PortCall) {
    calls[method] += 1;
    const remaining = failures.get(method) ?? 0;
    if (remaining > 0) {
      failures.set(method, remaining - 1);
      throw new Error('fake toolkit failure');
    }
    if (hangs.delete(method)) {
      await new Promise<void>((resolve) => {
        call.signal.addEventListener('abort', () => {
          resolve();
        });
      });
      throw new Error('fake toolkit aborted');
    }
    const script = scripts.get(source.key);
    if (script === undefined) throw new Error('fake toolkit has no script for this object');
    return script;
  }

  return {
    calls,
    script: (key, script) => {
      scripts.set(key, script);
    },
    failNext: (method, times) => {
      failures.set(method, times);
    },
    hangNext: (method) => {
      hangs.add(method);
    },
    async probe(source, call) {
      return (await enter('probe', source, call)).probe;
    },
    async extractFrames(source, call): Promise<readonly ExtractedObject[]> {
      const script = await enter('extractFrames', source, call);
      return Array.from({ length: script.frames }, (_, i) => ({
        contentType: 'image/jpeg',
        bytes: bytes(10 + i),
      }));
    },
    async extractAudio(source, call): Promise<ExtractedObject | null> {
      const script = await enter('extractAudio', source, call);
      return script.audio ? { contentType: 'audio/mp4', bytes: bytes(40) } : null;
    },
  };
}

/** Writes through the in-memory store: an object already there with the same size is the same result. */
export function createFakeWriter(store: MemoryObjectStore): DerivedObjectWriter & {
  readonly written: () => readonly string[];
  failNext(times: number): void;
} {
  const written: string[] = [];
  let failures = 0;
  const sizes = new Map<string, number>();
  return {
    written: () => [...written],
    failNext: (times) => {
      failures = times;
    },
    write(input) {
      if (failures > 0) {
        failures -= 1;
        return Promise.reject(new Error('fake writer failure'));
      }
      const existing = sizes.get(input.key);
      if (existing !== undefined) {
        if (existing !== input.bytes.byteLength) {
          return Promise.reject(new Error('fake writer: different object under the key'));
        }
        return Promise.resolve({ sizeBytes: existing });
      }
      store.put(input.key, { contentType: input.contentType, sizeBytes: input.bytes.byteLength });
      sizes.set(input.key, input.bytes.byteLength);
      written.push(input.key);
      return Promise.resolve({ sizeBytes: input.bytes.byteLength });
    },
  };
}

export interface FakeTranscription extends TranscriptionProvider {
  /** What the next calls return; absent means a fixed text. */
  respondWith(text: string, confidence?: number | null): void;
  failNext(times: number): void;
  hangNext(): void;
  /** Every call from now on never answers by itself: it ends when its signal aborts. */
  hangAlways(): void;
  readonly calls: () => number;
}

export function createFakeTranscription(modelVersionId: string): FakeTranscription {
  let text = 'fixture transcript';
  let confidence: number | null = 0.9;
  let failures = 0;
  let hang = false;
  let hangForever = false;
  let count = 0;
  return {
    modelVersionId,
    calls: () => count,
    respondWith: (next, level = 0.9) => {
      text = next;
      confidence = level;
    },
    failNext: (times) => {
      failures = times;
    },
    hangNext: () => {
      hang = true;
    },
    hangAlways: () => {
      hangForever = true;
    },
    async transcribe(_source, call) {
      count += 1;
      if (failures > 0) {
        failures -= 1;
        throw new Error('fake provider unavailable');
      }
      if (hang || hangForever) {
        hang = false;
        await new Promise<void>((resolve) => {
          call.signal.addEventListener('abort', () => {
            resolve();
          });
        });
        throw new Error('fake provider aborted');
      }
      return { text, confidence };
    },
  };
}

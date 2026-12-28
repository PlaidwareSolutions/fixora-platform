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
  failNext(method: ToolkitMethod, times: number, error?: Error): void;
  /**
   * The next call of `method` never settles by itself: it ends when the call's signal aborts, or
   * when the returned handle releases it (`release('continue')` lets it go on as a success).
   */
  hangNext(method: ToolkitMethod): {
    readonly entered: Promise<void>;
    release(mode: 'throw' | 'continue'): void;
  };
  /** Runs `work` once, after the next call of `method` has produced its result and before it returns. */
  afterNext(method: ToolkitMethod, work: () => Promise<void>): void;
  /** From now on each extract call yields objects of a size that differs from the earlier calls (an encoder that is not deterministic). */
  varyBytes(): void;
  readonly calls: Readonly<Record<ToolkitMethod, number>>;
}

const bytes = (n: number): Uint8Array => new Uint8Array(n).fill(7);

export function createFakeToolkit(): FakeToolkit {
  const scripts = new Map<string, ToolkitScript>();
  const failures = new Map<ToolkitMethod, number>();
  let failure = new Error('fake toolkit failure');
  const hangs = new Map<
    ToolkitMethod,
    { entered: () => void; released: Promise<'throw' | 'continue'> }
  >();
  const hooks = new Map<ToolkitMethod, () => Promise<void>>();
  const calls: Record<ToolkitMethod, number> = { probe: 0, extractFrames: 0, extractAudio: 0 };
  let varying = false;

  async function enter(method: ToolkitMethod, source: MediaSource, call: PortCall) {
    calls[method] += 1;
    const remaining = failures.get(method) ?? 0;
    if (remaining > 0) {
      failures.set(method, remaining - 1);
      throw failure;
    }
    const hang = hangs.get(method);
    if (hang !== undefined) {
      hangs.delete(method);
      hang.entered();
      const aborted = new Promise<'throw'>((resolve) => {
        call.signal.addEventListener('abort', () => {
          resolve('throw');
        });
      });
      if ((await Promise.race([aborted, hang.released])) === 'throw') {
        throw new Error('fake toolkit aborted');
      }
    }
    const script = scripts.get(source.key);
    if (script === undefined) throw new Error('fake toolkit has no script for this object');
    return script;
  }

  async function after(method: ToolkitMethod): Promise<void> {
    const hook = hooks.get(method);
    hooks.delete(method);
    await hook?.();
  }

  return {
    calls,
    script: (key, script) => {
      scripts.set(key, script);
    },
    failNext: (method, times, error = new Error('fake toolkit failure')) => {
      failures.set(method, times);
      failure = error;
    },
    hangNext: (method) => {
      let entered!: () => void;
      let release!: (mode: 'throw' | 'continue') => void;
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const released = new Promise<'throw' | 'continue'>((resolve) => {
        release = resolve;
      });
      hangs.set(method, { entered, released });
      return { entered: enteredPromise, release };
    },
    afterNext: (method, work) => {
      hooks.set(method, work);
    },
    varyBytes: () => {
      varying = true;
    },
    async probe(source, call) {
      const result = (await enter('probe', source, call)).probe;
      await after('probe');
      return result;
    },
    async extractFrames(source, call): Promise<readonly ExtractedObject[]> {
      const script = await enter('extractFrames', source, call);
      const made = Array.from({ length: script.frames }, (_, i) => ({
        contentType: 'image/jpeg',
        bytes: bytes(10 + i + (varying ? 100 * calls.extractFrames : 0)),
      }));
      await after('extractFrames');
      return made;
    },
    async extractAudio(source, call): Promise<ExtractedObject | null> {
      const script = await enter('extractAudio', source, call);
      const made = script.audio
        ? { contentType: 'audio/mp4', bytes: bytes(40 + (varying ? 100 * calls.extractAudio : 0)) }
        : null;
      await after('extractAudio');
      return made;
    },
  };
}

/** Writes through the in-memory store, create-only: an object already at the key is the result, as the port says. */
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
      if (existing !== undefined) return Promise.resolve({ sizeBytes: existing });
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
  failNext(times: number, error?: Error): void;
  hangNext(): void;
  /** Every call from now on never answers by itself: it ends when its signal aborts. */
  hangAlways(): void;
  readonly calls: () => number;
}

export function createFakeTranscription(modelVersionId: string): FakeTranscription {
  let text = 'fixture transcript';
  let confidence: number | null = 0.9;
  let failures = 0;
  let failure = new Error('fake provider unavailable');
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
    failNext: (times, error = new Error('fake provider unavailable')) => {
      failures = times;
      failure = error;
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
        throw failure;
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

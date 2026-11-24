import type { SecretValue } from '@fixora/platform-config';

/**
 * The ports of the media jobs (FIX-DIAG-006 plan D-9). The pipeline knows only these; the real
 * adapters (FFmpeg, the object writer, a transcription provider) are not built in this requirement
 * and CI runs on the fakes of `fakes.test-support.ts`. A vendor SDK would sit behind one of them.
 *
 * What crosses a port is private: a read link is a bearer credential (a `SecretValue`) and an object
 * key names a private R2 object. Neither is ever logged, evented or put in an error message.
 */

/** A private object the job reads: its key and a short-lived signed read link. */
export interface MediaSource {
  readonly key: string;
  readonly readUrl: SecretValue;
}

/** What one port call may do: it must stop when `signal` aborts (the step timeout). */
export interface PortCall {
  readonly signal: AbortSignal;
}

export type ProbeResult =
  | {
      readonly ok: true;
      /** The family the object really is, from its content (not from its declared type). */
      readonly kind: 'video' | 'audio' | 'image';
      readonly durationSeconds: number | null;
      /**
       * FIX-DIAG-009 (security review M4): a photo the worker verified by its container signature
       * and keeps as uploaded, with no decode and no derived object (a HEIC photo).
       */
      readonly keptAsUploaded?: boolean;
    }
  | { readonly ok: false; readonly reason: 'MEDIA_CORRUPT' | 'MEDIA_UNSUPPORTED' };

/** An object the toolkit produced, not yet stored. */
export interface ExtractedObject {
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

export interface MediaToolkit {
  /** Reads the object and says what it is, or why it cannot be processed (stage 2 of `ValidateMedia`). */
  probe(source: MediaSource, call: PortCall): Promise<ProbeResult>;
  /** Key frames of a video, in order; at least one for a video that probed `ok`. */
  extractFrames(source: MediaSource, call: PortCall): Promise<readonly ExtractedObject[]>;
  /** The audio track of a video; `null` for a video with none. */
  extractAudio(source: MediaSource, call: PortCall): Promise<ExtractedObject | null>;
}

/**
 * Writes a derived object under its private key, create-only (`if-none-match`). **An object already
 * at the key is the result**, whatever its bytes (a re-run after a crash may encode differently, and
 * keys are fixed): the writer does not overwrite and does not fail, and `sizeBytes` is the size of
 * the object that is stored there, which is what the caller records.
 */
export interface DerivedObjectWriter {
  write(input: {
    readonly key: string;
    readonly contentType: string;
    readonly bytes: Uint8Array;
    readonly signal: AbortSignal;
  }): Promise<{ readonly sizeBytes: number }>;
}

/**
 * The transcription port (Initial Deployment Specification section 42, `TranscriptionProvider`).
 * `modelVersionId` is the registered `ModelVersion` it runs as (invariant 2). No vendor is chosen
 * (OD-W2-01): the only implementation is a fake.
 */
export interface TranscriptionProvider {
  readonly modelVersionId: string;
  transcribe(
    source: MediaSource,
    call: PortCall,
  ): Promise<{ readonly text: string; readonly confidence: number | null }>;
}

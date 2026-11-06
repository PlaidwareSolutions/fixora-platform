/**
 * The device side of capture (FIX-HO-005 D8; Client Standard section 17), behind small ports so the
 * logic is tested without a browser. Nothing here touches the network and nothing is stored: a
 * stream lives until the recording ends or the screen unmounts, and a recording is a `Blob` in memory.
 *
 * Camera and microphone are asked for only from a press, in context. The microphone is asked for
 * only when the audio narration consent is granted (`microphoneAllowed` of `steps.ts`, AC-02); the
 * video capture never asks for audio at all: narration is its own recording and its own asset.
 */
export type DeviceFailure = 'denied' | 'unavailable';

export type OpenResult =
  | { readonly ok: true; readonly stream: MediaStream }
  | { readonly ok: false; readonly reason: DeviceFailure };

export interface DevicePort {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
}

export function failureOf(error: unknown): DeviceFailure {
  const name =
    typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : '';
  return name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'unavailable';
}

export async function openCamera(device: DevicePort | undefined): Promise<OpenResult> {
  if (device === undefined) return { ok: false, reason: 'unavailable' };
  try {
    return {
      ok: true,
      stream: await device.getUserMedia({ video: { facingMode: 'environment' }, audio: false }),
    };
  } catch (error) {
    return { ok: false, reason: failureOf(error) };
  }
}

/** Throws unless the narration consent is granted: a code defect, never a runtime path. */
export async function openMicrophone(
  device: DevicePort | undefined,
  narrationConsentGranted: boolean,
): Promise<OpenResult> {
  if (!narrationConsentGranted) throw new Error('the microphone needs the audio narration consent');
  if (device === undefined) return { ok: false, reason: 'unavailable' };
  try {
    return { ok: true, stream: await device.getUserMedia({ audio: true, video: false }) };
  } catch (error) {
    return { ok: false, reason: failureOf(error) };
  }
}

/** The first type of the server's list, of this family, that this browser can record; else none. */
export function recordableType(
  allowed: readonly string[],
  family: 'video' | 'audio',
  isTypeSupported: (type: string) => boolean,
): string | undefined {
  return allowed.find((type) => type.startsWith(`${family}/`) && isTypeSupported(type));
}

export function stopStream(stream: MediaStream | undefined): void {
  stream?.getTracks().forEach((track) => {
    track.stop();
  });
}

export interface Recording {
  /** Ends the recording; the blob is delivered to `onDone`. */
  stop(): void;
}

/** Records a stream into one in-memory blob; stops itself after `maxSeconds` when the server states one. */
export function startRecording(input: {
  readonly stream: MediaStream;
  readonly type: string;
  readonly maxSeconds: number | null;
  readonly createRecorder?: (stream: MediaStream, options: MediaRecorderOptions) => MediaRecorder;
  readonly onDone: (blob: Blob) => void;
}): Recording {
  const make = input.createRecorder ?? ((s, o) => new MediaRecorder(s, o));
  const recorder = make(input.stream, { mimeType: input.type });
  const chunks: Blob[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  recorder.onstop = () => {
    if (timer !== undefined) clearTimeout(timer);
    input.onDone(new Blob(chunks, { type: input.type }));
  };
  recorder.start();
  if (input.maxSeconds !== null) {
    timer = setTimeout(() => {
      if (recorder.state === 'recording') recorder.stop();
    }, input.maxSeconds * 1000);
  }
  return {
    stop() {
      if (recorder.state === 'recording') recorder.stop();
    },
  };
}

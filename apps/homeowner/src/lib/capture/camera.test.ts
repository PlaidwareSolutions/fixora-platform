import { describe, expect, it, vi } from 'vitest';

import { failureOf, openCamera, openMicrophone, recordableType, startRecording } from './camera';

const stream = {} as MediaStream;
const refuse = (name: string) => ({
  getUserMedia: () => Promise.reject(Object.assign(new Error('x'), { name })),
});

describe('camera and microphone permissions (AC-02, AC-09)', () => {
  it('asks the camera for video only, never audio', async () => {
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    expect(await openCamera({ getUserMedia })).toEqual({ ok: true, stream });
    expect(getUserMedia.mock.calls[0]?.[0]).toMatchObject({ audio: false });
  });

  it('refuses to ask for the microphone without the audio narration consent, and asks nothing', async () => {
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    await expect(openMicrophone({ getUserMedia }, false)).rejects.toThrow(/consent/);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(await openMicrophone({ getUserMedia }, true)).toEqual({ ok: true, stream });
    expect(getUserMedia.mock.calls[0]?.[0]).toEqual({ audio: true, video: false });
  });

  it('a refusal by the person is "denied" (file selection is offered); other failures are "unavailable"', async () => {
    expect(await openCamera(refuse('NotAllowedError'))).toEqual({ ok: false, reason: 'denied' });
    expect(await openCamera(refuse('SecurityError'))).toEqual({ ok: false, reason: 'denied' });
    expect(await openCamera(refuse('NotFoundError'))).toEqual({ ok: false, reason: 'unavailable' });
    expect(await openCamera(undefined)).toEqual({ ok: false, reason: 'unavailable' });
    expect(failureOf(null)).toBe('unavailable');
  });

  it('records only a type of the server list that the browser can record', () => {
    const list = ['image/jpeg', 'video/mp4', 'video/webm'];
    expect(recordableType(list, 'video', (t) => t === 'video/webm')).toBe('video/webm');
    expect(recordableType(list, 'video', () => false)).toBeUndefined();
    expect(recordableType(list, 'audio', () => true)).toBeUndefined();
  });
});

describe('startRecording', () => {
  function fakeRecorder() {
    const r = {
      state: 'inactive',
      ondataavailable: undefined as ((e: { data: Blob }) => void) | undefined,
      onstop: undefined as (() => void) | undefined,
      start() {
        r.state = 'recording';
      },
      stop() {
        r.state = 'inactive';
        r.ondataavailable?.({ data: new Blob(['abc']) });
        r.onstop?.();
      },
    };
    return r;
  }

  it('delivers one blob of the recorded type on stop', () => {
    const recorder = fakeRecorder();
    const done = vi.fn();
    const recording = startRecording({
      stream,
      type: 'video/webm',
      maxSeconds: null,
      createRecorder: () => recorder as never,
      onDone: done,
    });
    recording.stop();
    recording.stop();
    expect(done).toHaveBeenCalledTimes(1);
    const blob = done.mock.calls[0]?.[0] as Blob;
    expect(blob.type).toBe('video/webm');
    expect(blob.size).toBe(3);
  });

  it('stops itself at the duration the server states', () => {
    vi.useFakeTimers();
    const recorder = fakeRecorder();
    const done = vi.fn();
    startRecording({
      stream,
      type: 'video/webm',
      maxSeconds: 5,
      createRecorder: () => recorder as never,
      onDone: done,
    });
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5_001);
    expect(done).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

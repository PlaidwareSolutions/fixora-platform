import { describe, expect, it, vi } from 'vitest';

import { type Transport, type UploadLink, putObject, sendableHeaders } from './uploader';

const URL_SECRET =
  'https://storage.example.test/bucket/zq-secret-object-key?X-Signature=zq-sig-123';
const NOW = 1_000_000;

const link = (over: Partial<UploadLink> = {}): UploadLink => ({
  url: URL_SECRET,
  method: 'PUT',
  headers: { 'content-type': 'video/webm', 'content-length': '4', 'if-none-match': '*' },
  expiresAt: new Date(NOW + 60_000),
  ...over,
});
const body = new Blob(['abcd'], { type: 'video/webm' });
const send = (transport: Transport, over: Partial<UploadLink> = {}, now = NOW) =>
  putObject({ link: link(over), body, transport, now: () => now });

describe('putObject (AC-05, AC-07)', () => {
  it('sends the signed headers unchanged except the forbidden content-length', async () => {
    const transport = vi.fn<Transport>().mockResolvedValue({ status: 200 });
    expect(await send(transport)).toEqual({ kind: 'stored' });
    const request = transport.mock.calls[0]?.[0];
    expect(request?.url).toBe(URL_SECRET);
    expect(request?.headers).toEqual({ 'content-type': 'video/webm', 'if-none-match': '*' });
    expect(request?.body).toBe(body);
    expect(sendableHeaders({ a: 1, 'Content-Length': '9', b: 'x' })).toEqual({ b: 'x' });
  });

  it('never sends on an expired link: nothing reaches the transport', async () => {
    const transport = vi.fn<Transport>().mockResolvedValue({ status: 200 });
    expect(await send(transport, {}, NOW + 60_000)).toEqual({ kind: 'expired' });
    expect(await send(transport, {}, NOW + 61_000)).toEqual({ kind: 'expired' });
    expect(transport).not.toHaveBeenCalled();
  });

  it('refuses to send a body whose size is not the one the link was signed for', async () => {
    const transport = vi.fn<Transport>().mockResolvedValue({ status: 200 });
    expect(await send(transport, { headers: { 'content-length': '5' } })).toEqual({
      kind: 'mismatch',
    });
    expect(transport).not.toHaveBeenCalled();
  });

  it('classifies the answers: 412 means an earlier attempt landed, others are refusals', async () => {
    expect(await send(() => Promise.resolve({ status: 412 }))).toEqual({ kind: 'exists' });
    expect(await send(() => Promise.resolve({ status: 403 }))).toEqual({ kind: 'refused' });
    expect(await send(() => Promise.resolve({ status: 500 }))).toEqual({ kind: 'refused' });
  });

  it('never reads or returns the thrown value: a message that holds the link stays out (AC-07)', async () => {
    const outcome = await send(() => Promise.reject(new Error(`failed to fetch ${URL_SECRET}`)));
    expect(outcome).toEqual({ kind: 'network' });
    expect(JSON.stringify(outcome)).not.toContain('zq-secret');
  });

  it('gives the transport the time the link has left as its timeout, and no value of its own (m-6)', async () => {
    const transport = vi.fn<Transport>().mockResolvedValue({ status: 200 });
    await send(transport, {}, NOW + 10_000);
    expect(transport.mock.calls[0]?.[0].timeoutMs).toBe(50_000);
  });
});

describe('FIX-TECH-010 review m3: the upload can be abandoned', () => {
  it('passes the caller signal to the transport, and an aborted send is a failed send, never stored', async () => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const transport: Transport = (request) =>
      new Promise((_resolve, reject) => {
        seen = request.signal;
        request.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    const sending = putObject({
      link: link(),
      body,
      transport,
      now: () => NOW,
      signal: controller.signal,
    });
    controller.abort();
    expect(await sending).toEqual({ kind: 'network' });
    expect(seen).toBe(controller.signal);
  });
});

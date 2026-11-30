/**
 * Reads an answer's body up to a cap (FIX-ECO-006 plan D-7): reading stops as soon as the cap is
 * passed, so a partner cannot make the worker hold more than the cap in memory. The caller destroys
 * the stream when `exceeded` is true.
 */
export interface CappedBody {
  readonly bytes: Uint8Array;
  readonly exceeded: boolean;
}

export async function readCappedBody(
  chunks: AsyncIterable<Uint8Array | string>,
  maxBytes: number,
): Promise<CappedBody> {
  const parts: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of chunks) {
    const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk;
    total += bytes.byteLength;
    if (total > maxBytes) return Object.freeze({ bytes: new Uint8Array(0), exceeded: true });
    parts.push(bytes);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return Object.freeze({ bytes, exceeded: false });
}

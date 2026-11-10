import { createHash, createHmac } from 'node:crypto';

/**
 * AWS Signature Version 4 query signing (FIX-DATA-004, decision D3), the scheme Cloudflare R2's
 * S3-compatible API accepts, on `node:crypto` alone. The payload is never hashed (`UNSIGNED-PAYLOAD`):
 * a presigned link is handed to a client that sends the bytes itself. Internal: the R2 adapter is the
 * only caller; it is exported for the AWS test vector.
 */
export interface PresignInput {
  readonly method: 'GET' | 'PUT' | 'HEAD' | 'DELETE';
  /** The host header, for example `<account>.r2.cloudflarestorage.com`. */
  readonly host: string;
  /** The path, unencoded, starting with `/` (for example `/<bucket>/<key>`); each segment is encoded here. */
  readonly path: string;
  readonly region: string;
  readonly service: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly expiresInSeconds: number;
  readonly now: Date;
  /** Headers the client must send unchanged, lower-case names, besides `host`. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Extra query parameters (`response-content-disposition`), signed with the rest. */
  readonly query?: Readonly<Record<string, string>>;
}

const UNRESERVED = /[A-Za-z0-9\-_.~]/;

/** RFC 3986 encoding as Signature Version 4 defines it: every byte but the unreserved ones, upper-case hex. */
export function uriEncode(value: string, encodeSlash: boolean): string {
  let out = '';
  for (const char of value) {
    if (UNRESERVED.test(char) || (char === '/' && !encodeSlash)) {
      out += char;
      continue;
    }
    for (const byte of Buffer.from(char, 'utf8')) {
      out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

const sha256Hex = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');
const hmac = (key: Buffer | string, value: string): Buffer =>
  createHmac('sha256', key).update(value, 'utf8').digest();

/** `20130524T000000Z` and `20130524`. */
function stamps(now: Date): { readonly amzDate: string; readonly date: string } {
  const amzDate = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
  return { amzDate, date: amzDate.slice(0, 8) };
}

/** Returns the signed query string (without `?`), the signature last. */
export function presignQuery(input: PresignInput): string {
  const { amzDate, date } = stamps(input.now);
  const scope = `${date}/${input.region}/${input.service}/aws4_request`;
  const headers: Record<string, string> = { host: input.host };
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    headers[name.toLowerCase()] = value.trim().replace(/\s+/g, ' ');
  }
  const headerNames = Object.keys(headers).sort();
  const signedHeaders = headerNames.join(';');
  const params: Record<string, string> = {
    ...input.query,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${input.accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(input.expiresInSeconds),
    'X-Amz-SignedHeaders': signedHeaders,
  };
  const canonicalQuery = Object.entries(params)
    .map(([key, value]) => [uriEncode(key, true), uriEncode(value, true)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  const canonicalRequest = [
    input.method,
    uriEncode(input.path, false),
    canonicalQuery,
    headerNames.map((name) => `${name}:${headers[name] ?? ''}\n`).join(''),
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const key = hmac(
    hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, date), input.region), input.service),
    'aws4_request',
  );
  const signature = createHmac('sha256', key).update(stringToSign, 'utf8').digest('hex');
  return `${canonicalQuery}&X-Amz-Signature=${signature}`;
}

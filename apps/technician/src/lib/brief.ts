import { type ApiClient, type ApiResult, classifyFailure } from '@fixora/api-client';

/**
 * The diagnostic brief of an assigned request (FIX-TECH-006 Part B). This module reads the response
 * of `getTechnicianDiagnosticBrief` as an allowlist and decides nothing: not who may see the brief,
 * not whether media is released, not what a recorded stop means. Every field is checked against the
 * contract (`TechnicianDiagnosticBriefResponse` and the Part B contract block of the plan); a field
 * that is absent, null where the contract forbids it, of the wrong type or over its length renders
 * nothing for its section. Nothing is guessed, defaulted or repaired.
 *
 * Never read here, by design: the request id beyond one equality check, the wording set id, version
 * and release status, the service region id, the per-asset ids, `scope`, and `confidence` as a number
 * (the governed confidence sentence is the only confidence the screen states).
 */
export const BRIEF_OPERATIONS = Object.freeze(['getTechnicianDiagnosticBrief'] as const);

type Reader = Pick<ApiClient, 'call'>;

const MAX_NOTICE = 2000;
const MAX_TEXT = 600;
const MAX_SHORT = 200;
const MAX_LIST = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Control characters and format characters (bidirectional overrides and isolates, zero-width marks). */
const UNSAFE_CHARS = /[\p{Cc}\p{Cf}]/gu;

export interface Presentation {
  readonly preliminaryLabel: string;
  readonly confidenceNotice: string;
  readonly limitationsNotice: string;
  readonly reviewedNotice: string | null;
}
export interface Recommendation {
  readonly text: string;
}
export interface Equipment {
  readonly category: string;
  readonly model: string | null;
  readonly serial: string | null;
}
export type FactSubject = 'property' | 'system' | 'equipment';
export interface Fact {
  readonly subject: FactSubject;
  readonly attribute: string;
  readonly value: string | null;
  readonly status: string;
}
export type MediaKind = 'image' | 'video' | 'audio';
export interface MediaItem {
  readonly kind: MediaKind;
  readonly contentType: string;
  /** Held in memory only for the one render; never stored, logged, reported or put in a route. */
  readonly url: string;
}

/** A brief the server says is ready. Each section is null when its own data was absent or malformed. */
export interface BriefView {
  readonly safetyNotice: string;
  readonly presentation: Presentation | null;
  /** Shown only together with the governed `presentation`; empty means none is shown. */
  readonly recommendations: readonly Recommendation[];
  readonly equipment: Equipment | null;
  readonly postalCode: string | null;
  readonly systems: readonly string[];
  readonly facts: readonly Fact[];
  /** Present only when the released-media shape arrived valid in full. */
  readonly media: readonly MediaItem[] | null;
}

export type BriefAnswer =
  | { readonly kind: 'ready'; readonly brief: BriefView }
  /** The recorded-stop state: the safety notice alone, nothing else of the body. */
  | { readonly kind: 'stopped'; readonly notice: string }
  /** The server answered 200 with a body this app cannot trust: nothing is shown. */
  | { readonly kind: 'unreadable' }
  /** 409 DIAGNOSIS_RESULT_NOT_READY: a safe state, not an error. */
  | { readonly kind: 'not_ready' }
  /** Any 403: the screen claims nothing about why. */
  | { readonly kind: 'refused' };

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function own(from: Raw, key: string): unknown {
  return Object.hasOwn(from, key) ? from[key] : undefined;
}

/** A server string as safe text: controls and bidi overrides removed, trimmed; undefined if not a usable string. */
export function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || value.length > max * 2) return undefined;
  const text = value.replace(UNSAFE_CHARS, '').trim();
  return text === '' || text.length > max ? undefined : text;
}
/** A string or null; anything else (absent, a number, an empty or over-long string) is undefined. */
function textOrNull(value: unknown, max: number): string | null | undefined {
  return value === null ? null : cleanText(value, max);
}

function presentationOf(value: unknown): Presentation | null {
  if (!isRecord(value)) return null;
  const preliminaryLabel = cleanText(own(value, 'preliminary_label'), MAX_SHORT);
  const confidenceNotice = cleanText(own(value, 'confidence_notice'), MAX_NOTICE);
  const limitationsNotice = cleanText(own(value, 'limitations_notice'), MAX_NOTICE);
  const reviewedNotice = textOrNull(own(value, 'reviewed_notice'), MAX_NOTICE);
  if (
    preliminaryLabel === undefined ||
    confidenceNotice === undefined ||
    limitationsNotice === undefined ||
    reviewedNotice === undefined
  ) {
    return null;
  }
  return Object.freeze({ preliminaryLabel, confidenceNotice, limitationsNotice, reviewedNotice });
}

function recommendationsOf(value: unknown): readonly Recommendation[] {
  if (!Array.isArray(value) || value.length > MAX_LIST) return Object.freeze([]);
  const items: Recommendation[] = [];
  for (const entry of value as unknown[]) {
    if (!isRecord(entry)) continue;
    const text = cleanText(own(entry, 'text'), MAX_TEXT);
    const source = own(entry, 'source_type');
    const confidence = own(entry, 'confidence');
    // the item is kept only when every contract field of it is well formed
    if (text === undefined || typeof source !== 'string') continue;
    if (confidence !== null && !(typeof confidence === 'number' && Number.isFinite(confidence)))
      continue;
    items.push(Object.freeze({ text }));
  }
  return Object.freeze(items);
}

function equipmentOf(value: unknown): Equipment | null {
  if (!isRecord(value)) return null;
  const category = cleanText(own(value, 'category_key'), MAX_SHORT);
  const model = textOrNull(own(value, 'model'), MAX_SHORT);
  const serial = textOrNull(own(value, 'serial'), MAX_SHORT);
  if (category === undefined || model === undefined || serial === undefined) return null;
  return Object.freeze({ category, model, serial });
}

function postalCodeOf(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const postal = own(value, 'postal_code');
  // service_region_id must be a uuid or null for the section to be well formed; it is never shown
  const region = own(value, 'service_region_id');
  if (region !== null && !(typeof region === 'string' && UUID.test(region))) return null;
  return postal === null ? null : (cleanText(postal, 20) ?? null);
}

const SUBJECTS: readonly string[] = ['property', 'system', 'equipment'];

function contextOf(value: unknown): { systems: readonly string[]; facts: readonly Fact[] } {
  const none = { systems: Object.freeze([]), facts: Object.freeze([]) };
  if (!isRecord(value)) return none;
  const systemsRaw = own(value, 'systems');
  const factsRaw = own(value, 'facts');
  const systems: string[] = [];
  if (Array.isArray(systemsRaw) && systemsRaw.length <= MAX_LIST) {
    for (const entry of systemsRaw as unknown[]) {
      const category = isRecord(entry)
        ? cleanText(own(entry, 'category_key'), MAX_SHORT)
        : undefined;
      if (category !== undefined) systems.push(category);
    }
  }
  const facts: Fact[] = [];
  if (Array.isArray(factsRaw) && factsRaw.length <= MAX_LIST) {
    for (const entry of factsRaw as unknown[]) {
      if (!isRecord(entry)) continue;
      const subject = own(entry, 'subject');
      const attribute = cleanText(own(entry, 'attribute'), MAX_SHORT);
      const status = cleanText(own(entry, 'status'), MAX_SHORT);
      const raw = own(entry, 'value');
      if (typeof subject !== 'string' || !SUBJECTS.includes(subject)) continue;
      if (attribute === undefined || status === undefined) continue;
      let value: string | null;
      if (raw === null) value = null;
      else if (typeof raw === 'boolean') value = raw ? 'Yes' : 'No';
      else if (typeof raw === 'number' && Number.isFinite(raw)) value = String(raw);
      else if (typeof raw === 'string') {
        const text = cleanText(raw, MAX_SHORT);
        if (text === undefined) continue;
        value = text;
      } else continue;
      facts.push(Object.freeze({ subject: subject as FactSubject, attribute, value, status }));
    }
  }
  return { systems: Object.freeze(systems), facts: Object.freeze(facts) };
}

const MEDIA_TYPE = /^(image|video|audio)\/[A-Za-z0-9][A-Za-z0-9.+-]{0,100}$/;

/** A link the page may hand to an element: https, no credentials, no fragment trick. */
export function safeMediaUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096 || /[\s\p{Cc}]/u.test(value))
    return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return undefined;
  return url.href;
}

/**
 * The released-media shape, valid in full or nothing at all. `NOT_RELEASED` (the server default
 * until OD-W4-15), an empty list, any malformed asset or an expired link yields null, and a null
 * renders no tile and no placeholder: the screen never implies media exists.
 */
function mediaOf(value: unknown, nowMs: number): readonly MediaItem[] | null {
  if (!isRecord(value) || own(value, 'state') !== 'AVAILABLE') return null;
  const assets = own(value, 'assets');
  if (!Array.isArray(assets) || assets.length === 0 || assets.length > MAX_LIST) return null;
  const items: MediaItem[] = [];
  for (const asset of assets as unknown[]) {
    if (!isRecord(asset)) return null;
    const id = own(asset, 'asset_id');
    const contentType = own(asset, 'content_type');
    const url = safeMediaUrl(own(asset, 'read_url'));
    const expires = own(asset, 'expires_at');
    if (typeof id !== 'string' || !UUID.test(id)) return null;
    if (typeof contentType !== 'string') return null;
    const kind = MEDIA_TYPE.exec(contentType)?.[1];
    if (kind === undefined || url === undefined) return null;
    if (typeof expires !== 'string') return null;
    const expiresMs = Date.parse(expires);
    if (Number.isNaN(expiresMs) || expiresMs <= nowMs) return null;
    items.push(Object.freeze({ kind: kind as MediaKind, contentType, url }));
  }
  return Object.freeze(items);
}

/**
 * The response body as a brief answer. `requestId` is the id this screen asked for: a body that
 * names a different request is not this request's brief and is refused as unreadable.
 */
export function parseBrief(raw: unknown, requestId: string, nowMs: number): BriefAnswer {
  if (!isRecord(raw)) return { kind: 'unreadable' };
  const state = own(raw, 'state');
  const safety = own(raw, 'safety');
  const notice = isRecord(safety) ? cleanText(own(safety, 'notice'), MAX_NOTICE) : undefined;
  if (state === 'STOPPED') {
    // the safety notice alone: nothing else of the body is read, even if present
    return notice === undefined ? { kind: 'unreadable' } : { kind: 'stopped', notice };
  }
  if (state !== 'READY' || notice === undefined) return { kind: 'unreadable' };
  // the codes that prove the preliminary wording: anything else is not a brief this app can state
  if (own(raw, 'label') !== 'PRELIMINARY' || own(raw, 'technician_confirmed') !== false)
    return { kind: 'unreadable' };
  // `scope` is never served to a technician (ruling D5): the copy "not a scope of work" rests on this
  if (own(raw, 'scope') !== null) return { kind: 'unreadable' };
  const id = own(raw, 'request_id');
  if (typeof id !== 'string' || id.toLowerCase() !== requestId.toLowerCase())
    return { kind: 'unreadable' };
  const presentation = presentationOf(own(raw, 'presentation'));
  const context = contextOf(own(raw, 'property_context'));
  return {
    kind: 'ready',
    brief: Object.freeze({
      safetyNotice: notice,
      presentation,
      // a recommendation is never shown without the governed words that qualify it
      recommendations:
        presentation === null ? Object.freeze([]) : recommendationsOf(own(raw, 'recommendations')),
      equipment: equipmentOf(own(raw, 'equipment')),
      postalCode: postalCodeOf(own(raw, 'area')),
      systems: context.systems,
      facts: context.facts,
      media: mediaOf(own(raw, 'media'), nowMs),
    }),
  };
}

export function isRequestId(value: string): boolean {
  return UUID.test(value);
}

/**
 * One read. Any 403 is the neutral refusal (the route answers one byte-identical 403 for every
 * non-assignee case, and a withdrawn permission is also a 403: neither proves a reason). The 409
 * `DIAGNOSIS_RESULT_NOT_READY` is a safe not-ready state. Every other failure stays a failure.
 */
export async function loadBrief(
  api: Reader,
  requestId: string,
  correlationId: string,
  nowMs: number = Date.now(),
): Promise<ApiResult<BriefAnswer>> {
  const answer = await api.call('getTechnicianDiagnosticBrief', {
    params: { requestId },
    correlationId,
  });
  if (answer.ok) return { ...answer, data: parseBrief(answer.data, requestId, nowMs) };
  const { failure } = answer;
  const settled = (data: BriefAnswer): ApiResult<BriefAnswer> => ({
    ok: true,
    status: 200,
    replayed: false,
    correlationId,
    data,
  });
  if (classifyFailure(failure) === 'forbidden') return settled({ kind: 'refused' });
  if (
    failure.kind === 'api' &&
    failure.status === 409 &&
    failure.code === 'DIAGNOSIS_RESULT_NOT_READY'
  ) {
    return settled({ kind: 'not_ready' });
  }
  return answer;
}

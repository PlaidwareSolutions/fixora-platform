import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';
import { ADMIN_ME, ME_ID, type Recorded } from './geography-stub';

/**
 * A real-shaped stand-in for the twelve Growth staff routes the campaign screens call (FIX-MGMT-010
 * AC-2). It keeps state and answers with the contract's envelopes and codes, applying the server's
 * rules the screens depend on: the one campaign type (`GROWTH_CAMPAIGN_TYPE_UNDECIDED`); the closed
 * and the gated attributes (`GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED`,
 * `GROWTH_SEGMENT_ATTRIBUTE_GATED`); a criterion value that is a code or an identifier; an audience
 * a version names takes no more criteria (`GROWTH_WRITE_CONFLICT`); the campaign's
 * `expected_version` (`VERSION_CONFLICT`); the state machine (`GROWTH_CAMPAIGN_NOT_DRAFT`,
 * `GROWTH_INVALID_STATE_TRANSITION`); an audience with a criterion before validation and only the
 * validated version approved (`GROWTH_PRECONDITION_NOT_MET`); a run in the future; the second
 * person, refused when the approver created the campaign, wrote the version, its audience or one of its
 * criteria, or validated it (`GROWTH_APPROVER_IS_DRAFTER`); the lists newest first, a page at a time; the reason;
 * the power-action rule on approve and start (`AUTH_RECENT_SIGN_IN_REQUIRED` while `recentSignIn` is
 * false) and idempotency. `actor` stands for the signed-in staff member. Anything else the screens
 * send, the per-person reads above all, is a violation a test asserts is empty. Not modelled,
 * because no test depends on it: the approver's and the proposer's eligibility, the server's order
 * of checks, the exact number a command adds to the campaign's version (one here), and what a run does to recipients (the counts are fixed). Rule R-1: stubs only.
 */

const NIL = '00000000-0000-4000-8000-000000000000';
const BASE = '/api/v1/manage/growth';
const TYPE = 'SEASONAL_MAINTENANCE_REMINDER';

export const ADMIN_B = '11111111-1111-4111-8111-11111111111b';
export const ADMIN_C = '11111111-1111-4111-8111-11111111111c';
export const SEEDED_AUDIENCE = 'e0000000-0000-4000-8000-000000000001';
export const SEEDED_CAMPAIGN = 'f0000000-0000-4000-8000-000000000001';
export const RUN_COUNTS = Object.freeze({ SENT: 3, SUPPRESSED: 2, INELIGIBLE: 1 });

const KEYS = [
  'policy-version.read',
  'campaign.read',
  'campaign.draft',
  'campaign.approve',
  'campaign.run',
];
const data = (ADMIN_ME.body as { data: Record<string, unknown> }).data;

export const campaignsMe = (
  userId: string = ME_ID,
  permissions: readonly string[] = KEYS,
): MeAnswer => ({
  status: 200,
  body: { data: { ...data, user_id: userId, permissions }, meta: {} },
});

export const CAMPAIGNS_ME = campaignsMe();
/** Reads the campaigns, may change nothing. */
export const CAMPAIGNS_READER_ME = campaignsMe(ME_ID, ['policy-version.read', 'campaign.read']);
/** Admitted to the shell without `campaign.read`. */
export const NO_CAMPAIGNS_ME = campaignsMe(ME_ID, ['policy-version.read']);

interface StubSegment {
  id: string;
  audience_definition_id: string;
  attribute: string;
  attribute_value: string | null;
  created_at: string;
}
interface StubAudience {
  id: string;
  display_name: string;
  created_at: string;
  segments: StubSegment[];
  /** Not answered: who wrote the audience and each criterion, for the second-person rule. */
  authors: Set<string>;
}
interface StubVersion {
  id: string;
  campaign_id: string;
  version_number: number;
  audience_definition_id: string | null;
  trigger_type: string | null;
  created_at: string;
}
interface StubRun {
  id: string;
  campaign_id: string;
  campaign_version_id: string;
  scheduled_for: string;
  started_at: string | null;
  ended_at: string | null;
  version: number;
}
export interface StubCampaign {
  id: string;
  campaign_type: string;
  display_name: string;
  state: string;
  state_changed_at: string;
  version: number;
  created_at: string;
  updated_at: string;
  created_by_user_id: string | null;
  validated_version_id: string | null;
  validated_by_user_id: string | null;
  validated_at: string | null;
  approved_version_id: string | null;
  approved_by_user_id: string | null;
  approved_at: string | null;
  versions: StubVersion[];
  runs: StubRun[];
}

const err = (status: number, code: string, details: Record<string, unknown> = {}): ApiAnswer => ({
  status,
  body: {
    error: { code, message: 'SERVER PROSE THAT MUST NOT BE SHOWN', retryable: false, details },
  },
});
const ok = (payload: unknown, status = 200): ApiAnswer => ({
  status,
  body: { data: payload, meta: { request_id: NIL, correlation_id: NIL } },
});
const invalid = (...fields: string[]): ApiAnswer => err(400, 'GROWTH_REQUEST_INVALID', { fields });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const OPEN = ['OPEN_SERVICE_REGION', 'MARKETING_CONSENT', 'COMMUNICATION_PREFERENCE'];
const GATED = ['EQUIPMENT_TYPE', 'PAST_SERVICE'];
const badName = (value: unknown): boolean =>
  typeof value !== 'string' ||
  value.trim() === '' ||
  Array.from(value).length > 200 ||
  /\p{Cc}/u.test(value);

let next = 100;
const newId = (): string => `90000000-0000-4000-8000-${String(++next).padStart(12, '0')}`;
let clock = Date.parse('2026-12-01T09:00:00.000Z');
/** Each record a second after the last, so "newest first" is a fact, not an accident. */
const tick = (): string => new Date((clock += 1000)).toISOString();

const FIELDS: Readonly<Record<string, readonly string[]>> = {
  campaigns: ['campaign_type', 'display_name', 'reason'],
  segments: [
    'audience_definition_id',
    'audience_display_name',
    'attribute',
    'attribute_value',
    'reason',
  ],
  versions: ['audience_definition_id', 'expected_version', 'reason'],
  validation: ['campaign_version_id', 'expected_version', 'reason'],
  schedule: ['campaign_version_id', 'scheduled_for', 'expected_version', 'reason'],
  run: ['expected_version', 'reason'],
  pause: ['expected_version', 'reason'],
  completion: ['expected_version', 'reason'],
};

export class CampaignsStub {
  /** Oldest first; the list reads answer newest first. */
  readonly campaigns: StubCampaign[] = [];
  readonly audiences: StubAudience[] = [];
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  recentSignIn = true;
  /** The size of a page of campaigns (the server's is 50). */
  pageSize = 50;
  /** The audience read says older audiences exist beyond the page. */
  audiencesCut = false;
  actor: string = ME_ID;
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();

  /** One audience with a criterion, written by a third administrator, and one draft campaign. */
  static seeded(): CampaignsStub {
    const stub = new CampaignsStub();
    const at = tick();
    stub.audiences.push({
      id: SEEDED_AUDIENCE,
      display_name: 'Consenting households',
      created_at: at,
      authors: new Set([ADMIN_C]),
      segments: [
        {
          id: newId(),
          audience_definition_id: SEEDED_AUDIENCE,
          attribute: 'MARKETING_CONSENT',
          attribute_value: null,
          created_at: at,
        },
      ],
    });
    stub.campaigns.push(stub.draft(SEEDED_CAMPAIGN, 'Autumn heating check', ADMIN_C));
    return stub;
  }

  private draft(id: string, name: string, by: string): StubCampaign {
    const at = tick();
    return {
      id,
      campaign_type: TYPE,
      display_name: name,
      state: 'DRAFT',
      state_changed_at: at,
      version: 1,
      created_at: at,
      updated_at: at,
      created_by_user_id: by,
      validated_version_id: null,
      validated_by_user_id: null,
      validated_at: null,
      approved_version_id: null,
      approved_by_user_id: null,
      approved_at: null,
      versions: [],
      runs: [],
    };
  }

  /** Adds `count` more draft campaigns, for the paging tests. */
  addDrafts(count: number): void {
    for (let i = 1; i <= count; i += 1) {
      this.campaigns.push(this.draft(newId(), `Reminder ${String(i)}`, ADMIN_C));
    }
  }

  campaign(id: string): StubCampaign | undefined {
    return this.campaigns.find((c) => c.id === id);
  }

  byName(name: string): StubCampaign | undefined {
    return this.campaigns.find((c) => c.display_name === name);
  }

  commands(): Recorded[] {
    return this.requests.filter((r) => r.method === 'POST');
  }

  /** Another administrator changes the campaign behind the screen's back. */
  touchBehind(id: string): void {
    const campaign = this.campaign(id);
    if (campaign !== undefined) this.bump(campaign);
  }

  private inUse(audienceId: string): boolean {
    return this.campaigns.some((c) =>
      c.versions.some((v) => v.audience_definition_id === audienceId),
    );
  }

  private bump(campaign: StubCampaign, state?: string): void {
    const at = tick();
    campaign.version += 1;
    campaign.updated_at = at;
    if (state !== undefined) {
      campaign.state = state;
      campaign.state_changed_at = at;
    }
  }

  private audienceView(audience: StubAudience) {
    return {
      id: audience.id,
      display_name: audience.display_name,
      created_at: audience.created_at,
      in_use: this.inUse(audience.id),
      segments: audience.segments,
    };
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method } = request;
    const [path = ''] = request.path.split('?');
    if (path === '/api/v1/me' || path === '/api/v1/manage/policies') return undefined;
    const key = request.headers['idempotency-key'];
    this.requests.push({ method, path, key, body: request.body });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (!path.startsWith(`${BASE}/`)) {
      this.violations.push(`${method} ${path}: not a route of these screens`);
      return err(404, 'API_ROUTE_NOT_FOUND');
    }
    const rest = path.slice(BASE.length);
    if (method === 'GET') {
      if (key !== undefined) this.violations.push(`${method} ${path}: a key on a read`);
      return this.read(rest, request.query, `${method} ${path}`);
    }
    const onCampaign =
      /^\/campaigns\/([0-9a-f-]{36})\/(versions|validation|schedule|run|pause|completion)$/.exec(
        rest,
      );
    const shape =
      rest === '/campaigns' ? 'campaigns' : rest === '/segments' ? 'segments' : undefined;
    if (method !== 'POST' || (onCampaign === null && shape === undefined)) {
      this.violations.push(`${method} ${path}: not a route of these screens`);
      return err(404, 'API_ROUTE_NOT_FOUND');
    }
    if (key === undefined || key === '') {
      this.violations.push(`${method} ${path}: no Idempotency-Key`);
      return err(400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    const step = onCampaign?.[2] ?? shape ?? '';
    if (!this.recentSignIn && (step === 'schedule' || step === 'run')) {
      return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
    }
    const body = (request.body ?? {}) as Record<string, unknown>;
    const extra = Object.keys(body).filter((f) => !(FIELDS[step] ?? []).includes(f));
    if (extra.length > 0) this.violations.push(`${method} ${path}: fields ${extra.join(',')}`);
    const fingerprint = `${path} ${JSON.stringify(body)}`;
    const stored = this.stored.get(key);
    if (stored !== undefined) {
      if (stored.fingerprint !== fingerprint) return err(409, 'IDEMPOTENCY_KEY_REUSED');
      return stored.answer;
    }
    const reason = body.reason;
    if (typeof reason !== 'string' || reason.trim() === '' || reason.length > 1000) {
      return invalid('reason');
    }
    const answer =
      onCampaign === null
        ? shape === 'campaigns'
          ? this.createCampaign(body)
          : this.createSegment(body)
        : this.command(onCampaign[1] ?? '', step, body);
    // only an applied command is kept for a replay, as the server keeps it
    if (answer.status < 300) this.stored.set(key, { fingerprint, answer });
    return answer;
  };

  private read(rest: string, query: Readonly<Record<string, string>>, what: string): ApiAnswer {
    if (rest === '/campaigns') {
      const { after } = query;
      const newest = [...this.campaigns].reverse();
      const from = after === undefined ? 0 : newest.findIndex((c) => c.id === after) + 1;
      if (after !== undefined && !UUID.test(after)) return invalid('after');
      // a cursor the server does not know answers an empty page
      if (after !== undefined && from === 0) return ok({ campaigns: [], next_after: null });
      const page = newest.slice(from, from + this.pageSize);
      return ok({
        campaigns: page.map((root) => ({
          id: root.id,
          campaign_type: root.campaign_type,
          display_name: root.display_name,
          state: root.state,
          state_changed_at: root.state_changed_at,
          version: root.version,
          created_at: root.created_at,
        })),
        next_after: from + this.pageSize < newest.length ? (page.at(-1)?.id ?? null) : null,
      });
    }
    if (rest === '/audiences') {
      const newest = [...this.audiences].reverse();
      return ok({
        audiences: newest.map((a) => this.audienceView(a)),
        next_after: this.audiencesCut ? (newest.at(-1)?.id ?? null) : null,
      });
    }
    const one = /^\/campaigns\/([0-9a-f-]{36})$/.exec(rest);
    if (one !== null) {
      const campaign = this.campaign(one[1] ?? '');
      return campaign === undefined ? err(404, 'GROWTH_CAMPAIGN_NOT_FOUND') : ok(campaign);
    }
    const run = /^\/campaign-runs\/([0-9a-f-]{36})$/.exec(rest);
    if (run !== null) {
      const found = this.campaigns.flatMap((c) => c.runs).find((r) => r.id === run[1]);
      if (found === undefined) return err(404, 'GROWTH_CAMPAIGN_RUN_NOT_FOUND');
      return ok({ ...found, recipient_counts: found.started_at === null ? {} : RUN_COUNTS });
    }
    this.violations.push(`${what}: not a route of these screens`);
    return err(404, 'API_ROUTE_NOT_FOUND');
  }

  private createCampaign(body: Record<string, unknown>): ApiAnswer {
    if (typeof body.campaign_type !== 'string') return invalid('campaign_type');
    if (badName(body.display_name)) return invalid('display_name');
    if (body.campaign_type !== TYPE) return err(422, 'GROWTH_CAMPAIGN_TYPE_UNDECIDED');
    const campaign = this.draft(newId(), body.display_name as string, this.actor);
    this.campaigns.push(campaign);
    return ok(campaign, 201);
  }

  private createSegment(body: Record<string, unknown>): ApiAnswer {
    const { attribute, attribute_value: value } = body;
    const id = body.audience_definition_id;
    const name = body.audience_display_name;
    if ((id === undefined) === (name === undefined)) {
      return invalid('audience_definition_id', 'audience_display_name');
    }
    if (typeof attribute !== 'string') return invalid('attribute');
    if (GATED.includes(attribute)) return err(422, 'GROWTH_SEGMENT_ATTRIBUTE_GATED');
    if (!OPEN.includes(attribute)) return err(422, 'GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED');
    if (attribute === 'MARKETING_CONSENT') {
      if (value !== undefined) return invalid('attribute_value');
    } else if (typeof value !== 'string' || !(CODE.test(value) || UUID.test(value))) {
      return invalid('attribute_value');
    }
    let audience: StubAudience | undefined;
    if (id !== undefined) {
      if (typeof id !== 'string' || !UUID.test(id)) return invalid('audience_definition_id');
      audience = this.audiences.find((a) => a.id === id);
      if (audience === undefined) return err(404, 'GROWTH_AUDIENCE_DEFINITION_NOT_FOUND');
      if (this.inUse(audience.id)) return err(409, 'GROWTH_WRITE_CONFLICT');
    } else {
      if (badName(name)) return invalid('audience_display_name');
      audience = {
        id: newId(),
        display_name: name as string,
        created_at: tick(),
        segments: [],
        authors: new Set(),
      };
      this.audiences.push(audience);
    }
    const segment: StubSegment = {
      id: newId(),
      audience_definition_id: audience.id,
      attribute,
      attribute_value: typeof value === 'string' ? value : null,
      created_at: tick(),
    };
    audience.segments.push(segment);
    audience.authors.add(this.actor);
    return ok(segment, 201);
  }

  private command(id: string, step: string, body: Record<string, unknown>): ApiAnswer {
    const expected = body.expected_version;
    if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 1) {
      return invalid('expected_version');
    }
    const campaign = this.campaign(id);
    if (campaign === undefined) return err(404, 'GROWTH_CAMPAIGN_NOT_FOUND');
    if (expected !== campaign.version) {
      return err(409, 'VERSION_CONFLICT', { current_version: campaign.version });
    }
    const wrongState = err(409, 'GROWTH_INVALID_STATE_TRANSITION');
    if (step === 'versions') {
      const audienceId = body.audience_definition_id;
      if (typeof audienceId !== 'string' || !UUID.test(audienceId)) {
        return invalid('audience_definition_id');
      }
      if (campaign.state !== 'DRAFT') return err(409, 'GROWTH_CAMPAIGN_NOT_DRAFT');
      if (!this.audiences.some((a) => a.id === audienceId)) {
        return err(404, 'GROWTH_AUDIENCE_DEFINITION_NOT_FOUND');
      }
      campaign.versions.push({
        id: newId(),
        campaign_id: campaign.id,
        version_number: campaign.versions.length + 1,
        audience_definition_id: audienceId,
        trigger_type: 'STAFF_SCHEDULED',
        created_at: tick(),
      });
      this.versionAuthors.set(campaign.versions.at(-1)?.id ?? '', this.actor);
      this.bump(campaign);
      return ok(campaign, 201);
    }
    if (step === 'validation' || step === 'schedule') {
      const versionId = body.campaign_version_id;
      if (typeof versionId !== 'string' || !UUID.test(versionId)) {
        return invalid('campaign_version_id');
      }
      const version = campaign.versions.find((v) => v.id === versionId);
      if (version === undefined) return err(404, 'GROWTH_CAMPAIGN_VERSION_NOT_FOUND');
      const audience = this.audiences.find((a) => a.id === version.audience_definition_id);
      if (step === 'validation') {
        if (campaign.state !== 'DRAFT') return wrongState;
        if (audience === undefined || audience.segments.length === 0) {
          return err(409, 'GROWTH_PRECONDITION_NOT_MET', { precondition: 'SEGMENTS_MISSING' });
        }
        campaign.validated_version_id = version.id;
        campaign.validated_by_user_id = this.actor;
        campaign.validated_at = tick();
        this.bump(campaign, 'VALIDATED');
        return ok(campaign);
      }
      const scheduledFor = body.scheduled_for;
      if (typeof scheduledFor !== 'string' || !(Date.parse(scheduledFor) > Date.now())) {
        return invalid('scheduled_for');
      }
      if (campaign.state !== 'VALIDATED') return wrongState;
      if (version.id !== campaign.validated_version_id) {
        return err(409, 'GROWTH_PRECONDITION_NOT_MET', { precondition: 'VERSION_NOT_VALIDATED' });
      }
      const drafters = new Set([
        campaign.created_by_user_id,
        this.versionAuthors.get(version.id),
        campaign.validated_by_user_id,
        ...(audience?.authors ?? []),
      ]);
      if (drafters.has(this.actor)) return err(422, 'GROWTH_APPROVER_IS_DRAFTER');
      campaign.approved_version_id = version.id;
      campaign.approved_by_user_id = this.actor;
      campaign.approved_at = tick();
      campaign.runs.push({
        id: newId(),
        campaign_id: campaign.id,
        campaign_version_id: version.id,
        scheduled_for: new Date(scheduledFor).toISOString(),
        started_at: null,
        ended_at: null,
        version: 1,
      });
      this.bump(campaign, 'SCHEDULED');
      return ok(campaign);
    }
    const run = campaign.runs.at(-1);
    if (step === 'run') {
      if (campaign.state !== 'SCHEDULED' || run === undefined) return wrongState;
      run.started_at = tick();
      run.version += 1;
      this.bump(campaign, 'RUNNING');
      return ok(campaign);
    }
    if (step === 'pause') {
      if (campaign.state !== 'RUNNING') return wrongState;
      this.bump(campaign, 'PAUSED');
      return ok(campaign);
    }
    if ((campaign.state !== 'RUNNING' && campaign.state !== 'PAUSED') || run === undefined) {
      return wrongState;
    }
    run.ended_at = tick();
    run.version += 1;
    this.bump(campaign, 'COMPLETED');
    return ok(campaign);
  }

  /** Not answered: who wrote each version, for the second-person rule. */
  private readonly versionAuthors = new Map<string, string>();
}

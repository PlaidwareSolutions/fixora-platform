import { APP_ENVIRONMENTS, ConfigError, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { apiSection, apiSettingsFrom } from './config.js';
import { NO_CORS_ORIGINS } from './http/cors.js';

const runtime = {
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-api',
  SERVICE_VERSION: 'test',
};
const complete = {
  ...runtime,
  PORT: '0',
  API_BODY_LIMIT_BYTES: '1024',
  API_REQUEST_TIMEOUT_MS: '100',
  API_HEALTH_CHECK_TIMEOUT_MS: '50',
  API_CORS_ALLOWED_ORIGINS: 'none',
};

describe('the api configuration section', () => {
  test('declares three required integer settings and one defaulted log level owned by FIX-API-001, three optional stream settings owned by FIX-API-006 the required origin list owned by FIX-SEC-002 and the switch of OD-W4-09, none secret', () => {
    expect(apiSection.name).toBe('api');
    expect(Object.keys(apiSection.fields)).toEqual([
      'PORT',
      'API_BODY_LIMIT_BYTES',
      'API_REQUEST_TIMEOUT_MS',
      'API_HEALTH_CHECK_TIMEOUT_MS',
      'API_SSE_HEARTBEAT_MS',
      'API_SSE_MAX_LIFETIME_MS',
      'API_SSE_MAX_STREAMS',
      'API_CORS_ALLOWED_ORIGINS',
      'ORGANIZATION_INVITATION_LIFETIME_MS',
      'DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES',
      'DIAGNOSIS_MEDIA_MAX_SIZE_BYTES',
      'DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES',
      'DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE',
      'DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS',
      'SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES',
      'SUPPLY_EVIDENCE_MAX_SIZE_BYTES',
      'SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES',
      'SERVICE_EVIDENCE_MAX_SIZE_BYTES',
      'TECHNICIAN_CUSTOMER_DISCLOSURE',
      'ENGAGEMENT_DELIVERY_DRILL_RECIPIENT',
      'API_LOG_LEVEL',
    ]);
    for (const key of [
      'PORT',
      'API_BODY_LIMIT_BYTES',
      'API_REQUEST_TIMEOUT_MS',
      'API_HEALTH_CHECK_TIMEOUT_MS',
    ] as const) {
      const spec = apiSection.fields[key].spec;
      expect(spec.kind).toBe('integer');
      expect(spec.presence).toBe('required');
      expect(spec.defaultValue).toBeUndefined();
    }
    const level = apiSection.fields.API_LOG_LEVEL.spec;
    expect([level.kind, level.presence, level.defaultValue]).toEqual(['enum', 'default', 'info']);
    for (const key of [
      'API_SSE_HEARTBEAT_MS',
      'API_SSE_MAX_LIFETIME_MS',
      'API_SSE_MAX_STREAMS',
    ] as const) {
      const spec = apiSection.fields[key].spec;
      expect([spec.kind, spec.presence, spec.defaultValue, spec.owner]).toEqual([
        'integer',
        'optional',
        undefined,
        'FIX-API-006',
      ]);
    }
    const origins = apiSection.fields.API_CORS_ALLOWED_ORIGINS.spec;
    expect([origins.kind, origins.presence, origins.defaultValue, origins.owner]).toEqual([
      'string',
      'required',
      undefined,
      'FIX-SEC-002',
    ]);
    for (const [key, field] of Object.entries(apiSection.fields)) {
      expect(field.spec.secret).toBe(false);
      if (
        !key.startsWith('API_SSE_') &&
        key !== 'API_HEALTH_CHECK_TIMEOUT_MS' &&
        key !== 'API_CORS_ALLOWED_ORIGINS' &&
        key !== 'ORGANIZATION_INVITATION_LIFETIME_MS' &&
        !key.startsWith('DIAGNOSIS_MEDIA_') &&
        !key.startsWith('SUPPLY_EVIDENCE_') &&
        !key.startsWith('SERVICE_EVIDENCE_') &&
        key !== 'TECHNICIAN_CUSTOMER_DISCLOSURE' &&
        key !== 'ENGAGEMENT_DELIVERY_DRILL_RECIPIENT'
      )
        expect(field.spec.owner).toBe('FIX-API-001');
    }
    // FIX-ID-007 (OD-W3-08): optional, no default in code, owned by the requirement
    const lifetime = apiSection.fields.ORGANIZATION_INVITATION_LIFETIME_MS.spec;
    expect([lifetime.kind, lifetime.presence, lifetime.defaultValue, lifetime.owner]).toEqual([
      'integer',
      'optional',
      undefined,
      'FIX-ID-007',
    ]);
  });

  test('loads beside the runtime section and maps to the frozen server settings, the log level defaulting to info', () => {
    const { config } = loadServerConfig({ source: complete, sections: [apiSection] });
    const settings = apiSettingsFrom(config.api, 'development');
    expect(settings).toEqual({
      port: 0,
      bodyLimitBytes: 1024,
      requestTimeoutMs: 100,
      logLevel: 'info',
      healthCheckTimeoutMs: 50,
      stream: undefined,
      cors: NO_CORS_ORIGINS,
      organizationInvitationLifetimeMs: undefined,
      mediaLimits: null,
      evidenceLimits: null,
      workOrderEvidenceLimits: null,
      technicianCustomerDisclosure: false,
    });
    expect(Object.isFrozen(settings)).toBe(true);
    const explicit = loadServerConfig({
      source: {
        ...complete,
        PORT: '65535',
        API_BODY_LIMIT_BYTES: '1048576',
        API_LOG_LEVEL: 'debug',
      },
      sections: [apiSection],
    });
    expect(explicit.config.api.PORT).toBe(65535);
    expect(apiSettingsFrom(explicit.config.api, 'development').logLevel).toBe('debug');
  });

  test('refuses a missing, non-integer, out-of-range or unknown-level setting at start-up, naming the key', () => {
    const withoutPort = Object.fromEntries(
      Object.entries(complete).filter(([key]) => key !== 'PORT'),
    );
    const bad: Record<string, Record<string, string>> = {
      PORT: withoutPort,
      'PORT above': { ...complete, PORT: '65536' },
      'PORT negative': { ...complete, PORT: '-1' },
      'PORT fraction': { ...complete, PORT: '80.5' },
      API_BODY_LIMIT_BYTES: { ...complete, API_BODY_LIMIT_BYTES: '1023' },
      API_REQUEST_TIMEOUT_MS: { ...complete, API_REQUEST_TIMEOUT_MS: '99' },
      // half of the platform's longest lease: Commerce waits for that lease before it frees a hold
      'API_REQUEST_TIMEOUT_MS above': { ...complete, API_REQUEST_TIMEOUT_MS: '300001' },
      API_LOG_LEVEL: { ...complete, API_LOG_LEVEL: 'verbose' },
      API_CORS_ALLOWED_ORIGINS: Object.fromEntries(
        Object.entries(complete).filter(([key]) => key !== 'API_CORS_ALLOWED_ORIGINS'),
      ),
      'API_CORS_ALLOWED_ORIGINS empty': { ...complete, API_CORS_ALLOWED_ORIGINS: '  ' },
    };
    for (const [label, source] of Object.entries(bad)) {
      const key = label.split(' ')[0] ?? label;
      let thrown: unknown;
      try {
        loadServerConfig({ source, sections: [apiSection] });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, label).toBeInstanceOf(ConfigError);
      expect(JSON.stringify((thrown as ConfigError).findings), label).toContain(key);
    }
  });

  test('the stream settings are set together or not at all, the heartbeat shorter than the lifetime (FIX-API-006 D9)', () => {
    const load = (extra: Record<string, string>) =>
      apiSettingsFrom(
        loadServerConfig({ source: { ...complete, ...extra }, sections: [apiSection] }).config.api,
        'development',
      );
    expect(
      load({
        API_SSE_HEARTBEAT_MS: '15000',
        API_SSE_MAX_LIFETIME_MS: '600000',
        API_SSE_MAX_STREAMS: '100',
      }).stream,
    ).toEqual({ heartbeatMs: 15000, maxLifetimeMs: 600000, maxStreams: 100 });
    expect(() => load({ API_SSE_HEARTBEAT_MS: '15000' })).toThrow(/together/);
    expect(() =>
      load({
        API_SSE_HEARTBEAT_MS: '60000',
        API_SSE_MAX_LIFETIME_MS: '30000',
        API_SSE_MAX_STREAMS: '1',
      }),
    ).toThrow(/shorter/);
    expect(() =>
      load({
        API_SSE_HEARTBEAT_MS: '999',
        API_SSE_MAX_LIFETIME_MS: '600000',
        API_SSE_MAX_STREAMS: '1',
      }),
    ).toThrow(ConfigError);
  });

  test.each<[string, string, Record<string, string>, string[]]>([
    [
      'one stream setting of three',
      'FIX-API-006',
      { API_SSE_MAX_STREAMS: '7' },
      ['CONFIG_MISSING API_SSE_HEARTBEAT_MS', 'CONFIG_MISSING API_SSE_MAX_LIFETIME_MS'],
    ],
    [
      'a heartbeat that is too long',
      'FIX-API-006',
      {
        API_SSE_HEARTBEAT_MS: '60000',
        API_SSE_MAX_LIFETIME_MS: '30000',
        API_SSE_MAX_STREAMS: '1',
      },
      ['CONFIG_INVALID API_SSE_HEARTBEAT_MS'],
    ],
    [
      'a readiness bound that is too long',
      'FIX-OBS-001',
      { API_HEALTH_CHECK_TIMEOUT_MS: '30000' },
      ['CONFIG_INVALID API_HEALTH_CHECK_TIMEOUT_MS'],
    ],
    [
      'two media settings of four',
      'FIX-VS-002',
      { DIAGNOSIS_MEDIA_MAX_SIZE_BYTES: '7777', DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE: '7777' },
      [
        'CONFIG_MISSING DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES',
        'CONFIG_MISSING DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS',
      ],
    ],
    [
      'a photo size alone',
      'FIX-VS-002',
      { DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES: '7777' },
      ['CONFIG_INVALID DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES'],
    ],
    [
      'a photo size above the general one',
      'FIX-VS-002',
      {
        DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES: 'image/jpeg',
        DIAGNOSIS_MEDIA_MAX_SIZE_BYTES: '7777',
        DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE: '1',
        DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS: '60',
        DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES: '30000',
      },
      ['CONFIG_INVALID DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES'],
    ],
    [
      'a size without the types',
      'FIX-VS-003',
      { SUPPLY_EVIDENCE_MAX_SIZE_BYTES: '7777' },
      ['CONFIG_MISSING SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES'],
    ],
    [
      'types without the size',
      'FIX-SVC-002',
      { SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES: 'image/planted' },
      ['CONFIG_MISSING SERVICE_EVIDENCE_MAX_SIZE_BYTES'],
    ],
    [
      'an origin that is none',
      'FIX-SEC-002',
      { API_CORS_ALLOWED_ORIGINS: 'https://planted.invalid/x' },
      ['CONFIG_INVALID API_CORS_ALLOWED_ORIGINS'],
    ],
  ])(
    '%s is a finding that names the setting and its owner, never a value',
    (_label, owner, extra, expected) => {
      let thrown: unknown;
      try {
        apiSettingsFrom(
          loadServerConfig({ source: { ...complete, ...extra }, sections: [apiSection] }).config
            .api,
          'development',
        );
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ConfigError);
      const { findings } = thrown as ConfigError;
      expect(findings.map(({ code, key }) => `${code} ${key}`)).toEqual(expected);
      expect(findings.every(({ section }) => section === 'api')).toBe(true);
      for (const { key, owner: printed } of findings) expect(printed, key).toBe(owner);
      expect(JSON.stringify(findings)).not.toMatch(/7777|planted|60000|30000/);
    },
  );

  test('the readiness bound must be shorter than the request deadline (FIX-OBS-001 D4)', () => {
    expect(() =>
      apiSettingsFrom(
        loadServerConfig({
          source: { ...complete, API_HEALTH_CHECK_TIMEOUT_MS: '100' },
          sections: [apiSection],
        }).config.api,
        'development',
      ),
    ).toThrow(/shorter than API_REQUEST_TIMEOUT_MS/);
  });

  test('the origin list is none or exact origins, refused at start-up otherwise, naming the key and the position, never the value (FIX-SEC-002 D8)', () => {
    const load = (origins: string, environment: 'development' | 'staging' = 'development') =>
      apiSettingsFrom(
        loadServerConfig({
          source: { ...complete, APP_ENV: environment, API_CORS_ALLOWED_ORIGINS: origins },
          sections: [apiSection],
        }).config.api,
        environment,
      ).cors;
    expect(load('none').origins.size).toBe(0);
    expect([
      ...load('https://app.fixora.invalid, https://ops.fixora.invalid:8443').origins,
    ]).toEqual(['https://app.fixora.invalid', 'https://ops.fixora.invalid:8443']);
    expect([...load('http://localhost:3000,http://127.0.0.1:3001').origins]).toHaveLength(2);
    const refused: Record<string, string> = {
      wildcard: '*',
      'null origin': 'null',
      path: 'https://app.fixora.invalid/app',
      'trailing slash': 'https://app.fixora.invalid/',
      userinfo: 'https://user:pass@app.fixora.invalid',
      query: 'https://app.fixora.invalid?x=1',
      'upper case': 'https://App.fixora.invalid',
      'default port spelled out': 'https://app.fixora.invalid:443',
      duplicate: 'https://app.fixora.invalid,https://app.fixora.invalid',
      'empty item': 'https://app.fixora.invalid,,https://ops.fixora.invalid',
      'none among origins': 'none,https://app.fixora.invalid',
      'not a URL': 'app.fixora.invalid',
      'http host': 'http://app.fixora.invalid',
      'other scheme': 'ftp://app.fixora.invalid',
    };
    for (const [label, origins] of Object.entries(refused)) {
      let thrown: unknown;
      try {
        load(origins);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, label).toBeInstanceOf(ConfigError);
      const message = (thrown as ConfigError).message;
      expect(message, label).toContain('API_CORS_ALLOWED_ORIGINS');
      expect(message, label).not.toContain('fixora.invalid');
      expect(message, label).not.toContain('pass');
    }
    // the finding says which entry, so a list of many is not searched by hand
    const wrong = () => load('https://app.fixora.invalid, https://ops.fixora.invalid/');
    expect(wrong).toThrow(/item 2 is not an exact serialised origin/);
    // http on loopback is a development convenience only
    expect(() => load('http://localhost:3000', 'staging')).toThrow(/https/);
    expect([...load('https://localhost:3000', 'staging').origins]).toEqual([
      'https://localhost:3000',
    ]);
  });
});

describe('the switch of the address for the assigned technician (OD-W4-09)', () => {
  const KEY = 'TECHNICIAN_CUSTOMER_DISCLOSURE';
  const settingOf = (value: string | undefined, environment: string) => {
    const { config } = loadServerConfig({
      source: {
        ...complete,
        APP_ENV: environment,
        ...(value === undefined ? {} : { [KEY]: value }),
      },
      sections: [apiSection],
    });
    return apiSettingsFrom(config.api, config.runtime.APP_ENV).technicianCustomerDisclosure;
  };

  test('it is off unless a deployment says test-data, in every environment', () => {
    for (const environment of APP_ENVIRONMENTS) {
      expect(settingOf(undefined, environment), environment).toBe(false);
      expect(settingOf('off', environment), environment).toBe(false);
    }
    const { spec } = apiSection.fields.TECHNICIAN_CUSTOMER_DISCLOSURE;
    expect([spec.presence, spec.defaultValue, spec.owner]).toEqual([
      'default',
      'off',
      'FIX-TECH-004',
    ]);
  });

  test('test-data starts in Development and Staging only; anywhere else the start is refused, naming the key', () => {
    const accepted = APP_ENVIRONMENTS.filter((environment) => {
      try {
        return settingOf('test-data', environment);
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        expect((error as ConfigError).message).toContain(KEY);
        expect((error as ConfigError).findings[0]?.owner).toBe('FIX-TECH-004');
        return false;
      }
    });
    expect(accepted).toEqual(['development', 'staging']);
    expect(() => settingOf('test-data', 'production')).toThrow(ConfigError);
  });

  test('an unknown word is refused, never read as off or on', () => {
    for (const word of ['on', 'true', 'test', 'TEST-DATA']) {
      expect(() => settingOf(word, 'development'), word).toThrow(ConfigError);
    }
  });
});

describe('the governed media limits (OD-W2-02, FIX-VS-002 F-1)', () => {
  const media = {
    DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES: 'image/jpeg,image/png,image/heic,video/mp4',
    DIAGNOSIS_MEDIA_MAX_SIZE_BYTES: '524288000',
    DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE: '13',
    DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS: '60',
  };
  const settingsOf = (extra: Record<string, string>) =>
    apiSettingsFrom(
      loadServerConfig({ source: { ...complete, ...extra }, sections: [apiSection] }).config.api,
      'development',
    );

  test('absent: the limits stay null so uploads keep refusing', () => {
    expect(settingsOf({}).mediaLimits).toBeNull();
  });

  test('valid: the four keys become the frozen limits of the shape', () => {
    const limits = settingsOf(media).mediaLimits;
    expect(limits).toEqual({
      allowedContentTypes: ['image/jpeg', 'image/png', 'image/heic', 'video/mp4'],
      maxSizeBytes: 524288000,
      maxAssetsPerCase: 13,
      maxDurationSeconds: 60,
    });
    expect(Object.isFrozen(limits)).toBe(true);
    const photo = { DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES: '15728640' };
    expect(settingsOf({ ...media, ...photo }).mediaLimits).toEqual({
      ...limits,
      maxPhotoSizeBytes: 15728640,
    });
  });

  test.each([
    ['alone', {}, '1000'],
    ['above the general one', media, '524288001'],
  ])('a photo size %s refuses to start and names its key', (_name, others, size) => {
    expect(() => settingsOf({ ...others, DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES: size })).toThrow(
      /DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES/,
    );
  });

  test.each([
    ['a partial set', { DIAGNOSIS_MEDIA_MAX_SIZE_BYTES: '1000' }],
    [
      'an empty type in the list',
      { ...media, DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES: 'image/jpeg,' },
    ],
    ['an upper-case type', { ...media, DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES: 'Image/JPEG' }],
    ['a type without a subtype', { ...media, DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES: 'image' }],
    [
      'a repeated type',
      { ...media, DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES: 'image/jpeg,image/jpeg' },
    ],
  ])('refuses %s, naming the keys and no value', (_name, extra) => {
    const run = () => settingsOf(extra);
    expect(run).toThrow(ConfigError);
    expect(run).toThrow(/DIAGNOSIS_MEDIA_/);
    expect(run).not.toThrow(/1000|Image/);
  });

  test.each([
    ['DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES', ' '],
    ['DIAGNOSIS_MEDIA_MAX_SIZE_BYTES', '0'],
    ['DIAGNOSIS_MEDIA_MAX_SIZE_BYTES', '-5'],
    ['DIAGNOSIS_MEDIA_MAX_SIZE_BYTES', '500MB'],
    ['DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES', '0'],
    ['DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE', '1.5'],
    ['DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS', '0'],
    ['DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS', 'sixty'],
  ])('refuses %s=%s at configuration load, naming the key', (key, value) => {
    expect(() =>
      loadServerConfig({ source: { ...complete, ...media, [key]: value }, sections: [apiSection] }),
    ).toThrow(new RegExp(key));
  });
});

describe('the governed credential document limits (OD-SUP-002-01, FIX-VS-003)', () => {
  const evidence = {
    SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES: 'application/pdf,image/jpeg,image/png,image/heic',
    SUPPLY_EVIDENCE_MAX_SIZE_BYTES: '20971520',
  };
  const settingsOf = (extra: Record<string, string>) =>
    apiSettingsFrom(
      loadServerConfig({ source: { ...complete, ...extra }, sections: [apiSection] }).config.api,
      'development',
    );

  test('absent: the limits stay null so document uploads keep refusing', () => {
    expect(settingsOf({}).evidenceLimits).toBeNull();
  });

  test('valid: both keys become the frozen limits', () => {
    const limits = settingsOf(evidence).evidenceLimits;
    expect(limits).toEqual({
      allowedContentTypes: ['application/pdf', 'image/jpeg', 'image/png', 'image/heic'],
      maxSizeBytes: 20971520,
    });
    expect(Object.isFrozen(limits)).toBe(true);
  });

  test.each([
    ['only the size', { SUPPLY_EVIDENCE_MAX_SIZE_BYTES: '1000' }],
    ['only the types', { SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES: 'application/pdf' }],
    [
      'an upper-case type',
      { ...evidence, SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES: 'Application/PDF' },
    ],
    [
      'an empty type in the list',
      { ...evidence, SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES: 'application/pdf,' },
    ],
    [
      'a repeated type',
      { ...evidence, SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES: 'application/pdf,application/pdf' },
    ],
  ])('refuses %s, naming the keys and no value', (_name, extra) => {
    const run = () => settingsOf(extra);
    expect(run).toThrow(ConfigError);
    expect(run).toThrow(/SUPPLY_EVIDENCE_/);
    expect(run).not.toThrow(/1000|Application/);
  });

  test.each([
    ['SUPPLY_EVIDENCE_MAX_SIZE_BYTES', '0'],
    ['SUPPLY_EVIDENCE_MAX_SIZE_BYTES', '20MB'],
  ])('refuses %s=%s at configuration load, naming the key', (key, value) => {
    expect(() =>
      loadServerConfig({
        source: { ...complete, ...evidence, [key]: value },
        sections: [apiSection],
      }),
    ).toThrow(new RegExp(key));
  });
});

describe('the governed work-order evidence limits (OD-SVC-001-01, FIX-SVC-002)', () => {
  const evidence = {
    SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES: 'image/jpeg,image/png,image/heic',
    SERVICE_EVIDENCE_MAX_SIZE_BYTES: '20971520',
  };
  const settingsOf = (extra: Record<string, string>) =>
    apiSettingsFrom(
      loadServerConfig({ source: { ...complete, ...extra }, sections: [apiSection] }).config.api,
      'development',
    );

  test('absent: the limits stay null so no evidence upload link is issued', () => {
    expect(settingsOf({}).workOrderEvidenceLimits).toBeNull();
  });

  test('valid: both keys become the frozen limits, independent of the credential limits', () => {
    const settings = settingsOf(evidence);
    expect(settings.workOrderEvidenceLimits).toEqual({
      allowedContentTypes: ['image/jpeg', 'image/png', 'image/heic'],
      maxSizeBytes: 20971520,
    });
    expect(Object.isFrozen(settings.workOrderEvidenceLimits)).toBe(true);
    expect(settings.evidenceLimits).toBeNull();
  });

  test.each([
    ['only the size', { SERVICE_EVIDENCE_MAX_SIZE_BYTES: '1000' }],
    ['only the types', { SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES: 'image/jpeg' }],
    ['an upper-case type', { ...evidence, SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES: 'Image/JPEG' }],
    [
      'an empty type in the list',
      { ...evidence, SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES: 'image/jpeg,' },
    ],
    [
      'a repeated type',
      { ...evidence, SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES: 'image/png,image/png' },
    ],
  ])('refuses %s, naming the keys and no value', (_name, extra) => {
    const run = () => settingsOf(extra);
    expect(run).toThrow(ConfigError);
    expect(run).toThrow(/SERVICE_EVIDENCE_/);
    expect(run).not.toThrow(/1000|Image/);
  });

  test.each([
    ['SERVICE_EVIDENCE_MAX_SIZE_BYTES', '0'],
    ['SERVICE_EVIDENCE_MAX_SIZE_BYTES', '20MB'],
  ])('refuses %s=%s at configuration load, naming the key', (key, value) => {
    expect(() =>
      loadServerConfig({
        source: { ...complete, ...evidence, [key]: value },
        sections: [apiSection],
      }),
    ).toThrow(new RegExp(key));
  });
});

'use strict';

const nock = require('nock');
const { createAutoBugReporter } = require('../lib/auto-bug');

const SHARED_ORIGIN = 'https://api.test.com';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('auto-bug reporter', () => {
  const savedEnv = {};

  beforeEach(() => {
    savedEnv.UTEAMUP_AUTO_BUG_ENABLED = process.env.UTEAMUP_AUTO_BUG_ENABLED;
    savedEnv.UTEAMUP_AUTO_BUG_ALLOW_LOCALHOST = process.env.UTEAMUP_AUTO_BUG_ALLOW_LOCALHOST;
    delete process.env.UTEAMUP_AUTO_BUG_ENABLED;
    delete process.env.UTEAMUP_AUTO_BUG_ALLOW_LOCALHOST;
    nock.cleanAll();
  });

  afterEach(() => {
    if (savedEnv.UTEAMUP_AUTO_BUG_ENABLED === undefined) {
      delete process.env.UTEAMUP_AUTO_BUG_ENABLED;
    } else {
      process.env.UTEAMUP_AUTO_BUG_ENABLED = savedEnv.UTEAMUP_AUTO_BUG_ENABLED;
    }
    if (savedEnv.UTEAMUP_AUTO_BUG_ALLOW_LOCALHOST === undefined) {
      delete process.env.UTEAMUP_AUTO_BUG_ALLOW_LOCALHOST;
    } else {
      process.env.UTEAMUP_AUTO_BUG_ALLOW_LOCALHOST = savedEnv.UTEAMUP_AUTO_BUG_ALLOW_LOCALHOST;
    }
    nock.cleanAll();
  });

  test('mints anon-token and POSTs McpAuto/Mcp payload with CSRF + Idempotency-Key and no Bearer auth', async () => {
    let anonTokenHeaders = null;
    let postHeaders = null;
    let postBody = null;

    const anonScope = nock(SHARED_ORIGIN)
      .get('/api/bugsandfeatures/anon-token')
      .reply(function replyAnon() {
        anonTokenHeaders = this.req.headers;
        return [200, { token: 'signed-anon-token-1', expiresAtUtc: '2099-01-01T00:00:00Z' }];
      });

    const postScope = nock(SHARED_ORIGIN)
      .post('/api/bugsandfeatures', body => {
        postBody = body;
        return true;
      })
      .reply(function replyPost() {
        postHeaders = this.req.headers;
        return [202, ''];
      });

    const reporter = createAutoBugReporter({
      sharedOrigin: SHARED_ORIGIN,
      appVersion: '2.11.5',
      enabled: true
    });

    const sent = await reporter.reportHttpError('POST', '/mcp', 500, 'Internal server failure');

    expect(sent).toBe(true);
    expect(anonScope.isDone()).toBe(true);
    expect(postScope.isDone()).toBe(true);

    // CRITICAL: MCP OAuth Bearer tokens must NEVER be attached to REST bug reports.
    expect(anonTokenHeaders.authorization).toBeUndefined();
    expect(postHeaders.authorization).toBeUndefined();
    expect(postHeaders['x-anon-capture-token']).toBe('signed-anon-token-1');
    expect(postHeaders['x-requested-with']).toBe('XMLHttpRequest');
    expect(postHeaders['idempotency-key']).toMatch(UUID_RE);
    expect(postHeaders['user-agent']).toBe(anonTokenHeaders['user-agent']);

    expect(postBody).toMatchObject({
      type: 'Bug',
      severity: 'High',
      source: 'McpAuto',
      platform: 'Mcp',
      environment: 'Unknown',
      appVersion: '2.11.5',
      exceptionType: 'HTTP500',
      routePath: '/mcp'
    });
    expect(postBody.title).toMatch(/^\[auto\] MCP proxy /);
  });

  test('redacts tokens, secrets, capability URLs, and JWTs from title and description', async () => {
    let capturedBody = null;

    nock(SHARED_ORIGIN)
      .get('/api/bugsandfeatures/anon-token')
      .reply(200, { token: 'anon-redact', expiresAtUtc: '2099-01-01T00:00:00Z' });

    nock(SHARED_ORIGIN)
      .post('/api/bugsandfeatures', body => {
        capturedBody = body;
        return true;
      })
      .reply(202, '');

    const reporter = createAutoBugReporter({
      sharedOrigin: SHARED_ORIGIN,
      appVersion: '2.11.5',
      enabled: true
    });

    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyMSJ9.superSecretJwtSignature999';
    const sent = await reporter.reportError({
      title: `failure with Bearer secret-bearer-123 and api_key=secret-key-456`,
      description: [
        `Authorization: Bearer another-bearer-789`,
        `client_secret=super-client-secret`,
        `GET https://api.uteamup.com/api/mcp/download-links/secret-download-token?sig=secret-sas`,
        `PUT /api/mcp/upload-tickets/secret-upload-ticket`,
        `callback?code=oauth-secret-code&state=oauth-secret-state`,
        `jwt=${jwt}`
      ].join('\n'),
      exceptionType: 'McpParseError',
      routePath: '/mcp?token=query-secret-000'
    });

    expect(sent).toBe(true);
    expect(capturedBody).not.toBeNull();

    const serialized = JSON.stringify(capturedBody);
    for (const secret of [
      'secret-bearer-123',
      'secret-key-456',
      'another-bearer-789',
      'super-client-secret',
      'secret-download-token',
      'secret-sas',
      'secret-upload-ticket',
      'oauth-secret-code',
      'oauth-secret-state',
      'superSecretJwtSignature999',
      'query-secret-000'
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(capturedBody.routePath).toBe('/mcp');
  });

  test('throttles duplicate fingerprints within 60s and allows again after 60s', async () => {
    let currentTime = 1_700_000_000_000;

    nock(SHARED_ORIGIN)
      .get('/api/bugsandfeatures/anon-token')
      .reply(200, { token: 'cached-anon-token', expiresAtUtc: '2099-01-01T00:00:00Z' });

    const postScope = nock(SHARED_ORIGIN)
      .post('/api/bugsandfeatures')
      .times(2)
      .reply(202, '');

    const reporter = createAutoBugReporter({
      sharedOrigin: SHARED_ORIGIN,
      appVersion: '2.11.5',
      enabled: true,
      now: () => currentTime
    });

    const first = await reporter.reportError({
      title: 'empty response 1',
      description: 'first occurrence',
      exceptionType: 'McpEmptyResponse',
      routePath: '/mcp'
    });
    currentTime += 30_000;
    const second = await reporter.reportError({
      title: 'empty response 2',
      description: 'duplicate within 60s',
      exceptionType: 'McpEmptyResponse',
      routePath: '/mcp'
    });
    currentTime += 31_000;
    const third = await reporter.reportError({
      title: 'empty response 3',
      description: 'after 60s window',
      exceptionType: 'McpEmptyResponse',
      routePath: '/mcp'
    });

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(third).toBe(true);
    expect(postScope.isDone()).toBe(true);
  });

  test('refreshes cached anon-token once on 401', async () => {
    const anon1 = nock(SHARED_ORIGIN)
      .get('/api/bugsandfeatures/anon-token')
      .reply(200, { token: 'stale-anon-token', expiresAtUtc: '2099-01-01T00:00:00Z' });

    const post1 = nock(SHARED_ORIGIN)
      .matchHeader('x-anon-capture-token', 'stale-anon-token')
      .post('/api/bugsandfeatures')
      .reply(202, '');

    const post2Rejected = nock(SHARED_ORIGIN)
      .matchHeader('x-anon-capture-token', 'stale-anon-token')
      .post('/api/bugsandfeatures')
      .reply(401, '');

    const anon2 = nock(SHARED_ORIGIN)
      .get('/api/bugsandfeatures/anon-token')
      .reply(200, { token: 'fresh-anon-token', expiresAtUtc: '2099-01-01T00:00:00Z' });

    const post2Retry = nock(SHARED_ORIGIN)
      .matchHeader('x-anon-capture-token', 'fresh-anon-token')
      .post('/api/bugsandfeatures')
      .reply(202, '');

    const reporter = createAutoBugReporter({
      sharedOrigin: SHARED_ORIGIN,
      appVersion: '2.11.5',
      enabled: true
    });

    const first = await reporter.reportHttpError('POST', '/mcp', 500, 'first failure');
    const second = await reporter.reportHttpError('POST', '/mcp', 502, 'second failure');

    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(anon1.isDone()).toBe(true);
    expect(post1.isDone()).toBe(true);
    expect(post2Rejected.isDone()).toBe(true);
    expect(anon2.isDone()).toBe(true);
    expect(post2Retry.isDone()).toBe(true);
  });

  test('skips 4xx, 503, and /api/bugsandfeatures paths', async () => {
    const reporter = createAutoBugReporter({
      sharedOrigin: SHARED_ORIGIN,
      appVersion: '2.11.5',
      enabled: true
    });

    for (const status of [200, 400, 401, 403, 404, 429, 503]) {
      const result = await reporter.reportHttpError('POST', '/mcp', status, 'ignored');
      expect(result).toBe(false);
    }
    const loopResult = await reporter.reportHttpError('POST', '/api/bugsandfeatures', 500, 'loop');
    expect(loopResult).toBe(false);
    expect(nock.pendingMocks()).toEqual([]);
  });

  test('disabled under JEST_WORKER_ID by default, by env flag, and on localhost unless opted in', async () => {
    const defaultInJest = createAutoBugReporter({
      sharedOrigin: SHARED_ORIGIN,
      appVersion: '2.11.5'
    });
    expect(await defaultInJest.reportHttpError('POST', '/mcp', 500, 'ignored in jest')).toBe(false);

    process.env.UTEAMUP_AUTO_BUG_ENABLED = 'false';
    const envDisabled = createAutoBugReporter({
      sharedOrigin: SHARED_ORIGIN,
      appVersion: '2.11.5',
      enabled: true
    });
    expect(await envDisabled.reportHttpError('POST', '/mcp', 500, 'disabled')).toBe(false);
    delete process.env.UTEAMUP_AUTO_BUG_ENABLED;

    const localhostBlocked = createAutoBugReporter({
      sharedOrigin: 'https://localhost:5002',
      appVersion: '2.11.5',
      enabled: true
    });
    expect(await localhostBlocked.reportHttpError('POST', '/mcp', 500, 'localhost blocked')).toBe(false);
  });

  test('never rejects when reporting endpoint fails or errors out', async () => {
    nock(SHARED_ORIGIN)
      .get('/api/bugsandfeatures/anon-token')
      .replyWithError('ECONNREFUSED');

    const reporter = createAutoBugReporter({
      sharedOrigin: SHARED_ORIGIN,
      appVersion: '2.11.5',
      enabled: true
    });

    await expect(reporter.reportHttpError('POST', '/mcp', 504, 'gateway timeout')).resolves.toBe(false);
    await expect(reporter.reportCrash('UncaughtException', new Error('fatal boom'))).resolves.toBe(false);
  });

  test('enforces max 20 reports per hour and sends Critical payload on reportCrash', async () => {
    let currentTime = 1_700_000_000_000;
    let lastCrashBody = null;

    nock(SHARED_ORIGIN)
      .get('/api/bugsandfeatures/anon-token')
      .reply(200, { token: 'hourly-anon-token', expiresAtUtc: '2099-01-01T00:00:00Z' });

    const postScope = nock(SHARED_ORIGIN)
      .post('/api/bugsandfeatures', body => {
        if (body.severity === 'Critical') {
          lastCrashBody = body;
        }
        return true;
      })
      .times(20)
      .reply(202, '');

    const reporter = createAutoBugReporter({
      sharedOrigin: SHARED_ORIGIN,
      appVersion: '2.11.5',
      enabled: true,
      now: () => currentTime
    });

    for (let i = 0; i < 19; i += 1) {
      const ok = await reporter.reportError({
        title: `error ${i}`,
        description: `details ${i}`,
        exceptionType: `Error${i}`,
        routePath: `/mcp/op-${i}`
      });
      expect(ok).toBe(true);
    }

    const crashOk = await reporter.reportCrash('UnhandledRejection', new Error('boom Bearer secret-crash-tok'));
    expect(crashOk).toBe(true);
    expect(lastCrashBody).toMatchObject({
      severity: 'Critical',
      source: 'McpAuto',
      platform: 'Mcp',
      routePath: '/mcp/process'
    });
    expect(JSON.stringify(lastCrashBody)).not.toContain('secret-crash-tok');

    // 21st report within the same hour is capped.
    const capped = await reporter.reportError({
      title: 'over hourly cap',
      description: 'should be skipped',
      exceptionType: 'Error21',
      routePath: '/mcp/op-21'
    });
    expect(capped).toBe(false);
    expect(postScope.isDone()).toBe(true);
  });
});

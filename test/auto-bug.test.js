'use strict';

const nock = require('nock');
const https = require('https');
const { EventEmitter } = require('node:events');
const { spawnSync } = require('child_process');
const { createAutoBugReporter } = require('../lib/auto-bug');

const SHARED_ORIGIN = 'https://api.uteamup.com';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('auto-bug reporter', () => {
  const savedEnv = {};

  beforeAll(() => nock.disableNetConnect());
  afterAll(() => nock.enableNetConnect());

  beforeEach(() => {
    savedEnv.UTEAMUP_AUTO_BUG_ENABLED = process.env.UTEAMUP_AUTO_BUG_ENABLED;
    delete process.env.UTEAMUP_AUTO_BUG_ENABLED;
    nock.cleanAll();
  });

  afterEach(() => {
    if (savedEnv.UTEAMUP_AUTO_BUG_ENABLED === undefined) {
      delete process.env.UTEAMUP_AUTO_BUG_ENABLED;
    } else {
      process.env.UTEAMUP_AUTO_BUG_ENABLED = savedEnv.UTEAMUP_AUTO_BUG_ENABLED;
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

    const sent = await reporter.reportHttpError('POST', '/mcp', 500, 'private-tenant-response');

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
      environment: 'Production',
      appVersion: '2.11.5',
      exceptionType: 'HTTP500',
      routePath: '/mcp'
    });
    expect(postBody.title).toMatch(/^\[auto\] MCP proxy /);
    expect(JSON.stringify(postBody)).not.toContain('private-tenant-response');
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

  test('skips capture under Jest, when disabled, and for non-shared origins', async () => {
    const other = 'https://dedicated.example.invalid';
    const probes = [SHARED_ORIGIN, other].map(origin =>
      nock(origin).get('/api/bugsandfeatures/anon-token').reply(200, { token: 'unused' }));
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

    const dedicated = createAutoBugReporter({
      sharedOrigin: other,
      appVersion: '2.11.5',
      enabled: true
    });
    expect(await dedicated.reportHttpError('POST', '/mcp', 500)).toBe(false);
    for (const probe of probes) expect(probe.isDone()).toBe(false);
  });

  test('handles repeated transport errors without retaining listeners on a reused socket', async () => {
    const socket = new EventEmitter();
    const request = jest.spyOn(https, 'request');
    const reporter = createAutoBugReporter({ enabled: true });
    try {
      for (const status of [500, 502]) {
        const req = new EventEmitter();
        const res = new EventEmitter();
        req.end = jest.fn();
        request.mockReturnValueOnce(req);
        const result = reporter.reportHttpError('POST', '/mcp', status);
        expect(req.end).toHaveBeenCalledTimes(1);
        req.emit('socket', socket);
        const onResponse = request.mock.calls.at(-1)[2];
        onResponse(res);

        for (const stream of [socket, req, res]) {
          stream.emit('error', new Error('connection reset'));
          stream.emit('error', new Error('late error'));
        }
        await expect(result).resolves.toBe(false);
        req.emit('close');
        expect(socket.listenerCount('error')).toBe(0);
      }
    } finally {
      request.mockRestore();
    }
  });

  test('HTTP and crash reports resolve false when the token connection is refused', async () => {
    // Nock's replyWithError can emit a late error on its mock socket during teardown.
    const refused = [];
    const request = jest.spyOn(https, 'request').mockImplementation((url, options) => {
      const req = new EventEmitter();
      req.end = () => process.nextTick(() => {
        refused.push([options.method, url.href]);
        req.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
        req.emit('close');
      });
      return req;
    });

    try {
      const reporter = createAutoBugReporter({ enabled: true });
      const tokenRequest = ['GET', SHARED_ORIGIN + '/api/bugsandfeatures/anon-token'];
      await expect(reporter.reportHttpError('POST', '/mcp', 504)).resolves.toBe(false);
      expect(refused).toEqual([tokenRequest]);
      await expect(reporter.reportCrash('UncaughtException', new Error('fatal boom'))).resolves.toBe(false);
      expect(refused).toEqual([tokenRequest, tokenRequest]);
    } finally {
      request.mockRestore();
    }
  });

  test.each(['uncaughtException', 'unhandledRejection'])('%s exits with status 1 without leaking the error', event => {
    const result = spawnSync(process.execPath, ['-e', `
      require('nock').disableNetConnect();
      require('./index.js');
      process.emit('${event}', new Error('private-tenant-marker'));
    `], {
      cwd: require('path').resolve(__dirname, '..'),
      env: {
        ...process.env,
        UTEAMUP_API_BASE_URL: SHARED_ORIGIN,
        UTEAMUP_API_KEY: 'a'.repeat(32),
        UTEAMUP_SECRET: 'b'.repeat(64),
        UTEAMUP_AUTO_BUG_ENABLED: 'false',
        UTEAMUP_LOG_FORMAT: 'json'
      },
      encoding: 'utf8',
      timeout: 5000
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Fatal MCP proxy error');
    expect(result.stderr).not.toContain('private-tenant-marker');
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

    const crash = new TypeError('private-tenant-marker Bearer secret-crash-tok');
    crash.stack = 'at /Users/private-user/file.js:12:5';
    const crashOk = await reporter.reportCrash('UnhandledRejection', crash);
    expect(crashOk).toBe(true);
    expect(lastCrashBody).toMatchObject({
      severity: 'Critical',
      exceptionType: 'TypeError',
      source: 'McpAuto',
      platform: 'Mcp',
      routePath: '/mcp/process'
    });
    expect(JSON.stringify(lastCrashBody)).not.toContain('secret-crash-tok');
    expect(JSON.stringify(lastCrashBody)).not.toContain('private-tenant-marker');
    expect(JSON.stringify(lastCrashBody)).not.toContain('private-user');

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

'use strict';

const {
  DIRECTORY_TOOL_NAME,
  buildDirectoryRequest,
  parseDirectoryEntry,
  resolveDedicatedRoute,
  DedicatedRoutingCache
} = require('../lib/dedicated-routing');
const { ProxyTransportError } = require('../lib/transport-security');

const BOOTSTRAP = 'https://api.uteamup.com';
const TENANT_GUID = '9b9f653b-3529-4b64-9d3d-6ea4960edf2d';
const DEDICATED = 'https://vesturberg.api.uteamup.com';

function directoryResponse(entry) {
  return {
    jsonrpc: '2.0',
    id: 'directory',
    result: { content: [{ type: 'text', text: JSON.stringify(entry) }] }
  };
}

describe('buildDirectoryRequest', () => {
  test('calls the credential-scoped api-directory tool with no arguments', () => {
    const request = buildDirectoryRequest('req-1');
    expect(request).toEqual({
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: DIRECTORY_TOOL_NAME, arguments: {} },
      id: 'req-1'
    });
    expect(DIRECTORY_TOOL_NAME).toBe('uteamup_tenant_api_directory_get');
  });
});

describe('parseDirectoryEntry', () => {
  test('reads the camelCase routing entry from the first text content block', () => {
    const entry = { tenantGuid: TENANT_GUID, isDedicatedApiEnabled: true, dedicatedApiUrl: DEDICATED };
    expect(parseDirectoryEntry(directoryResponse(entry))).toEqual(entry);
  });

  test('accepts an entry whose null fields were omitted by the MCP serializer', () => {
    const entry = { tenantGuid: TENANT_GUID, isDedicatedApiEnabled: false };
    expect(parseDirectoryEntry(directoryResponse(entry))).toEqual(entry);
  });

  test('rejects a JSON-RPC error with a bounded message', () => {
    const response = { jsonrpc: '2.0', id: 'directory', error: { code: -32603, message: 'x'.repeat(500) } };
    expect(() => parseDirectoryEntry(response)).toThrow(ProxyTransportError);
    try {
      parseDirectoryEntry(response);
    } catch (err) {
      expect(err.message.length).toBeLessThan(300);
    }
  });

  test('rejects an isError tool result', () => {
    const response = { jsonrpc: '2.0', id: 'directory', result: { isError: true, content: [] } };
    expect(() => parseDirectoryEntry(response)).toThrow('Tenant directory lookup failed');
  });

  test('rejects a missing or non-text content block', () => {
    expect(() => parseDirectoryEntry({ result: {} })).toThrow(ProxyTransportError);
    expect(() => parseDirectoryEntry({ result: { content: [{ type: 'image', data: 'x' }] } }))
      .toThrow('no readable result');
  });

  test('rejects invalid JSON', () => {
    const response = { result: { content: [{ type: 'text', text: '{not json' }] } };
    expect(() => parseDirectoryEntry(response)).toThrow('invalid JSON');
  });

  test('rejects a null, array or scalar routing entry', () => {
    expect(() => parseDirectoryEntry(directoryResponse(null))).toThrow('invalid routing entry');
    expect(() => parseDirectoryEntry(directoryResponse([{ tenantGuid: TENANT_GUID }]))).toThrow('invalid routing entry');
    expect(() => parseDirectoryEntry(directoryResponse('tenant'))).toThrow('invalid routing entry');
  });
});

describe('resolveDedicatedRoute', () => {
  test('stays on the shared API when dedicated is disabled (false with null URL)', () => {
    const entry = { tenantGuid: TENANT_GUID, isDedicatedApiEnabled: false, dedicatedApiUrl: null };
    expect(resolveDedicatedRoute(entry, BOOTSTRAP)).toEqual({
      mode: 'shared', tenantGuid: TENANT_GUID, origin: BOOTSTRAP
    });
  });

  test('stays on the shared API when the dedicated fields are absent (null omitted)', () => {
    expect(resolveDedicatedRoute({ tenantGuid: TENANT_GUID }, BOOTSTRAP).mode).toBe('shared');
  });

  test('stays on the shared API for an unusable entry', () => {
    expect(resolveDedicatedRoute(null, BOOTSTRAP)).toEqual({
      mode: 'shared', tenantGuid: null, origin: BOOTSTRAP
    });
    expect(resolveDedicatedRoute([], BOOTSTRAP).mode).toBe('shared');
  });

  test('routes to the dedicated origin when enabled with a valid HTTPS URL', () => {
    const entry = { tenantGuid: TENANT_GUID, isDedicatedApiEnabled: true, dedicatedApiUrl: DEDICATED };
    expect(resolveDedicatedRoute(entry, BOOTSTRAP)).toEqual({
      mode: 'dedicated', tenantGuid: TENANT_GUID, origin: DEDICATED
    });
  });

  test('normalizes a trailing slash so the API path is appended exactly once', () => {
    const entry = { tenantGuid: TENANT_GUID, isDedicatedApiEnabled: true, dedicatedApiUrl: `${DEDICATED}/` };
    const route = resolveDedicatedRoute(entry, BOOTSTRAP);
    expect(route.mode).toBe('dedicated');
    expect(route.origin).toBe(DEDICATED);
    expect(new URL('/mcp', route.origin).href).toBe(`${DEDICATED}/mcp`);
  });

  test('is reusable for any dedicated tenant, not a hardcoded override', () => {
    const other = 'https://another-tenant.api.uteamup.com';
    const entry = { tenantGuid: '33333333-3333-4333-8333-333333333333', isDedicatedApiEnabled: true, dedicatedApiUrl: other };
    expect(resolveDedicatedRoute(entry, BOOTSTRAP)).toEqual({
      mode: 'dedicated', tenantGuid: '33333333-3333-4333-8333-333333333333', origin: other
    });
  });

  test.each([
    ['missing URL', undefined],
    ['null URL', null],
    ['non-string URL', 42],
    ['plain HTTP', 'http://vesturberg.api.uteamup.com'],
    ['embedded credentials', 'https://user:pass@vesturberg.api.uteamup.com'],
    ['query string', 'https://vesturberg.api.uteamup.com?x=1'],
    ['fragment', 'https://vesturberg.api.uteamup.com#frag'],
    ['path', 'https://vesturberg.api.uteamup.com/base'],
    ['garbage', 'not a url']
  ])('holds fail-closed when enabled with a malformed URL (%s)', (_label, url) => {
    const entry = { tenantGuid: TENANT_GUID, isDedicatedApiEnabled: true, dedicatedApiUrl: url };
    const route = resolveDedicatedRoute(entry, BOOTSTRAP);
    expect(route.mode).toBe('blocked');
    expect(route.tenantGuid).toBe(TENANT_GUID);
  });

  test('treats a dedicated URL equal to the bootstrap origin as shared', () => {
    const entry = { tenantGuid: TENANT_GUID, isDedicatedApiEnabled: true, dedicatedApiUrl: BOOTSTRAP };
    expect(resolveDedicatedRoute(entry, BOOTSTRAP).mode).toBe('shared');
  });
});

describe('DedicatedRoutingCache', () => {
  test('returns the cached route only while fresh', () => {
    let current = 1000;
    const cache = new DedicatedRoutingCache({ ttlMs: 100, now: () => current });
    expect(cache.getFreshRoute()).toBeNull();

    const route = { mode: 'dedicated', tenantGuid: TENANT_GUID, origin: DEDICATED };
    cache.setRoute(route);
    current = 1050;
    expect(cache.getFreshRoute()).toBe(route);

    current = 1100;
    expect(cache.getFreshRoute()).toBeNull();
  });

  test('setRoute returns the previous route so identity changes are detectable', () => {
    const cache = new DedicatedRoutingCache();
    const first = { mode: 'dedicated', tenantGuid: TENANT_GUID, origin: DEDICATED };
    const second = { mode: 'shared', tenantGuid: TENANT_GUID, origin: BOOTSTRAP };
    expect(cache.setRoute(first)).toBeNull();
    expect(cache.setRoute(second)).toBe(first);
  });

  test('invalidate drops the decision so the next request must refresh', () => {
    const cache = new DedicatedRoutingCache();
    const route = { mode: 'dedicated', tenantGuid: TENANT_GUID, origin: DEDICATED };
    cache.setRoute(route);
    expect(cache.invalidate()).toBe(route);
    expect(cache.getFreshRoute()).toBeNull();
  });
});

'use strict';

/**
 * Dedicated-tenant API routing for the stdio proxy (UTE-2843 / UTE-2964).
 *
 * The configured shared API stays the bootstrap and directory authority. After
 * OAuth, the proxy reads the credential's own tenant routing entry through the
 * backend tool `uteamup_tenant_api_directory_get` (UTE-2973 contract, available
 * on both `/mcp` and `/mcp/read-only` for user and API-key credentials) and
 * routes data traffic to the tenant's dedicated origin while the authoritative
 * directory declares it enabled. A dedicated failure re-checks the directory;
 * data is never silently sent to the shared origin while dedicated is still
 * declared enabled, and an enabled tenant without a valid HTTPS URL is held
 * fail-closed.
 *
 * Routing is generic: any tenant with `isDedicatedApiEnabled` and a validated
 * `dedicatedApiUrl` is routed, with no per-tenant override.
 */

const { ProxyTransportError, normalizeBackendBaseUrl } = require('./transport-security');

const DIRECTORY_TOOL_NAME = 'uteamup_tenant_api_directory_get';
const DIRECTORY_CACHE_TTL_MS = 60000;
const MAX_DIRECTORY_ERROR_LENGTH = 200;

/**
 * Builds the internal directory read. It always goes to the shared bootstrap
 * origin, never to a dedicated origin, so the shared API remains the authority.
 * @param {string|number} id JSON-RPC id for the internal call
 * @returns {object} JSON-RPC 2.0 tools/call request
 */
function buildDirectoryRequest(id) {
  return {
    jsonrpc: '2.0',
    method: 'tools/call',
    params: { name: DIRECTORY_TOOL_NAME, arguments: {} },
    id
  };
}

/**
 * Extracts the credential's tenant routing entry from a directory tools/call
 * response. The backend serializes MCP results as camelCase JSON in the first
 * text content block and omits null fields, so an absent `dedicatedApiUrl`
 * means null (not wired). The entry is exactly
 * `{tenantGuid, isDedicatedApiEnabled, dedicatedApiUrl}` for the persisted
 * credential binding; no tenant argument or hint is sent or accepted.
 * @param {object} response JSON-RPC 2.0 response
 * @returns {object} the credential's tenant routing entry
 * @throws {ProxyTransportError} when the directory answer is unusable
 */
function parseDirectoryEntry(response) {
  if (response?.error) {
    const message = typeof response.error.message === 'string'
      ? response.error.message.slice(0, MAX_DIRECTORY_ERROR_LENGTH)
      : 'unknown error';
    throw new ProxyTransportError(`Tenant directory lookup failed: ${message}`);
  }

  const result = response?.result;
  if (!result || result.isError === true) {
    throw new ProxyTransportError('Tenant directory lookup failed');
  }

  const text = Array.isArray(result.content)
    ? result.content.find(block => block?.type === 'text')?.text
    : undefined;
  if (typeof text !== 'string') {
    throw new ProxyTransportError('Tenant directory lookup returned no readable result');
  }

  let entry;
  try {
    entry = JSON.parse(text);
  } catch {
    throw new ProxyTransportError('Tenant directory lookup returned invalid JSON');
  }

  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new ProxyTransportError('Tenant directory lookup returned an invalid routing entry');
  }

  return entry;
}

/**
 * Resolves the data origin from the credential's own tenant routing entry.
 *
 * `isDedicatedApiEnabled` false or absent (null omitted) means the shared
 * origin. An enabled tenant whose URL is missing or not a bare HTTPS origin is
 * blocked fail-closed: the proxy must not send its data to the shared origin
 * instead.
 *
 * @param {object} entry routing entry from the authoritative directory
 * @param {string} bootstrapOrigin normalized shared API origin
 * @returns {{mode: 'shared'|'dedicated'|'blocked', tenantGuid: string|null, origin: string}}
 */
function resolveDedicatedRoute(entry, bootstrapOrigin) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    return { mode: 'shared', tenantGuid: null, origin: bootstrapOrigin };
  }

  const tenantGuid = typeof entry.tenantGuid === 'string' ? entry.tenantGuid : null;

  if (entry.isDedicatedApiEnabled !== true) {
    return { mode: 'shared', tenantGuid, origin: bootstrapOrigin };
  }

  let origin = null;
  if (typeof entry.dedicatedApiUrl === 'string') {
    try {
      origin = normalizeBackendBaseUrl(entry.dedicatedApiUrl);
    } catch {
      origin = null;
    }
  }

  if (!origin) {
    return { mode: 'blocked', tenantGuid, origin: bootstrapOrigin };
  }

  if (origin === bootstrapOrigin) {
    return { mode: 'shared', tenantGuid, origin: bootstrapOrigin };
  }

  return { mode: 'dedicated', tenantGuid, origin };
}

/**
 * Short-lived cache of the authoritative routing decision. A stale entry never
 * routes: once the TTL passes, the next request must refresh the directory
 * before any data call, so a disabled or moved dedicated endpoint is noticed
 * even while it keeps answering.
 */
class DedicatedRoutingCache {
  constructor({ ttlMs = DIRECTORY_CACHE_TTL_MS, now = Date.now } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.route = null;
    this.fetchedAt = 0;
  }

  /** @returns {object|null} the cached route only while it is fresh */
  getFreshRoute() {
    if (this.route && this.now() - this.fetchedAt < this.ttlMs) {
      return this.route;
    }
    return null;
  }

  /**
   * Stores a fresh authoritative decision.
   * @param {object} route
   * @returns {object|null} the previous route, so callers can detect identity changes
   */
  setRoute(route) {
    const previous = this.route;
    this.route = route;
    this.fetchedAt = this.now();
    return previous;
  }

  /**
   * Drops the cached decision (credential rejection / logout analog).
   * @returns {object|null} the previous route
   */
  invalidate() {
    const previous = this.route;
    this.route = null;
    this.fetchedAt = 0;
    return previous;
  }
}

module.exports = {
  DIRECTORY_TOOL_NAME,
  DIRECTORY_CACHE_TTL_MS,
  buildDirectoryRequest,
  parseDirectoryEntry,
  resolveDedicatedRoute,
  DedicatedRoutingCache
};

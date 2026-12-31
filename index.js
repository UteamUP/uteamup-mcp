#!/usr/bin/env node

/**
 * UteamUP MCP Proxy - Production-ready OAuth handler with enhanced debugging
 *
 * Features:
 * - OAuth 2.0 Authorization Code + PKCE authentication
 * - Structured logging with Pino (JSON/text formats)
 * - Configuration validation with Zod
 * - Performance monitoring and metrics
 * - Retry logic with exponential backoff
 * - Request/response tracing with sensitive data redaction
 * - CLI utilities (--help, --version, --validate-config, --test-auth)
 */

const https = require('https');
const crypto = require('crypto');
const { loadConfig, printConfigSummary } = require('./lib/config');
const { createAutoBugReporter } = require('./lib/auto-bug');
const { trace, debug, info, error } = require('./lib/logger');
const { startTimer, recordOAuthAttempt, recordRequest, recordCacheHit, recordCacheMiss, printMetrics } = require('./lib/metrics');
const { retryWithBackoff } = require('./lib/retry');
const { buildMcpForwardHeaders } = require('./lib/mcp-http-headers');
const { parseSseMessages, selectResponse, looksLikeSse } = require('./lib/sse');
const {
  buildDirectoryRequest,
  parseDirectoryEntry,
  resolveDedicatedRoute,
  DedicatedRoutingCache
} = require('./lib/dedicated-routing');
const {
  BoundedLineBuffer,
  ProxyTransportError,
  attachRequestDeadline,
  attachRequestTimeout,
  collectResponseBody,
  getMcpRetryLimit,
  parseOAuthTokenResponse,
  toPublicErrorMessage
} = require('./lib/transport-security');

const { version: VERSION } = require('./package.json');

// CLI argument handling
const args = process.argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
  console.log(`
UteamUP MCP Proxy v${VERSION}
OAuth 2.0 + PKCE proxy for Model Context Protocol integration

USAGE:
  npx @uteamup/mcp-server [OPTIONS]

OPTIONS:
  --help, -h              Show this help message
  --version, -v           Print version and exit
  --validate-config       Validate configuration and exit
  --test-auth             Test OAuth authentication and exit

ENVIRONMENT VARIABLES:
  Required:
    UTEAMUP_API_KEY          Your MCP-enabled API key (32 characters)
    UTEAMUP_SECRET           Your API key secret (64+ characters)

  Optional:
    UTEAMUP_API_BASE_URL     API endpoint (default: https://api.uteamup.com)
    UTEAMUP_MCP_PATH         /mcp or /mcp/read-only (default: /mcp)
    UTEAMUP_LOG_LEVEL        Log level: TRACE, DEBUG, INFO, WARN, ERROR (default: INFO)
    UTEAMUP_LOG_FORMAT       Log format: text, json (default: text)
    UTEAMUP_DEBUG            Enable debug mode (1 or true) - legacy, use LOG_LEVEL instead
    UTEAMUP_REQUEST_TIMEOUT  Request timeout in ms (default: 30000)
    UTEAMUP_MAX_RETRIES      Max retry attempts (default: 3)
    UTEAMUP_MAX_REQUEST_BYTES   Max JSON-RPC request bytes (default: 52428800, max: 104857600)
    UTEAMUP_MAX_RESPONSE_BYTES  Max backend response bytes (default: 10485760)
    UTEAMUP_TOKEN_CACHE_DIR  Persistent token cache directory (optional)
    UTEAMUP_TOKEN_REFRESH_MARGIN  Token refresh margin in seconds (default: 300)

EXAMPLES:
  # Basic usage
  export UTEAMUP_API_KEY="your-api-key"
  export UTEAMUP_SECRET="your-secret"
  npx @uteamup/mcp-server

  # With debug logging
  export UTEAMUP_LOG_LEVEL="DEBUG"
  npx @uteamup/mcp-server

  # Validate configuration
  npx @uteamup/mcp-server --validate-config

  # Test authentication
  npx @uteamup/mcp-server --test-auth

DOCUMENTATION:
  https://github.com/uteamup/mcp-server
`);
  process.exit(0);
}

if (args.includes('--version') || args.includes('-v')) {
  console.log(`v${VERSION}`);
  process.exit(0);
}

// Load and validate configuration
let config;
try {
  config = loadConfig();
} catch (err) {
  console.error('Configuration Error:');
  console.error(err.message);
  process.exit(1);
}

// Handle --validate-config
if (args.includes('--validate-config')) {
  console.error('✅ Configuration is valid!');
  printConfigSummary(config);
  process.exit(0);
}

const autoBugReporter = createAutoBugReporter({
  sharedOrigin: config.baseUrl,
  appVersion: VERSION,
  logger: { debug }
});

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'EPIPE',
  'ECONNABORTED',
  'ERR_SOCKET_CLOSED',
  'UND_ERR_CONNECT_TIMEOUT'
]);

function isUnexpectedDirectoryError(err) {
  if (!err) return false;
  const status = err.statusCode;
  if ((status >= 400 && status < 500) || [500, 502, 503, 504].includes(status)) {
    return false;
  }
  if (typeof err.code === 'string' && NETWORK_ERROR_CODES.has(err.code)) {
    return false;
  }
  const msg = typeof err.message === 'string' ? err.message.toLowerCase() : '';
  if (msg.startsWith('oauth authorization') || msg.includes('timed out') || msg.includes('did not answer within') || msg.includes('was interrupted')) {
    return false;
  }
  return true;
}

// Token cache is per origin: an RFC 8707 token is bound to the exact resource it
// was issued for, so a shared-issued token is never replayed on a dedicated
// origin and vice versa. Entries for origins no longer in use are pruned so a
// tenant or account change cannot leave stale cross-tenant credentials behind.
const tokenCache = new Map();
const routingCache = new DedicatedRoutingCache();
let pendingDirectoryRefresh = null;
let requestIdCounter = 0;
const OAUTH_REDIRECT_URI = 'http://localhost:3000/callback';
const STDIN_CLOSE_GRACE_MS = 2000;
const MAX_FORWARDED_ERROR_LENGTH = 500;
const DEFAULT_MAX_IN_FLIGHT_REQUESTS = 16;
const MAX_IN_FLIGHT_REQUESTS_CAP = 128;

/**
 * Parses an optional positive concurrency limit for stdio backpressure.
 * @param {string|undefined} rawValue
 * @returns {number}
 */
function resolveMaxInFlightRequests(rawValue) {
  if (rawValue === undefined || rawValue === '') {
    return DEFAULT_MAX_IN_FLIGHT_REQUESTS;
  }
  const trimmed = String(rawValue).trim();
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || String(parsed) !== trimmed) {
    return DEFAULT_MAX_IN_FLIGHT_REQUESTS;
  }
  return Math.min(parsed, MAX_IN_FLIGHT_REQUESTS_CAP);
}

const MAX_IN_FLIGHT_REQUESTS = resolveMaxInFlightRequests(process.env.UTEAMUP_MAX_IN_FLIGHT_REQUESTS);

/**
 * Generates a unique request ID
 * @returns {string} Unique request ID
 */
function generateRequestId() {
  return `req_${Date.now()}_${++requestIdCounter}`;
}

/**
 * Creates a client-safe HTTP error while preserving status for retry policy.
 * @param {string} message
 * @param {number|undefined} statusCode
 * @returns {ProxyTransportError}
 */
function createHttpError(message, statusCode) {
  const transportError = new ProxyTransportError(message);
  if (Number.isInteger(statusCode)) {
    transportError.statusCode = statusCode;
  }
  return transportError;
}

// Authorization can fail before the proxy has sent any directory request.
// Only expose fixed diagnostics and the HTTP status, never the body or Location.
class OAuthAuthorizationError extends ProxyTransportError {
  constructor(message, statusCode) {
    super(`OAuth authorization ${message} (HTTP ${statusCode})`);
    this.name = 'OAuthAuthorizationError';
    this.statusCode = statusCode;
  }
}

/**
 * Generates a PKCE (Proof Key for Code Exchange) code verifier and challenge pair.
 * @returns {{verifier: string, challenge: string}} PKCE pair with S256 challenge
 */
function generatePKCE() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  debug('Generated PKCE pair', {
    verifierLength: verifier.length,
    challengeLength: challenge.length
  });
  return { verifier, challenge };
}

/**
 * Gets the token cache entry for one origin, creating it on first use.
 * @param {string} origin normalized HTTPS origin
 * @returns {{accessToken: string|null, tokenExpiry: number|null, pendingTokenRequest: Promise|null}}
 */
function getTokenEntry(origin) {
  let entry = tokenCache.get(origin);
  if (!entry) {
    entry = { accessToken: null, tokenExpiry: null, pendingTokenRequest: null };
    tokenCache.set(origin, entry);
  }
  return entry;
}

/**
 * Gets an OAuth access token for one origin, using the cached token if still valid.
 * Implements full OAuth 2.0 Authorization Code + PKCE flow with retry logic.
 * The token is requested with that origin's MCP resource (RFC 8707), so it is
 * accepted only by the server it was issued for.
 * @param {string} [origin] normalized HTTPS origin; defaults to the shared bootstrap API
 * @returns {Promise<string>} JWT access token valid for the backend-reported lifetime
 * @throws {Error} If authentication fails or credentials are invalid
 */
async function getAccessToken(origin = config.baseUrl) {
  const entry = getTokenEntry(origin);
  // Return cached token if still valid (with refresh margin)
  const refreshMargin = config.tokenRefreshMargin * 1000; // Convert to ms
  if (entry.accessToken && entry.tokenExpiry && Date.now() < entry.tokenExpiry - refreshMargin) {
    recordCacheHit();
    trace('Using cached access token', {
      origin,
      expiresAt: new Date(entry.tokenExpiry).toISOString(),
      remainingMs: entry.tokenExpiry - Date.now()
    });
    return entry.accessToken;
  }

  // Requests run concurrently, so share one OAuth flow instead of starting one per request.
  if (!entry.pendingTokenRequest) {
    entry.pendingTokenRequest = requestNewAccessToken(origin, entry).finally(() => {
      entry.pendingTokenRequest = null;
    });
  }
  return entry.pendingTokenRequest;
}

/**
 * Drops the cached token after the backend rejected it, unless a newer token
 * has already replaced it.
 * @param {string} origin normalized HTTPS origin the token belongs to
 * @param {string} rejectedToken
 */
function clearAccessToken(origin, rejectedToken) {
  const entry = tokenCache.get(origin);
  if (entry && entry.accessToken === rejectedToken) {
    entry.accessToken = null;
    entry.tokenExpiry = null;
  }
}

/**
 * Forgets every cached token and the routing decision after the credentials
 * themselves were rejected (logout / account-switch analog): the next request
 * must bootstrap again from the authoritative directory before using any origin.
 */
function resetCredentialState() {
  tokenCache.clear();
  routingCache.invalidate();
}

/**
 * Drops token entries for origins that are no longer the bootstrap origin or
 * the current dedicated origin, so a tenant or URL change cannot leave stale
 * cross-tenant credentials cached.
 * @param {{mode: string, origin: string}} route
 */
function pruneTokenCache(route) {
  const keep = new Set([config.baseUrl]);
  if (route.mode === 'dedicated') {
    keep.add(route.origin);
  }
  for (const origin of tokenCache.keys()) {
    if (!keep.has(origin)) {
      tokenCache.delete(origin);
    }
  }
}

async function requestNewAccessToken(origin, entry) {
  recordCacheMiss();
  info('Getting new access token', { origin });

  const stopTimer = startTimer('oauth_flow');

  try {
    const { verifier, challenge } = generatePKCE();

    // Step 1: Get authorization code with retry
    const authCode = await retryWithBackoff(
      async () => {
        return new Promise((resolve, reject) => {
          const scope = config.mcpPath === '/mcp/read-only' ? 'mcp:read' : 'mcp:full';
          const authParams = new URLSearchParams({
            response_type: 'code',
            client_id: config.apiKey,
            redirect_uri: OAUTH_REDIRECT_URI,
            code_challenge: challenge,
            code_challenge_method: 'S256',
            scope
          });

          trace('Requesting authorization code', { scope });

          const authorizeUrl = new URL('/oauth/authorize', origin);
          authorizeUrl.search = authParams.toString();
          const authRequest = https.get(authorizeUrl, {
            // UTEAMUP-SEC-2026-05-02-008: TLS verification is on by default;
            // UTEAMUP_INSECURE_TLS=1 opts in for self-signed dev certs on the
            // configured loopback bootstrap backend only, never a dedicated origin.
            rejectUnauthorized: !(config.insecureTLS && origin === config.baseUrl),
            timeout: config.requestTimeout
          }, (res) => {
            const { statusCode, headers: { location } } = res;
            res.resume();
            debug('Authorization response received', {
              statusCode,
              hasLocation: Boolean(location)
            });

            // Preserve 429/5xx for retryWithBackoff. An error response is never
            // a grant, even if it also carries a callback-shaped Location.
            if (![301, 302, 303, 307, 308].includes(statusCode)) {
              const reason = [400, 401, 403].includes(statusCode)
                ? 'was rejected. Check that the API key is active and has MCP access'
                : 'failed to return a redirect';
              reject(new OAuthAuthorizationError(reason, statusCode));
              return;
            }
            if (!location?.trim()) {
              reject(new OAuthAuthorizationError('redirect omitted Location', statusCode));
              return;
            }

            let redirectUrl;
            try {
              redirectUrl = new URL(location);
            } catch {
              reject(new OAuthAuthorizationError('returned an invalid redirect', statusCode));
              return;
            }

            const expectedRedirect = new URL(OAUTH_REDIRECT_URI);
            if (
              redirectUrl.origin !== expectedRedirect.origin ||
              redirectUrl.pathname !== expectedRedirect.pathname ||
              redirectUrl.username || redirectUrl.password || redirectUrl.hash
            ) {
              reject(new OAuthAuthorizationError('returned an unexpected redirect', statusCode));
              return;
            }

            // Check for OAuth error in redirect
            if (redirectUrl.searchParams.has('error')) {
              reject(new OAuthAuthorizationError('was denied', statusCode));
              return;
            }

            const codes = redirectUrl.searchParams.getAll('code');
            if (codes.length === 1 && codes[0].trim()) {
              debug('Authorization code received');
              resolve(codes[0]);
            } else {
              reject(new OAuthAuthorizationError('redirect must contain one non-empty code', statusCode));
            }
          });
          authRequest.once('error', reject);
          attachRequestDeadline(authRequest, 'OAuth authorization request', config.requestTimeout, reject);
          attachRequestTimeout(authRequest, 'OAuth authorization request');
        });
      },
      {
        maxRetries: config.maxRetries,
        operationName: 'OAuth authorization'
      }
    );

    info('Authorization code received');

    // Step 2: Exchange for access token with retry. Naming the MCP endpoint as the resource
    // (RFC 8707) gets a token the backend accepts only there, never on its REST API.
    const tokenData = new URLSearchParams({
      grant_type: 'authorization_code',
      code: authCode,
      redirect_uri: OAUTH_REDIRECT_URI,
      client_id: config.apiKey,
      client_secret: config.secret,
      code_verifier: verifier,
      resource: new URL(config.mcpPath, origin).href
    }).toString();

    const tokenResponse = await retryWithBackoff(
      async () => {
        return new Promise((resolve, reject) => {
          trace('Exchanging authorization code for access token');

          const req = https.request(new URL('/oauth/token', origin), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'Content-Length': Buffer.byteLength(tokenData)
            },
            // UTEAMUP-SEC-2026-05-02-008: see authorize handler above.
            rejectUnauthorized: !(config.insecureTLS && origin === config.baseUrl),
            timeout: config.requestTimeout
          }, async (res) => {
            try {
              const data = await collectResponseBody(res, config.maxResponseBytes, 'OAuth token response');
              debug('Token exchange response received', {
                statusCode: res.statusCode,
                dataLength: Buffer.byteLength(data)
              });

              // Check for error status codes
              if (res.statusCode === 401) {
                reject(createHttpError('Authentication failed: verify the configured API credentials', res.statusCode));
                return;
              }
              if (res.statusCode === 403) {
                reject(createHttpError('MCP access denied for the configured API credentials', res.statusCode));
                return;
              }
              if (res.statusCode !== 200) {
                reject(createHttpError(`Token exchange failed (HTTP ${res.statusCode})`, res.statusCode));
                return;
              }

              const parsedToken = parseOAuthTokenResponse(data);
              debug('Access token received successfully');
              resolve(parsedToken);
            } catch (responseError) {
              reject(responseError);
            }
          });

          req.once('error', reject);
          attachRequestDeadline(req, 'OAuth token request', config.requestTimeout, reject);
          attachRequestTimeout(req, 'OAuth token request');
          req.write(tokenData);
          req.end();
        });
      },
      {
        maxRetries: config.maxRetries,
        operationName: 'Token exchange'
      }
    );

    // A directory refresh may have discarded this origin while OAuth was in flight.
    if (tokenCache.get(origin) !== entry) {
      throw createHttpError('Tenant context changed during authentication.', 403);
    }
    entry.accessToken = tokenResponse.accessToken;
    entry.tokenExpiry = Date.now() + (tokenResponse.expiresInSeconds * 1000);

    const duration = stopTimer();
    recordOAuthAttempt(true, duration);

    info('Access token obtained successfully', {
      origin,
      expiresAt: new Date(entry.tokenExpiry).toISOString(),
      durationMs: duration
    });

    return entry.accessToken;
  } catch (err) {
    const duration = stopTimer();
    recordOAuthAttempt(false, duration);
    error('OAuth flow failed', {
      errorType: err?.name,
      errorCode: err?.code,
      statusCode: err?.statusCode
    });
    throw err;
  }
}

/**
 * Returns the JSON-RPC response carried by an SSE body, or null when it carries none.
 * @param {string} sseData - Raw SSE response string
 * @param {string|number|null} [requestId] - id of the request being answered
 */
function parseSSE(sseData, requestId) {
  return selectResponse(parseSseMessages(sseData), requestId).response;
}

/**
 * Builds the error for a failed backend HTTP response. Keeps the backend's own
 * JSON-RPC error or ProblemDetails message so the client sees why the call failed.
 * @param {number} statusCode
 * @param {string} responseData
 * @returns {ProxyTransportError} error with statusCode, plus jsonRpcError when the backend sent one
 */
function createBackendHttpError(statusCode, responseData) {
  let body = parseSSE(responseData);
  if (!body) {
    try {
      body = JSON.parse(responseData);
    } catch {
      body = null;
    }
  }

  const rpcError = body?.error;
  if (rpcError && Number.isInteger(rpcError.code) && typeof rpcError.message === 'string') {
    const transportError = createHttpError(rpcError.message, statusCode);
    transportError.jsonRpcError = rpcError;
    return transportError;
  }

  // A REST-style challenge is a human decision, not a rejected bearer token.
  // Expose only the machine code and a bounded purpose, never a grant or headers.
  if (statusCode === 401 && body?.code === 'STEP_UP_REQUIRED') {
    const message = 'Verify your existing credential in UteamUP before continuing.';
    const data = { code: body.code };
    if (typeof body.purpose === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(body.purpose)) {
      data.purpose = body.purpose;
    }
    const transportError = createHttpError(message, statusCode);
    transportError.jsonRpcError = { code: -32000, message, data };
    return transportError;
  }

  const detail = [body?.detail, body?.title, body?.message]
    .find(value => typeof value === 'string' && value.trim().length > 0);
  if (detail) {
    return createHttpError(
      `MCP request failed (HTTP ${statusCode}): ${detail.trim().slice(0, MAX_FORWARDED_ERROR_LENGTH)}`,
      statusCode
    );
  }

  return createHttpError(`MCP request failed (HTTP ${statusCode})`, statusCode);
}

/**
 * Posts one JSON-RPC message to the backend /mcp endpoint with the given token.
 * Each attempt has a total deadline: the socket `timeout` only fires on an idle
 * socket, so a backend that keeps sending bytes (e.g. SSE keepalives) would
 * otherwise hold the request open forever.
 * @param {object} request - JSON-RPC 2.0 request object
 * @param {string} requestId - Unique request ID for tracing
 * @param {string} data - Serialized request body
 * @param {string} token - OAuth access token issued for this origin
 * @param {string} origin - Normalized HTTPS origin to post to
 * @param {object} [options]
 * @param {boolean} [options.forwardNotifications=true] - Forward SSE notifications to the client;
 *   false for the proxy's internal directory read, which must not leak onto the client stream
 * @returns {Promise<object|null>} JSON-RPC 2.0 response object, or null for an acknowledged notification
 */
function postToBackend(request, requestId, data, token, origin, { forwardNotifications = true } = {}) {
  return retryWithBackoff(
    async () => {
      return new Promise((resolvePromise, rejectPromise) => {
        let deadline;
        const resolve = value => {
          clearTimeout(deadline);
          resolvePromise(value);
        };
        const reject = err => {
          clearTimeout(deadline);
          rejectPromise(err);
        };

        const req = https.request(new URL(config.mcpPath, origin), {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
            'Accept': 'application/json, text/event-stream',
            'Content-Length': Buffer.byteLength(data),
            'X-Request-ID': requestId,
            ...buildMcpForwardHeaders(request)
          },
          // UTEAMUP-SEC-2026-05-02-008: see authorize handler above.
          rejectUnauthorized: !(config.insecureTLS && origin === config.baseUrl),
          timeout: config.requestTimeout
        }, async (res) => {
          try {
            const responseData = await collectResponseBody(res, config.maxResponseBytes, 'MCP response');
            trace('MCP response received', {
              requestId,
              statusCode: res.statusCode,
              dataLength: Buffer.byteLength(responseData)
            });

            if (res.statusCode >= 400) {
              // Dedicated tenant responses must never be copied into shared diagnostics.
              void autoBugReporter.reportHttpError('POST', config.mcpPath, res.statusCode);
              const failure = createBackendHttpError(res.statusCode, responseData);
              // Deliver the challenge as a protocol response. Neither refreshing
              // OAuth nor moving a request to a different origin can satisfy it.
              if (res.statusCode === 401 && failure.jsonRpcError?.data?.code === 'STEP_UP_REQUIRED') {
                resolve(request.id == null ? null : { jsonrpc: '2.0', id: request.id, error: failure.jsonRpcError });
                return;
              }
              reject(failure);
              return;
            }

            // Handle empty responses (e.g., HTTP 202 for notifications)
            if (responseData.length === 0) {
              if (request.id === undefined || request.id === null) {
                trace('Notification acknowledged, no response needed', { requestId });
                resolve(null);
              } else {
                debug('Empty response received for a request', { requestId });
                void autoBugReporter.reportError({
                  title: '[auto] MCP proxy empty backend response',
                  description: `Backend returned HTTP ${res.statusCode} with an empty body for a JSON-RPC request.`,
                  exceptionType: 'McpEmptyResponse',
                  routePath: config.mcpPath,
                  severity: 'High'
                });
                resolve({
                  jsonrpc: '2.0',
                  error: { code: -32603, message: 'Backend returned an empty response' },
                  id: request.id
                });
              }
              return;
            }

            // Try parsing as SSE format first (text/event-stream). Notifications sent before the
            // response (progress, log messages) are forwarded to the client in order.
            if (looksLikeSse(responseData)) {
              debug('Detected SSE format, parsing...', { requestId });
              const { response: parsed, notifications } = selectResponse(
                parseSseMessages(responseData), request.id);
              if (forwardNotifications) {
                for (const notification of notifications) {
                  process.stdout.write(JSON.stringify(notification) + '\n');
                }
              }
              if (parsed) {
                trace('SSE parsed successfully', {
                  requestId,
                  responseId: parsed?.id,
                  hasError: Boolean(parsed?.error),
                  notifications: notifications.length
                });
                resolve(parsed);
                return;
              }
              if (request.id === undefined || request.id === null) {
                resolve(null);
                return;
              }
            }

            // Fall back to plain JSON parsing
            try {
              const parsed = JSON.parse(responseData);
              trace('JSON parsed successfully', {
                requestId,
                responseId: parsed?.id,
                hasError: Boolean(parsed?.error)
              });
              resolve(parsed);
            } catch {
              debug('Parse error (not SSE, not JSON)', { requestId });
              void autoBugReporter.reportError({
                title: '[auto] MCP proxy invalid backend response',
                description: `Backend returned HTTP ${res.statusCode} without a valid JSON-RPC response.`,
                exceptionType: 'McpParseError',
                routePath: config.mcpPath,
                severity: 'High'
              });
              resolve({
                jsonrpc: '2.0',
                error: { code: -32700, message: 'Backend returned an invalid response' },
                id: request.id
              });
            }
          } catch (responseError) {
            reject(responseError);
          }
        });

        req.once('error', reject);
        attachRequestTimeout(req, 'MCP request');
        deadline = setTimeout(() => {
          reject(new ProxyTransportError(`Backend did not answer within ${config.requestTimeout} ms`));
          req.destroy();
        }, config.requestTimeout);
        if (typeof deadline.unref === 'function') deadline.unref();
        req.write(data);
        req.end();
      });
    },
    {
      maxRetries: getMcpRetryLimit(request.method, config.maxRetries),
      operationName: `MCP request [${request.method}]`
    }
  );
}

/**
 * Posts one request to one origin, replaying it once with a fresh token on a
 * 401. A tool call must still belong to the same tenant and origin after
 * reauthentication. When the fresh token is rejected too, all cached
 * credentials and the routing decision are dropped: the next request must
 * bootstrap again from the authoritative directory.
 * @param {object} request - JSON-RPC 2.0 request object
 * @param {string} requestId - Unique request ID for tracing
 * @param {string} data - Serialized request body
 * @param {string} origin - Normalized HTTPS origin
 * @param {object} [options] - see postToBackend
 * @param {object} [options.route] - original data route, omitted for internal directory reads
 * @returns {Promise<object|null>} JSON-RPC 2.0 response object
 */
async function postWithTokenRetry(request, requestId, data, origin, options) {
  let token = await getAccessToken(origin);
  try {
    return await postToBackend(request, requestId, data, token, origin, options);
  } catch (err) {
    if (err?.statusCode !== 401) throw err;

    info('Backend rejected the access token, re-authenticating once', { requestId, origin });
    clearAccessToken(origin, token);
    token = await getAccessToken(origin);
    // The same API origin may serve a different tenant after reauthentication.
    // Internal directory reads have no route and cannot recurse into this check.
    if (options?.route && request.method === 'tools/call') {
      const current = await refreshDirectory().catch(() => null);
      if (!current || current.mode === 'blocked' || current.origin !== origin
        || current.tenantGuid !== options.route.tenantGuid
        || tokenCache.get(origin)?.accessToken !== token) {
        resetCredentialState();
        throw createHttpError('Could not confirm the original tenant. Check the active tenant before retrying.', 403);
      }
    }
    try {
      return await postToBackend(request, requestId, data, token, origin, options);
    } catch (retryErr) {
      if (retryErr?.statusCode !== 401) throw retryErr;
      resetCredentialState();
      throw createHttpError('Authentication failed: the backend rejected the access token', 401);
    }
  }
}

/**
 * Reads the authoritative tenant directory from the shared bootstrap API and
 * caches the routing decision. Concurrent requests share one refresh. Tokens
 * for origins the new decision no longer uses are pruned before any further
 * credential use, so a tenant, URL or account change cannot route with stale
 * cross-tenant state.
 * @returns {Promise<{mode: string, tenantGuid: string|null, origin: string}>}
 */
async function refreshDirectory() {
  if (!pendingDirectoryRefresh) {
    pendingDirectoryRefresh = (async () => {
      const requestId = generateRequestId();
      const request = buildDirectoryRequest(requestId);
      const response = await postWithTokenRetry(
        request, requestId, JSON.stringify(request), config.baseUrl, { forwardNotifications: false });
      const route = resolveDedicatedRoute(parseDirectoryEntry(response), config.baseUrl);
      const previous = routingCache.setRoute(route);
      if (!route.tenantGuid || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(route.tenantGuid)
        || route.tenantGuid === '00000000-0000-0000-0000-000000000000'
        || (previous && previous.tenantGuid !== route.tenantGuid)) {
        resetCredentialState();
        throw createHttpError('Tenant context missing or changed. Check the active tenant before retrying.', 403);
      }
      pruneTokenCache(route);
      if (!previous
        || previous.mode !== route.mode
        || previous.origin !== route.origin) {
        info('Resolved tenant API route', {
          mode: route.mode,
          origin: route.origin,
          tenantGuid: route.tenantGuid
        });
      }
      return route;
    })().catch(err => {
      if (isUnexpectedDirectoryError(err)) {
        void autoBugReporter.reportError({
          title: '[auto] MCP proxy tenant directory lookup failed',
          description: 'Unexpected failure resolving the tenant API directory.',
          exceptionType: 'DirectoryLookupError',
          routePath: `${config.mcpPath}/tenant-api-directory`,
          severity: 'High'
        });
      }
      throw err;
    }).finally(() => {
      pendingDirectoryRefresh = null;
    });
  }
  return pendingDirectoryRefresh;
}

/**
 * Returns the fresh authoritative routing decision, refreshing the directory
 * when the cache is absent or stale. A stale cache never routes.
 * @returns {Promise<{mode: string, tenantGuid: string|null, origin: string}>}
 */
async function resolveRoute() {
  const fresh = routingCache.getFreshRoute();
  if (fresh) {
    return fresh;
  }
  return refreshDirectory();
}

/**
 * A failed request may only be replayed on another origin when the backend
 * provably did not execute it (401/403) or the method is a retry-safe protocol
 * read. Mutating tools/call with an ambiguous failure is surfaced to the client
 * instead, so a retry cannot double-apply a write.
 * @param {string} method
 * @param {Error} err
 * @returns {boolean}
 */
function isSafeReplay(method, err) {
  return err?.statusCode === 401
    || err?.statusCode === 403
    || getMcpRetryLimit(method, 1) > 0;
}

/**
 * Builds the recoverable error for a dedicated endpoint failure. The message is
 * client-safe and tells the caller the directory was re-checked and to retry.
 * @param {string} origin
 * @param {Error} err
 * @returns {ProxyTransportError}
 */
function dedicatedUnavailableError(origin, err) {
  const detail = err instanceof ProxyTransportError
    ? err.message
    : (err?.code ? `network error ${err.code}` : 'the endpoint did not respond');
  return new ProxyTransportError(
    `The tenant's dedicated API endpoint (${origin}) is unavailable: ${detail}. `
    + 'The tenant directory was re-checked on the shared API; retry shortly.');
}

/**
 * Routes one client request to the authoritative data origin. The shared API
 * stays the bootstrap/directory authority; while the directory declares a
 * dedicated endpoint enabled, data never falls back to the shared origin. On a
 * dedicated failure the directory is refreshed once: only a disabled/absent
 * declaration (or a changed URL) moves the call, and only when replay is safe.
 * @param {object} request - JSON-RPC 2.0 request object
 * @param {string} requestId - Unique request ID for tracing
 * @param {string} data - Serialized request body
 * @returns {Promise<object|null>} JSON-RPC 2.0 response object
 */
async function forwardWithRouting(request, requestId, data) {
  // Both /mcp and /mcp/read-only expose the credential-scoped directory tool
  // (UTE-2973), so user and API-key identities on either path route the same way.
  let route;
  try {
    route = await resolveRoute();
  } catch (err) {
    if (err instanceof OAuthAuthorizationError) throw err;
    throw new ProxyTransportError(
      `The tenant API directory could not be read from ${config.baseUrl}; retry shortly. `
      + `(${toPublicErrorMessage(err)})`);
  }

  if (route.mode === 'blocked') {
    throw new ProxyTransportError(
      'The tenant has a dedicated API enabled but no valid HTTPS URL is registered; '
      + 'requests are held fail-closed. Ask the tenant administrator to fix the dedicated API endpoint.');
  }

  if (route.mode !== 'dedicated') {
    return postWithTokenRetry(request, requestId, data, config.baseUrl, { route });
  }

  try {
    return await postWithTokenRetry(request, requestId, data, route.origin, { route });
  } catch (err) {
    // A deliberate 4xx business rejection (other than auth or rate-limit) means
    // the dedicated endpoint answered; forward its error verbatim with no fallback.
    const status = err?.statusCode;
    const availabilityFailure = !status || status === 401 || status === 429 || status >= 500;
    if (!availabilityFailure) throw err;

    let refreshed = null;
    try {
      refreshed = await refreshDirectory();
    } catch {
      // The directory itself is unreachable: stay fail-closed on the last
      // authoritative decision instead of guessing a shared fallback.
    }

    // A second 401 clears the cache, so compare with this request's original
    // tenant even when the refreshed directory has no previous cache entry.
    if (refreshed && refreshed.tenantGuid === route.tenantGuid
      && refreshed.mode !== 'blocked' && refreshed.origin !== route.origin
      && isSafeReplay(request.method, err)) {
      return postWithTokenRetry(request, requestId, data, refreshed.origin, { route: refreshed });
    }

    throw dedicatedUnavailableError(route.origin, err);
  }
}

/**
 * Forwards a JSON-RPC 2.0 MCP request to the authoritative backend origin.
 * Handles both plain JSON and Server-Sent Events (SSE) response formats.
 * @param {object} request - JSON-RPC 2.0 request object
 * @param {string} requestId - Unique request ID for tracing
 * @returns {Promise<object>} JSON-RPC 2.0 response object
 */
async function forwardRequest(request, requestId) {
  const stopTimer = startTimer(`request_${request.method}`);

  try {
    const data = JSON.stringify(request);
    const requestBytes = Buffer.byteLength(data);
    if (requestBytes > config.maxRequestBytes) {
      throw new ProxyTransportError(formatRequestSizeLimitError(config.maxRequestBytes));
    }

    trace('Forwarding MCP request', {
      requestId,
      method: request.method,
      id: request.id,
      bodyLength: requestBytes
    });

    const response = await forwardWithRouting(request, requestId, data);

    const duration = stopTimer();
    recordRequest(true, duration, request.method);

    return response;
  } catch (err) {
    const duration = stopTimer();
    recordRequest(false, duration, request.method);
    error('Request forwarding failed', {
      requestId,
      method: request.method,
      errorType: err?.name,
      errorCode: err?.code,
      statusCode: err?.statusCode
    });
    throw err;
  }
}

// Handle --test-auth
if (args.includes('--test-auth')) {
  (async () => {
    console.error('Testing OAuth authentication...');
    printConfigSummary(config);
    console.error('');

    try {
      const stopTimer = startTimer('test_auth');
      await getAccessToken();
      const duration = stopTimer();

      console.error('');
      console.error('✅ Authentication successful!');
      console.error(`   Token obtained in ${duration}ms`);
      console.error(`   Token expires: ${new Date(getTokenEntry(config.baseUrl).tokenExpiry).toISOString()}`);
      printMetrics();
      process.exit(0);
    } catch (err) {
      console.error('');
      console.error('❌ Authentication failed!');
      console.error(`   Error: ${toPublicErrorMessage(err)}`);
      process.exit(1);
    }
  })();
  return; // Don't start main loop
}

function formatRequestSizeLimitError(maxRequestBytes) {
  return `Request exceeds the configured size limit (${maxRequestBytes} bytes). Increase UTEAMUP_MAX_REQUEST_BYTES (up to 104857600) or send fewer/smaller images per call.`;
}

// Main stdio loop
async function main() {
  info('Starting UteamUP MCP Server', {
    version: VERSION,
    baseUrl: config.baseUrl,
    logLevel: config.logLevel,
    logFormat: config.logFormat
  });

  printConfigSummary(config);

  const inputStream = process.stdin;
  const lineBuffer = new BoundedLineBuffer(config.maxRequestBytes);
  // Requests run concurrently (up to MAX_IN_FLIGHT_REQUESTS) so one slow
  // tools/call cannot block the rest while backpressure bounds memory and fan-out.
  // Each response is one stdout.write call, so messages never interleave.
  const inFlight = new Set();
  const pendingEvents = [];
  let pendingIndex = 0;
  let inputPaused = false;
  let inputEnded = false;
  let exiting = false;
  let resolveDrained = null;
  const allDrained = new Promise(resolve => {
    resolveDrained = resolve;
  });

  const writeErrorResponse = (code, message, id = null) => {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      error: { code, message },
      id
    }) + '\n');
  };

  const processInputEvent = async inputEvent => {
    if (inputEvent.oversized) {
      writeErrorResponse(-32600, formatRequestSizeLimitError(config.maxRequestBytes));
      return;
    }

    const line = inputEvent.line.trim();
    if (!line) return;

    const requestId = generateRequestId();
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      writeErrorResponse(-32700, 'Parse error');
      return;
    }

    if (
      request === null ||
      Array.isArray(request) ||
      typeof request !== 'object' ||
      request.jsonrpc !== '2.0' ||
      typeof request.method !== 'string' ||
      request.method.length === 0
    ) {
      writeErrorResponse(-32600, 'Invalid Request', request?.id ?? null);
      return;
    }

    // Liveness check of this proxy: needs neither a token nor the backend.
    if (request.method === 'ping') {
      if (request.id !== undefined && request.id !== null) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {} }) + '\n');
      }
      return;
    }

    try {
      info('Processing request', {
        requestId,
        method: request.method,
        id: request.id
      });

      const response = await forwardRequest(request, requestId);

      // For notifications (null response), don't write anything to stdout.
      if (response === null) {
        debug('Notification handled, no response sent', { requestId });
        return;
      }

      // Ensure response includes request ID for proper JSON-RPC 2.0 format.
      if (request.id !== undefined && response.id === undefined) {
        response.id = request.id;
      }

      process.stdout.write(JSON.stringify(response) + '\n');
      trace('Response sent', { requestId, responseId: request.id });
    } catch (err) {
      error('Request processing error', {
        requestId,
        errorType: err?.name,
        errorCode: err?.code,
        statusCode: err?.statusCode
      });

      if (err?.jsonRpcError) {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          error: err.jsonRpcError,
          id: request.id ?? null
        }) + '\n');
      } else {
        writeErrorResponse(-32603, toPublicErrorMessage(err), request.id ?? null);
      }
    }
  };

  const maybeResolveDrained = () => {
    if (inputEnded && pendingIndex >= pendingEvents.length && inFlight.size === 0) {
      resolveDrained();
    }
  };

  const drainPendingEvents = () => {
    while (pendingIndex < pendingEvents.length && inFlight.size < MAX_IN_FLIGHT_REQUESTS) {
      const inputEvent = pendingEvents[pendingIndex++];
      const task = processInputEvent(inputEvent).finally(() => {
        inFlight.delete(task);
        drainPendingEvents();
      });
      inFlight.add(task);
    }

    if (pendingIndex >= pendingEvents.length) {
      pendingEvents.length = 0;
      pendingIndex = 0;
    } else if (pendingIndex >= 1024) {
      pendingEvents.splice(0, pendingIndex);
      pendingIndex = 0;
    }

    if (inFlight.size >= MAX_IN_FLIGHT_REQUESTS || pendingIndex < pendingEvents.length) {
      if (!inputPaused && !inputEnded) {
        inputPaused = true;
        inputStream.pause();
      }
    } else if (inputPaused && !inputEnded) {
      inputPaused = false;
      inputStream.resume();
    }

    maybeResolveDrained();
  };

  inputStream.on('data', chunk => {
    for (const inputEvent of lineBuffer.push(chunk)) {
      pendingEvents.push(inputEvent);
    }
    drainPendingEvents();
  });

  // The client closing stdin means it is gone (e.g. a reconnect started a new
  // proxy). Give in-flight requests a short grace period, then exit even if one
  // is stuck, so this process never outlives its client.
  const exitAfterInFlight = () => {
    inputEnded = true;
    maybeResolveDrained();
    if (exiting) return;
    exiting = true;
    info('stdin closed, exiting', {
      inFlight: inFlight.size,
      queued: pendingEvents.length - pendingIndex,
      graceMs: STDIN_CLOSE_GRACE_MS
    });
    let graceTimer;
    const grace = new Promise(resolve => {
      graceTimer = setTimeout(resolve, STDIN_CLOSE_GRACE_MS);
    });
    Promise.race([allDrained, grace]).then(() => {
      clearTimeout(graceTimer);
      printMetrics();
      if (!crashing) process.exit(0);
    });
  };
  inputStream.on('end', exitAfterInFlight);
  inputStream.on('close', exitAfterInFlight);

  inputStream.resume();
}

// Graceful shutdown handlers
process.on('SIGINT', () => {
  info('Received SIGINT, shutting down gracefully...');
  printMetrics();
  process.exit(0);
});

process.on('SIGTERM', () => {
  info('Received SIGTERM, shutting down gracefully...');
  printMetrics();
  process.exit(0);
});

let crashing = false;

function exitAfterCrash(kind, err) {
  if (crashing) process.exit(1);
  crashing = true;
  process.exitCode = 1;
  process.stdin.pause();
  error('Fatal MCP proxy error', { kind });
  void autoBugReporter.reportCrash(kind, err).finally(() => process.exit(1));
}

process.on('uncaughtException', err => exitAfterCrash('UncaughtException', err));
process.on('unhandledRejection', reason => exitAfterCrash('UnhandledRejection', reason));
main().catch(err => exitAfterCrash('FatalError', err));

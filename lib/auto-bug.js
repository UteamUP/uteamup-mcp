'use strict';

/**
 * Automatic [auto] bug reporter for the UteamUP MCP stdio proxy.
 *
 * Security & protocol invariants:
 * - NEVER replays MCP OAuth tokens into REST endpoints (MCPGuidelines.md).
 *   Always authenticates via signed anonymous capture tokens minted from
 *   GET {sharedOrigin}/api/bugsandfeatures/anon-token and sent via
 *   X-Anon-Capture-Token (never Authorization: Bearer).
 * - NEVER writes to process.stdout (stdout is exclusively JSON-RPC).
 * - Always redacts tokens, secrets, capability URLs, and JWTs before dispatch.
 * - Rate-limited (60s per fingerprint, max 20/hour), short hard timeout (2.5s),
 *   and strictly best-effort (never throws or rejects).
 */

const crypto = require('crypto');
const https = require('https');
const { redactSensitive } = require('./logger');

const DEFAULT_SHARED_ORIGIN = 'https://api.uteamup.com';
const ANON_TOKEN_CACHE_TTL_MS = 4 * 60 * 1000;
const ANON_TOKEN_EXPIRY_MARGIN_MS = 15 * 1000;
const REQUEST_TIMEOUT_MS = 2500;
const CRASH_FLUSH_TIMEOUT_MS = 1500;
const FINGERPRINT_COOLDOWN_MS = 60 * 1000;
const HOURLY_WINDOW_MS = 60 * 60 * 1000;
const MAX_REPORTS_PER_HOUR = 20;
const MAX_TITLE_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 4000;
const MAX_ROUTE_LENGTH = 500;
const MAX_EXCEPTION_TYPE_LENGTH = 120;
const MAX_VERSION_LENGTH = 50;
const MAX_ANON_RESPONSE_BYTES = 16 * 1024;
const REPORTABLE_HTTP_STATUSES = new Set([500, 502, 504]);

const JWT_RE = /\beyJ[A-Za-z0-9_-]{3,}\.[A-Za-z0-9_-]{3,}\.[A-Za-z0-9_-]{3,}\b/g;
const URL_WITH_QUERY_RE = /https?:\/\/[^\s"'<>?#]+([?#][^\s"'<>]*)/gi;
const BEARER_OR_BASIC_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const INLINE_SECRET_RE = /\b(?:(token|secret|password|authorization|cookie|set-cookie)(["']?\s*[:=]\s*)|(access_token|accessToken|refresh_token|refreshToken|id_token|idToken|client_secret|code_verifier|api_key|apiKey|x-anon-capture-token)(["']?\s*[:=]\s*|\s+))(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&#]+)/gi;

function isEnvDisabled(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return normalized === 'false' || normalized === '0' || normalized === 'no';
}

function isBugReportingPath(rawPath) {
  let path = String(rawPath || '').trim();
  if (!path) return false;
  if (path.includes('://')) {
    try {
      path = new URL(path).pathname;
    } catch {
      return false;
    }
  }
  const cutIdx = path.search(/[?#]/);
  if (cutIdx >= 0) {
    path = path.slice(0, cutIdx);
  }
  const normalized = path.replace(/\/+$/, '').toLowerCase();
  return normalized === '/api/bugsandfeatures' || normalized.startsWith('/api/bugsandfeatures/');
}

function stripControlChars(text, allowNewlines) {
  let result = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (allowNewlines && (code === 10 || code === 9)) {
      result += text[i];
    } else if (code < 32 || (code >= 127 && code <= 159)) {
      result += ' ';
    } else {
      result += text[i];
    }
  }
  return result;
}

function redactText(input, { multiline = true } = {}) {
  if (input === null || input === undefined) {
    return '';
  }
  let text = typeof input === 'string' ? input : String(input);
  text = redactSensitive(text);
  text = text.replace(URL_WITH_QUERY_RE, (match, queryPart) => (
    match.slice(0, match.length - queryPart.length) + '?[REDACTED]'
  ));
  text = text.replace(JWT_RE, '[REDACTED]');
  text = text.replace(BEARER_OR_BASIC_RE, '$1 [REDACTED]');
  text = text.replace(INLINE_SECRET_RE, (_m, k1, s1, k2, s2) => `${k1 || k2}${s1 || s2}[REDACTED]`);
  text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  text = stripControlChars(text, multiline);
  return multiline ? text.trim() : text.replace(/\s+/g, ' ').trim();
}

function truncate(text, maxLength) {
  if (!text || text.length <= maxLength) {
    return text || '';
  }
  return text.slice(0, maxLength);
}

function sanitizeRoutePath(rawPath) {
  let path = String(rawPath || '').trim();
  const cutIdx = path.search(/[?#]/);
  if (cutIdx >= 0) {
    path = path.slice(0, cutIdx);
  }
  const safe = truncate(redactText(path, { multiline: false }), MAX_ROUTE_LENGTH);
  return safe || '/mcp';
}

function formatTitle(rawTitle) {
  let safe = redactText(rawTitle || 'unexpected error', { multiline: false });
  if (!safe.startsWith('[auto] MCP proxy')) {
    safe = `[auto] MCP proxy ${safe.replace(/^\[auto\]\s*/i, '')}`;
  }
  return truncate(safe, MAX_TITLE_LENGTH);
}

function normalizeSeverity(severity) {
  switch (String(severity || '').trim()) {
    case 'Low':
    case 'Medium':
    case 'High':
    case 'Critical':
      return String(severity).trim();
    default:
      return 'High';
  }
}

/**
 * Creates a best-effort automatic bug reporter for the MCP proxy.
 *
 * @param {object} [options]
 * @param {string} [options.sharedOrigin] Shared bootstrap API origin (never dedicated)
 * @param {string} [options.appVersion] Package version from package.json
 * @param {{debug?: Function}} [options.logger] Optional stderr-only logger
 * @param {boolean} [options.enabled] Explicit test override (bypasses JEST_WORKER_ID guard)
 * @param {Function} [options.now] Optional clock function for deterministic testing
 */
function createAutoBugReporter({
  sharedOrigin = DEFAULT_SHARED_ORIGIN,
  appVersion = 'unknown',
  logger = null,
  enabled,
  now = Date.now
} = {}) {
  const safeVersion = truncate(redactText(String(appVersion || 'unknown'), { multiline: false }), MAX_VERSION_LENGTH) || 'unknown';
  const userAgent = `uteamup-mcp-server/${safeVersion}`;

  const fingerprintLastSent = new Map();
  const hourlyTimestamps = [];
  let cachedAnonToken = null;
  let cachedAnonExpiresAt = 0;

  function logDebug(message, meta) {
    if (logger && typeof logger.debug === 'function') {
      try {
        logger.debug(message, meta);
      } catch {
        // Logging must never break reporting or the proxy.
      }
    }
  }

  function resolveActiveTarget() {
    if (enabled === false) {
      return null;
    }
    if (isEnvDisabled(process.env.UTEAMUP_AUTO_BUG_ENABLED)) {
      return null;
    }
    if (process.env.JEST_WORKER_ID && enabled !== true) {
      return null;
    }
    // Only the shared production bootstrap API may receive anonymous reports.
    return sharedOrigin === DEFAULT_SHARED_ORIGIN ? sharedOrigin : null;
  }

  function checkAndRecordRateLimit(fingerprint) {
    const ts = now();

    const lastSent = fingerprintLastSent.get(fingerprint);
    if (lastSent !== undefined && ts - lastSent < FINGERPRINT_COOLDOWN_MS) {
      return false;
    }

    while (hourlyTimestamps.length > 0 && ts - hourlyTimestamps[0] >= HOURLY_WINDOW_MS) {
      hourlyTimestamps.shift();
    }
    if (hourlyTimestamps.length >= MAX_REPORTS_PER_HOUR) {
      return false;
    }

    // Prune stale fingerprints if the map grows over long proxy lifetimes.
    if (fingerprintLastSent.size > 200) {
      for (const [key, recordedAt] of fingerprintLastSent.entries()) {
        if (ts - recordedAt >= FINGERPRINT_COOLDOWN_MS) {
          fingerprintLastSent.delete(key);
        }
      }
    }

    fingerprintLastSent.set(fingerprint, ts);
    hourlyTimestamps.push(ts);
    return true;
  }

  function sendHttpRequest(url, options, bodyString) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer;

      const finishResolve = value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const finishReject = err => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };

      let req;
      try {
        req = https.request(url, options, res => {
          const chunks = [];
          let totalBytes = 0;
          res.on('data', chunk => {
            if (settled) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            if (totalBytes < MAX_ANON_RESPONSE_BYTES) {
              chunks.push(buf.subarray(0, MAX_ANON_RESPONSE_BYTES - totalBytes));
              totalBytes += buf.length;
            }
          });
          res.once('end', () => {
            finishResolve({
              statusCode: res.statusCode || 0,
              body: Buffer.concat(chunks).toString('utf8')
            });
          });
          res.on('error', finishReject);
          res.once('aborted', () => finishReject(new Error('Auto-bug response aborted')));
        });
      } catch (err) {
        finishReject(err);
        return;
      }

      // A failed exchange can emit multiple errors. Only the first settles it.
      req.on('error', finishReject);
      req.once('socket', socket => {
        socket.on('error', finishReject);
        // A keep-alive socket can outlive this request and serve another one.
        req.once('close', () => socket.removeListener('error', finishReject));
      });
      req.once('timeout', () => {
        req.destroy(new Error('Auto-bug request timed out'));
      });

      timer = setTimeout(() => {
        finishReject(new Error('Auto-bug request deadline exceeded'));
        req.destroy();
      }, REQUEST_TIMEOUT_MS);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }

      if (bodyString !== undefined && bodyString !== null) {
        req.write(bodyString);
      }
      req.end();
    });
  }

  async function mintAnonToken(target, { forceRefresh = false } = {}) {
    const ts = now();
    if (!forceRefresh && cachedAnonToken && ts < cachedAnonExpiresAt) {
      return { token: cachedAnonToken, fromCache: true };
    }

    const url = new URL('/api/bugsandfeatures/anon-token', target);
    const reqOptions = {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'User-Agent': userAgent
      },
      timeout: REQUEST_TIMEOUT_MS,
      rejectUnauthorized: true
    };

    const res = await sendHttpRequest(url, reqOptions);
    if (res.statusCode !== 200) {
      return { token: null, fromCache: false };
    }

    let parsed;
    try {
      parsed = JSON.parse(res.body);
    } catch {
      return { token: null, fromCache: false };
    }

    const token = typeof parsed?.token === 'string' ? parsed.token.trim() : '';
    if (!token) {
      return { token: null, fromCache: false };
    }

    let expiresAt = now() + ANON_TOKEN_CACHE_TTL_MS;
    if (typeof parsed.expiresAtUtc === 'string') {
      const serverExpiry = Date.parse(parsed.expiresAtUtc);
      if (Number.isFinite(serverExpiry)) {
        expiresAt = Math.min(expiresAt, serverExpiry - ANON_TOKEN_EXPIRY_MARGIN_MS);
      }
    }

    cachedAnonToken = token;
    cachedAnonExpiresAt = expiresAt;
    return { token, fromCache: false };
  }

  async function postBugReport(target, payloadString, anonToken) {
    const url = new URL('/api/bugsandfeatures', target);
    const reqOptions = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'User-Agent': userAgent,
        'X-Anon-Capture-Token': anonToken,
        'X-Requested-With': 'XMLHttpRequest',
        'Idempotency-Key': crypto.randomUUID(),
        'Content-Length': Buffer.byteLength(payloadString)
      },
      timeout: REQUEST_TIMEOUT_MS,
      rejectUnauthorized: true
    };
    return sendHttpRequest(url, reqOptions, payloadString);
  }

  async function reportError({
    title,
    description,
    exceptionType = 'McpProxyError',
    routePath = '/mcp',
    severity = 'High'
  } = {}) {
    try {
      const target = resolveActiveTarget();
      if (!target) {
        return false;
      }

      if (isBugReportingPath(routePath)) {
        return false;
      }

      const safeRoute = sanitizeRoutePath(routePath);
      if (isBugReportingPath(safeRoute)) {
        return false;
      }

      const safeExceptionType = truncate(
        redactText(exceptionType || 'McpProxyError', { multiline: false }),
        MAX_EXCEPTION_TYPE_LENGTH
      ) || 'McpProxyError';
      const safeTitle = formatTitle(title || safeExceptionType);
      const safeDescription = truncate(
        redactText(description || safeTitle, { multiline: true }),
        MAX_DESCRIPTION_LENGTH
      ) || safeTitle;

      const fingerprint = `${safeExceptionType}|${safeRoute}`;
      if (!checkAndRecordRateLimit(fingerprint)) {
        return false;
      }

      const payload = {
        type: 'Bug',
        severity: normalizeSeverity(severity),
        source: 'McpAuto',
        platform: 'Mcp',
        environment: 'Production',
        appVersion: safeVersion,
        title: safeTitle,
        description: safeDescription,
        exceptionType: safeExceptionType,
        routePath: safeRoute
      };
      const payloadString = JSON.stringify(payload);

      let minted = await mintAnonToken(target);
      if (!minted.token) {
        return false;
      }

      let response = await postBugReport(target, payloadString, minted.token);
      if (response.statusCode === 401 && minted.fromCache) {
        cachedAnonToken = null;
        cachedAnonExpiresAt = 0;
        minted = await mintAnonToken(target, { forceRefresh: true });
        if (!minted.token) {
          return false;
        }
        response = await postBugReport(target, payloadString, minted.token);
      }

      return response.statusCode >= 200 && response.statusCode < 300;
    } catch (err) {
      logDebug('Auto-bug report skipped after transport error', { errorType: err?.name });
      return false;
    }
  }

  async function reportHttpError(method, path, statusCode) {
    if (!REPORTABLE_HTTP_STATUSES.has(statusCode)) {
      return false;
    }
    if (isBugReportingPath(path)) {
      return false;
    }
    const cleanMethod = truncate(
      redactText(String(method || 'POST').toUpperCase(), { multiline: false }),
      16
    ) || 'POST';
    const cleanPath = sanitizeRoutePath(path);
    return reportError({
      title: `[auto] MCP proxy ${cleanMethod} ${cleanPath} returned HTTP ${statusCode}`,
      description: `MCP proxy ${cleanMethod} ${cleanPath} failed with HTTP ${statusCode}.`,
      exceptionType: `HTTP${statusCode}`,
      routePath: cleanPath,
      severity: 'High'
    });
  }

  async function reportCrash(kind, err) {
    // A thrown value may contain tenant data or credentials, even in its stack,
    // name or string conversion. Only include known diagnostic categories.
    const safeKind = ['UncaughtException', 'UnhandledRejection', 'FatalError'].includes(kind)
      ? kind : 'Crash';
    let errName = safeKind;
    try {
      if (err instanceof Error) {
        const name = err.name;
        if (['Error', 'TypeError', 'SyntaxError', 'ReferenceError', 'RangeError', 'URIError'].includes(name)) {
          errName = name;
        }
      }
    } catch {
      // Even reading a rejection reason's name can throw.
    }

    let timer;
    const timeoutPromise = new Promise(resolve => {
      timer = setTimeout(() => resolve(false), CRASH_FLUSH_TIMEOUT_MS);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }
    });

    try {
      return await Promise.race([
        reportError({
          title: `[auto] MCP proxy ${safeKind}`,
          description: `The MCP proxy terminated after ${safeKind} (${errName}).`,
          exceptionType: errName,
          routePath: '/mcp/process',
          severity: 'Critical'
        }),
        timeoutPromise
      ]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    reportError,
    reportHttpError,
    reportCrash
  };
}

module.exports = {
  createAutoBugReporter
};

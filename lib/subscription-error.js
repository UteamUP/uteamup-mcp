'use strict';

const { ProxyTransportError } = require('./transport-security');
const NOT_INCLUDED = 'Your current subscription does not include MCP calls. Contact your company owner.';

/**
 * Only the backend can determine effective entitlement. Never infer it from
 * a tier name, a remaining count, or text returned by a tool.
 */
class SubscriptionError extends ProxyTransportError {
  constructor(statusCode, code, message) {
    // Retry diagnostics use Error.message. Keep backend text out of those logs.
    super(code);
    this.name = 'SubscriptionError';
    this.statusCode = statusCode;
    this.jsonRpcError = {
      code: -32000,
      message,
      data: { code, retryable: false }
    };
  }

  static fromResponse(statusCode, body) {
    // Older McpRateLimitMiddleware reports the effective hourly cap alongside
    // the plan on HTTP 429. Key throttles have no plan and no such cap.
    if (statusCode === 429 && body?.limit === 0 && typeof body.plan === 'string'
      && body.plan.trim() && body.code === undefined && body.error === undefined) {
      return new SubscriptionError(statusCode, 'mcp_plan_not_included', NOT_INCLUDED);
    }

    const excluded = statusCode === 403 && body?.code === 'mcp_plan_not_included';
    const pending = statusCode === 402 && body?.code === 'subscription_pending_activation';
    if (!excluded && !pending) return null;

    const message = typeof body.message === 'string' ? body.message.trim().slice(0, 500) : '';
    return new SubscriptionError(statusCode, body.code, message || (pending
      ? 'MCP access is unavailable until the paid plan has been activated.'
      : NOT_INCLUDED));
  }
}

module.exports = { SubscriptionError };

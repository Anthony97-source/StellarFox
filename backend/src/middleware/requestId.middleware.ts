import type { Request, Response, NextFunction } from 'express';

/**
 * Request ID middleware.
 *
 * Assigns a unique request ID to every incoming request for distributed
 * tracing and cross-service troubleshooting.
 *
 * Behaviour:
 *  1. Reads `X-Request-ID` from the incoming request if present (allows
 *     upstream proxies / gateways to propagate a correlation ID).
 *  2. Falls back to a freshly generated UUID v4 when no header is provided.
 *  3. Stores the ID on `req.requestId` for use in controllers / services.
 *  4. Reflects the ID back to the client via the `X-Request-ID` response
 *     header so clients can correlate logs.
 *  5. Exposes a trace identifier (`req.traceId`) used by the trace sampling
 *     and log-analysis layers. Reads `X-Trace-ID` / `traceparent` when
 *     supplied by an upstream service, otherwise generates a fresh trace ID.
 */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.headers['x-request-id'];
  const requestId =
    typeof incoming === 'string' && incoming.trim().length > 0
      ? incoming.trim()
      : crypto.randomUUID();

  // Attach to request object for downstream use
  (req as Request & { requestId: string }).requestId = requestId;

  // Reflect back in response header
  res.setHeader('X-Request-ID', requestId);

  // Resolve the trace identifier used by sampling and log analysis.
  const traceId = resolveTraceId(req, requestId);
  (req as Request & { traceId: string }).traceId = traceId;
  res.setHeader('X-Trace-ID', traceId);

  next();
}

/**
 * Resolve the trace ID for the current request.
 *
 * Priority:
 *  1. Explicit `X-Trace-ID` header (trimmed, non-empty).
 *  2. W3C `traceparent` header (`00-<trace-id>-<parent-id>-<flags>`), where
 *     the trace ID is the 32-hex-character segment.
 *  3. The request ID itself, so every request always has a trace identifier.
 */
function resolveTraceId(req: Request, requestId: string): string {
  const explicit = req.headers['x-trace-id'];
  if (typeof explicit === 'string' && explicit.trim().length > 0) {
    return explicit.trim();
  }

  const traceparent = req.headers['traceparent'];
  if (typeof traceparent === 'string') {
    const parts = traceparent.trim().split('-');
    // W3C traceparent: version-traceId-parentId-flags
    if (parts.length >= 2 && /^[0-9a-f]{32}$/i.test(parts[1])) {
      return parts[1].toLowerCase();
    }
  }

  return requestId;
}
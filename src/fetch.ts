/**
 * @file src/fetch.ts
 * @description Wrapper for fetch-style handlers `(Request) => Response`:
 * Next.js App Router, Hono, Bun, Deno, Cloudflare Workers.
 */

import { randomUUID } from "node:crypto";
import type { AppError } from "./AppError.js";
import { logger as defaultLogger } from "./logger.js";
import { toHttpResponse, type FormatErrorOptions } from "./format.js";
import { normalizeRequestId, readSafe } from "./sanitize.js";

export interface WithFaultkitOptions extends Omit<FormatErrorOptions, "requestId"> {
  /** Pino-style logger (`logger.error({ err }, msg)`). Defaults to faultkit's logger. `false` disables logging. */
  logger?: { warn: (obj: object, msg: string) => void; error: (obj: object, msg: string) => void } | false | null;
  /** Called once per handled error (e.g. to report to Sentry). Errors it throws are ignored. */
  onError?: (error: AppError, req: Request, originalError: unknown) => void;
}

/**
 * Wraps a fetch-style handler so any throw becomes the faultkit JSON contract.
 * The request ID comes from `x-request-id` (or `x-correlation-id`), or is generated,
 * and is sent back in the `x-request-id` header.
 *
 * @example
 * ```ts
 * export const GET = withFaultkit(async (req) => Response.json(await loadData()));
 * ```
 */
export function withFaultkit<Args extends unknown[]>(
  handler: (req: Request, ...args: Args) => Response | Promise<Response>,
  options?: WithFaultkitOptions | null
): (req: Request, ...args: Args) => Promise<Response> {
  const opts: WithFaultkitOptions = options && typeof options === "object" ? options : {};
  const { logger: rawLogger, onError, ...formatOptions } = opts;
  const logger = rawLogger === false ? false : rawLogger ? rawLogger : defaultLogger;

  return async function faultkitHandler(req: Request, ...args: Args): Promise<Response> {
    try {
      return await handler(req, ...args);
    } catch (err) {
      let requestId: string | undefined;
      let method: unknown;
      try {
        method = req.method;
        requestId =
          normalizeRequestId(req.headers.get("x-request-id")) ??
          normalizeRequestId(req.headers.get("x-correlation-id"));
      } catch {
        /* req is not a real Request */
      }
      requestId ??= randomUUID();

      const { statusCode, body, error } = toHttpResponse(err, { ...formatOptions, requestId });

      try {
        if (logger) {
          const isOp = readSafe(error, "isOperational", statusCode < 500);
          const errName = readSafe(error, "name", "AppError");
          const errMsg = readSafe(error, "message", body.error.message);
          const level = statusCode >= 500 || isOp === false ? "error" : "warn";
          const logFn = logger[level];
          if (typeof logFn === "function") {
            logFn.call(
              logger,
              { err: error, statusCode, requestId, method },
              `[AppError] ${typeof errName === "string" ? errName : "AppError"}: ${typeof errMsg === "string" ? errMsg : body.error.message}`
            );
          }
        }
      } catch {
        /* logging must never break the response */
      }
      try {
        // An async hook's rejection must not become an unhandledRejection.
        if (typeof onError === "function") {
          Promise.resolve(onError(error, req, err)).catch(() => undefined);
        }
      } catch {
        /* reporting hooks must never break the response */
      }

      return new Response(JSON.stringify(body), {
        status: statusCode,
        headers: { "content-type": "application/json", "x-request-id": requestId },
      });
    }
  };
}

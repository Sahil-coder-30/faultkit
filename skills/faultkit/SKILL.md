---
name: faultkit
description: Error handling and structured logging for Node.js and TypeScript backends with the faultkit package. Use when throwing or designing API errors, choosing HTTP status codes, wiring an Express, Fastify, Hono, Koa, Lambda or Next.js error handler, formatting errors for Socket.io or message queues, mapping Prisma, Mongoose, Zod or Joi errors, masking 500s in production, adding request IDs, or logging with Pino. Also use when code imports "faultkit", "faultkit/express" or "faultkit/logger", or mentions AppError, ValidationError, NotFoundError, createExpressErrorHandler, toHttpResponse or faultguard.
---

# faultkit

faultkit gives a backend one error contract, typed error classes, and a safe Pino logger.

Every error response has exactly this shape, whatever was thrown:

```json
{
  "success": false,
  "error": { "code": "NOT_FOUND", "message": "User 42 not found", "details": null, "requestId": "abc-123" },
  "requestId": "abc-123"
}
```

`requestId` appears only when one is known. Clients switch on `error.code`, never on the message text.

## Rules that prevent the common bugs

1. **`ValidationError` takes `details` first.** `new ValidationError(fieldErrors, "message")`. Every other class takes `(message?, details?, options?)`.
2. **Import Express helpers from `"faultkit/express"`**, never from `"faultkit"`. The root entry has no Express code.
3. **Mount order in Express:** routes, then `createNotFoundHandler()`, then `createExpressErrorHandler()` last.
4. **Never `new AppError(...)`.** It is abstract. Use a built-in class or `extend AppError`.
5. **Never send `err.toJSON()` or `err.message` to a client.** They skip production masking. Use `toHttpResponse(err)` or `toErrorResponse(err)`.
6. **Never put secrets or PII in `details` of a 4xx error.** Operational errors send `details` to the client as is.
7. **Keep the original error as `cause`** when you wrap one: `new ServiceUnavailableError("Payments down", null, { cause: err })`. The cause is logged, never sent.
8. **`errorCoercer` must be synchronous.** A returned Promise is ignored.
9. **Log errors as `logger.error({ err }, "what failed")`**, not `logger.error(err.message)`. The serializer reads `statusCode`, `errorCode`, `details`, `cause` and `stack` from `err`.
10. **In Express 4, wrap async routes in `asyncHandler`.** Otherwise a rejected promise never reaches the error handler. Express 5 does not need it, but it is harmless.

## Pick the error class

All classes are imported from `"faultkit"` and accept `(message?, details?, { cause? })`, except `ValidationError(details?, message?, { cause? })`. Every argument has a sensible default message.

| Situation | Class | Status | `error.code` |
|---|---|---|---|
| Malformed request, bad id format, missing body | `BadRequestError` | 400 | `BAD_REQUEST` |
| Field-level input errors (form or schema validation) | `ValidationError` | 400 | `VALIDATION_ERROR` |
| No credentials | `UnauthorizedError` | 401 | `UNAUTHORIZED` |
| Session or JWT expired | `TokenExpiredError` | 401 | `TOKEN_EXPIRED` |
| Bad token signature or format | `TokenInvalidError` | 401 | `TOKEN_INVALID` |
| Logged in but not allowed | `ForbiddenError` | 403 | `FORBIDDEN` |
| Record or route does not exist | `NotFoundError` | 404 | `NOT_FOUND` |
| Duplicate, version clash, invalid state change | `ConflictError` | 409 | `CONFLICT` |
| Valid input that breaks a business rule | `UnprocessableEntityError` | 422 | `UNPROCESSABLE_ENTITY` |
| Too many requests | `RateLimitError` | 429 | `RATE_LIMIT_EXCEEDED` |
| Bug or unexpected state | `InternalServerError` | 500 | `INTERNAL_SERVER_ERROR` |
| Queue or event consumer failed | `MessageProcessingFailedError` | 500 | `MESSAGE_PROCESSING_FAILED` |
| Upstream returned garbage | `BadGatewayError` | 502 | `BAD_GATEWAY` |
| Database or dependency down | `ServiceUnavailableError` | 503 | `SERVICE_UNAVAILABLE` |
| Upstream timed out | `GatewayTimeoutError` | 504 | `GATEWAY_TIMEOUT` |

AI and LLM services have their own classes:

| Situation | Class | Status | `error.code` |
|---|---|---|---|
| Prompt too long for the model | `ContextWindowExceededError` | 400 | `CONTEXT_WINDOW_EXCEEDED` |
| Blocked by safety filters | `ContentFilteredError` | 400 | `CONTENT_FILTERED` |
| User is out of credits | `InsufficientCreditsError` | 402 | `INSUFFICIENT_CREDITS` |
| Unknown model name | `ModelNotFoundError` | 404 | `MODEL_NOT_FOUND` |
| Provider rate limit hit | `ModelRateLimitError` | 429 | `MODEL_RATE_LIMIT` |
| Provider outage | `LlmProviderDownError` | 503 | `LLM_PROVIDER_DOWN` |

Every 4xx class is **operational** (`isOperational: true`): its message and `details` reach the client and it is logged at `warn`. Every 5xx class is **non-operational**: it is logged at `error`, and in production the client gets a generic message and `details: null`.

Prefer the most specific class. `TokenExpiredError` lets the client refresh a session; a generic `UnauthorizedError` does not.

```ts
import { ValidationError, NotFoundError, ConflictError, ServiceUnavailableError } from "faultkit";

throw new ValidationError({ email: ["Must be a valid email"] }, "Invalid sign-up data");
throw new NotFoundError(`Order ${id} not found`);
throw new ConflictError("Email already registered", { field: "email" });
throw new ServiceUnavailableError("Payment provider unavailable", null, { cause: err });
```

Use the `ErrorCode` constant instead of string literals when you compare codes: `if (err.errorCode === ErrorCode.NOT_FOUND)`.

`RateLimitError` does not set a `Retry-After` header. Set it yourself before throwing if clients need it, and put the value in `details` too: `new RateLimitError(undefined, { retryAfterSeconds: 30 })`.

## Express setup

```ts
import express from "express";
import { NotFoundError } from "faultkit";
import { createExpressErrorHandler, createNotFoundHandler, asyncHandler } from "faultkit/express";

const app = express();
app.use(express.json());

app.get("/users/:id", asyncHandler(async (req, res) => {
  const user = await users.find(req.params.id);
  if (!user) throw new NotFoundError(`User ${req.params.id} not found`);
  res.json({ success: true, data: user });
}));

app.use(createNotFoundHandler());      // unmatched routes become a JSON 404
app.use(createExpressErrorHandler());  // always last
```

`createExpressErrorHandler(options?)` options, all optional:

| Option | Default | Use it to |
|---|---|---|
| `logger` | built-in Pino logger | Pass your own Pino, Winston, Bunyan or `console`. `false` turns logging off |
| `loggerStyle` | `"auto"` | Force `"object-first"` (Pino, Bunyan) or `"message-first"` (console, Winston) |
| `includeStackInLog` | `NODE_ENV !== "production"` | Include stack traces in logs. Never sent to clients |
| `isProduction` | `NODE_ENV === "production"` | Force masking on or off |
| `genericServerErrorMessage` | "An unexpected error occurred. Please try again later." | Text clients see for masked 5xx errors |
| `errorCoercer` | none | Map other library errors to faultkit classes (sync only) |
| `includeRequestId` | `true` | Put the request ID in logs, the body and the response header |
| `requestIdHeader` | `"x-request-id"` | Header read for the ID and echoed in the response |
| `getRequestId` | `req.id`, `req.requestId`, `req.correlationId`, then headers | Read the ID from somewhere else |
| `generateRequestId` | `false` | `true` creates a UUID when the request has none, or pass a function |
| `onError` | none | Report to Sentry or metrics: `(appError, req, originalError) => void`. Errors it throws are ignored |

`createNotFoundHandler({ message })` accepts a string or `(req) => string`.

Production-ready example:

```ts
app.use(createExpressErrorHandler({
  generateRequestId: true,
  onError: (error, req, original) => {
    if (!error.isOperational) Sentry.captureException(original);
  },
}));
```

## Other frameworks and transports

Outside Express, use `toHttpResponse(err, options?)`. It never throws, and returns `{ statusCode, body, error }`: send `statusCode` and `body`, and log `error` (the normalized `AppError`). Options: `requestId`, `isProduction`, `genericServerErrorMessage`, `errorCoercer`.

**Fastify**

```ts
import { toHttpResponse } from "faultkit";

app.setErrorHandler((err, request, reply) => {
  const { statusCode, body, error } = toHttpResponse(err, { requestId: request.id });
  request.log[error.isOperational ? "warn" : "error"]({ err: error }, error.message);
  reply.status(statusCode).send(body);
});
```

**Hono**

```ts
app.onError((err, c) => {
  const { statusCode, body } = toHttpResponse(err, { requestId: c.req.header("x-request-id") });
  return c.json(body, statusCode as any);
});
```

**Next.js route handler (App Router), Bun, Workers: any `(Request) => Response`**

```ts
import { withFaultkit } from "faultkit";

export const GET = withFaultkit(async (req: Request) => {
  return Response.json({ success: true, data: await loadData() });
});
```

`withFaultkit(handler, options?)` catches any throw, logs it, and returns the JSON contract. It reads `x-request-id` (or `x-correlation-id`), generates a UUID when missing, and sends it back in the `x-request-id` header. Options: `isProduction`, `genericServerErrorMessage`, `errorCoercer`, `logger` (Pino style, or `false`), `onError`.

**AWS Lambda**

```ts
export const handler = async (event, context) => {
  try {
    return { statusCode: 200, body: JSON.stringify({ success: true, data: await run(event) }) };
  } catch (err) {
    const { statusCode, body, error } = toHttpResponse(err, { requestId: context.awsRequestId });
    logger.error({ err: error }, "Lambda failed");
    return { statusCode, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  }
};
```

**Socket.io, queues and anything without a status code:** use `toErrorResponse(err, options?)` (alias `formatError`). It returns only the body.

```ts
socket.on("order:create", async (data, ack) => {
  try {
    ack({ success: true, data: await createOrder(data) });
  } catch (err) {
    ack(toErrorResponse(err, { requestId: data.requestId }));
  }
});
```

## Third-party errors are mapped for you

The Express handler, `toHttpResponse` and `toErrorResponse` all run `coerceToAppError`, so you can let these errors bubble up:

| Thrown error | Becomes | `details` |
|---|---|---|
| `ZodError` (v3, v4) | `ValidationError` 400 | `{ "address.zip": ["Required"] }` (path joined with dots, `_root` for top level) |
| Joi `ValidationError` | `ValidationError` 400 | same field map |
| Mongoose `ValidationError` | `ValidationError` 400 | `{ field: ["message"] }` |
| Mongoose `CastError` | `BadRequestError` 400 | `{ path, value }` |
| Mongoose `DocumentNotFoundError` | `NotFoundError` 404 | |
| MongoDB duplicate key (11000) | `ConflictError` 409 | the duplicated key values |
| Prisma `P2002` unique constraint | `ConflictError` 409 | `{ fields }` |
| Prisma `P2025` record not found | `NotFoundError` 404 | |
| Prisma `P2003` foreign key | `ConflictError` 409 | `{ field }` |
| Prisma `P2000` value too long | `BadRequestError` 400 | `{ field }` |
| Postgres `22P02` invalid input (bad uuid) | `BadRequestError` 400 | |
| Postgres `23505` unique, `23503` foreign key | `ConflictError` 409 | |
| Supabase `PGRST116` no rows | `NotFoundError` 404 | |
| `SyntaxError` from `JSON.parse` / `req.json()` | `BadRequestError` 400 | |
| Error with a 4xx `status` or `statusCode` and `expose: true` (http-errors, body-parser, Koa), Fastify `FST_*`, Hono `HTTPException`, or a plain object | that status, code from `errorCodeFromStatus` | |
| Any other Error with a 4xx `status` (OpenAI, Gemini and other SDK errors) | `BadGatewayError` 502, non-operational | |
| Error with a 5xx `status` | that status, non-operational unless `expose: true` | |
| Anything else, including thrown strings | `InternalServerError` 500 | |

So do not hand-write `try/catch` around Prisma or Zod just to translate errors. Only catch when you want a different message or class.

For other libraries, add an `errorCoercer`. Return an `AppError` to use it, or `undefined` to fall through to the default mapping:

```ts
createExpressErrorHandler({
  errorCoercer: (err: any) => {
    if (err?.type === "StripeCardError") return new UnprocessableEntityError("The card was declined.", { decline: err.code });
  },
});
```

## Custom domain errors

Extend `AppError` when no built-in class fits. Constructor: `(message, statusCode, errorCode, details?, isOperational = true, options?)`.

```ts
import { AppError, type AppErrorOptions } from "faultkit";

export class InsufficientBalanceError extends AppError {
  constructor(available: number, required: number, options?: AppErrorOptions) {
    super("Not enough balance for this payment.", 422, "INSUFFICIENT_BALANCE", { available, required }, true, options);
  }
}
```

- Use `UPPER_SNAKE_CASE` codes and keep them stable: clients depend on them.
- Pass `isOperational: false` only for errors whose message must stay hidden in production.
- `instanceof AppError` works across duplicate copies of faultkit (CJS and ESM in one process).

## Logging

```ts
import { logger, createLogger } from "faultkit";      // or from "faultkit/logger"

logger.info({ orderId }, "Order created");
logger.error({ err }, "Payment capture failed");      // always pass the error as { err }

const log = createLogger({ service: "payments-api", level: "debug" });
const reqLog = log.child({ requestId });              // every line carries the request ID
```

`createLogger(options?)` options:

| Option | Default | Notes |
|---|---|---|
| `service` | `SERVICE_NAME` env or `"api"` | Added to every line, for filtering in Loki or Datadog |
| `level` | `LOG_LEVEL` env or `"info"` | An invalid level falls back to `info` instead of crashing |
| `redact` | `DEFAULT_REDACT_KEYS` | Passwords, tokens, cookies, API keys and auth headers are already redacted. Spread the default list when adding keys: `[...DEFAULT_REDACT_KEYS, "ssn"]` |
| `base` | `{ pid, hostname }` | Extra fields on every line. `null` keeps only `service` |
| `includeStackInLog` | `true` | Serialize stack traces |
| `destination` | stdout | Any Pino destination stream |
| `pinoOptions` | none | Raw Pino options for anything else |

Output is JSON with ISO timestamps, ready for Grafana Loki, Datadog or CloudWatch. Do not add `pino-pretty` in production.

## Production masking

| | 4xx (operational) | 5xx (non-operational), production | 5xx, development |
|---|---|---|---|
| `message` to client | Original | `genericServerErrorMessage` | Original |
| `details` to client | Sanitized `details` | `null` | Sanitized `details` |
| Stack trace to client | Never | Never | Never |
| Log level | `warn` | `error` | `error` |

So write 5xx messages for developers and 4xx messages for end users.

## Client side

Clients can rely on the contract for every failure:

- Show `error.message` to the user.
- On `VALIDATION_ERROR`, map `error.details` (field to messages) onto form fields.
- On `TOKEN_EXPIRED`, refresh the session. On `UNAUTHORIZED` or `TOKEN_INVALID`, send the user to sign in.
- Show `requestId` as a support reference, so the backend log line can be found.

## Testing

Assert on the contract, not on the message text:

```ts
import request from "supertest";
import { ErrorCode } from "faultkit";

const res = await request(app).get("/users/does-not-exist");
expect(res.status).toBe(404);
expect(res.body).toMatchObject({ success: false, error: { code: ErrorCode.NOT_FOUND } });
```

In unit tests, assert the class: `await expect(getUser("x")).rejects.toBeInstanceOf(NotFoundError)`.

## Refactoring existing code

When you migrate a codebase to faultkit:

1. Replace `res.status(404).json({ message })` style responses with `throw new NotFoundError(message)`.
2. Delete hand-written error middleware and per-route `catch` blocks that only format a response. Mount `createExpressErrorHandler()` once.
3. Remove translation code for Zod, Joi, Mongoose and Prisma errors. faultkit maps them.
4. Replace `console.error(err)` with `logger.error({ err }, "context")`.
5. Search the frontend for checks on old error shapes and switch them to `error.code`.

## Not for

- GraphQL responses (`errors: [...]` per the GraphQL spec). You can still throw faultkit errors in resolvers and map them in `formatError`.
- gRPC status codes.
- Frontend code, except reading the contract above.

## Reference

- Root `"faultkit"`: all error classes, `AppError`, `ErrorCode`, `toHttpResponse`, `toErrorResponse`, `formatError`, `coerceToAppError`, `errorCodeFromStatus`, `toErrorStatus`, `sanitizeDetails`, `normalizeRequestId`, `logger`, `createLogger`, `createAppErrorSerializer`, `DEFAULT_REDACT_KEYS`, and the types `ErrorResponse`, `ErrorPayload`, `ErrorCoercer`, `ErrorCodeValue`, `FormatErrorOptions`, `HttpErrorResponse`, `AppErrorOptions`, `FaultKitLoggerOptions`.
- `"faultkit/express"`: `createExpressErrorHandler`, `createNotFoundHandler`, `asyncHandler`.
- `"faultkit/logger"`: the logger exports on their own.
- CLI: `npx faultkit info` prints the contract and exports. `npx faultkit init` installs this skill for Claude Code, Codex and Antigravity.

This skill matches faultkit v2.0.0. Run `npx faultkit init --force` after upgrading to refresh it.

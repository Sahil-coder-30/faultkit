# PROJECT_CONTEXT.md — faultkit handoff document

> **Purpose.** This file is a lossless handoff for a new engineer or AI agent with zero prior memory of faultkit. Read it top to bottom once, then use it as a reference.
>
> **Written:** 2026-12-21, from: the full repository at commit `8db51c3` (`main`), every commit message since `22ef8b1`, the local-only `docs/DECISION_LOG.md` (kept out of git, copied into this file in full meaning), `CHANGELOG.md`, `README.md`, `skills/faultkit/SKILL.md`, the published npm registry metadata, the project's prior conversation thread (2026-11-30, a learning walkthrough of the codebase), and the published learning guide "FaultKit Field Guide" (claude.ai artifact `4FMDtmFkfLLan45THUJZ9h`).
>
> **Verified on 2026-12-21** (Node v22.23.5, npm 10.9.9): `npm ci`, `npm run typecheck`, `npm run build`, `npm run test:types`, `npm test` and `npm run test:adversarial` all pass. Counts: unit 40, CLI 39, e2e runner 310, fixes 127, adversarial 568 (21 suites run by the runner). `npm pack --dry-run`: 73 files, 80.9 kB packed, 424.8 kB unpacked.
>
> **Status tags used everywhere:** `[IMPLEMENTED]`, `[IN PROGRESS]`, `[PLANNED]`, `[PROPOSED/UNDECIDED]`, `[SCRAPPED]`.

---

## Table of contents

1. [Executive Summary & Project Vision](#1-executive-summary--project-vision)
2. [Complete Feature & Capability Inventory](#2-complete-feature--capability-inventory)
3. [Architectural & Product Decision Log (ADR Style)](#3-architectural--product-decision-log-adr-style)
4. [System Architecture & Technical Stack](#4-system-architecture--technical-stack)
5. [Design System, UX & Aesthetic Guidelines](#5-design-system-ux--aesthetic-guidelines)
6. [Discussion Archive, Pivots & Nuanced Context](#6-discussion-archive-pivots--nuanced-context)
7. [Known Issues, Bugs, Gotchas & Tech Debt](#7-known-issues-bugs-gotchas--tech-debt)
8. [Plans, Roadmap & Exact Current State](#8-plans-roadmap--exact-current-state)
9. [Working Rules, Conventions & Glossary](#9-working-rules-conventions--glossary)
10. [Completeness Audit](#10-completeness-audit)

---

## 1. Executive Summary & Project Vision

### 1.1 What faultkit is

`faultkit` is a public, MIT-licensed npm package (current version **2.0.0**, `latest` dist-tag) for Node.js and TypeScript backends. It provides:

1. **One JSON error contract** for every error response: `{ success: false, error: { code, message, details, requestId? }, requestId? }`.
2. **Typed error classes** (an abstract `AppError` plus 21 concrete subclasses) that domain code throws without importing any HTTP framework.
3. **A coercion engine** (`coerceToAppError`) that turns *anything* thrown (strings, `null`, native errors, Zod, Joi, Mongoose, MongoDB, Prisma, Postgres/Supabase, `http-errors`, Fastify, Hono, AI SDK errors, hostile proxies) into an `AppError` with the right HTTP status.
4. **Production masking**: non-operational (5xx / unknown) errors show a generic message and `details: null` to clients; full detail goes to logs.
5. **A pre-configured Pino logger** with ISO timestamps, secret redaction (206 generated redaction paths), an `AppError`-aware serializer, and crash-proof log methods. Output is single-line JSON aimed at Grafana Loki, Datadog or CloudWatch.
6. **Adapters**: Express middleware (`faultkit/express`), a fetch-style wrapper `withFaultkit` (Next.js App Router, Bun, Cloudflare Workers, Deno, Hono), and framework-agnostic helpers (`toHttpResponse`, `toErrorResponse`) for Fastify, Koa, Lambda, Socket.io, message queues.
7. **A CLI** (`npx faultkit init`) that installs an "agent skill" (`SKILL.md`) into a consumer project so AI coding agents (Claude Code, Codex, Antigravity, Cursor, GitHub Copilot) use faultkit correctly.

- npm: https://www.npmjs.com/package/faultkit
- GitHub: https://github.com/Sahil-coder-30/faultkit (public, default branch `main`)
- Repo description on GitHub: "Typed errors, one JSON error contract, and safe structured logging (Pino) for Node.js and TypeScript. Express, Fastify, Lambda and more."
- `package.json` description: "Framework-agnostic, OpenAPI-compliant error handling and cloud-native structured logging (Pino/Loki) for TypeScript and Node.js backends."
- Owner / sole maintainer: Sahil Sharma (GitHub `Sahil-coder-30`). `CODEOWNERS`: `* @Sahil-coder-30`.

### 1.2 Core problem statement

From the README "Why faultkit": *"Most APIs end up with a different error shape in every route, stack traces leaking in production, and logs nobody can search."* The typical hand-written handler is:

```js
app.use((err, req, res, next) => {
  res.status(err.status || 500).json({ message: err.message });
});
```

Its hidden problems (as measured by running the built package in the 2026-11-30 walkthrough, `toHttpResponse` with `isProduction: true`):

| Thrown | Typical handler | faultkit |
|---|---|---|
| Gemini SDK error, `status: 401`, API key in message | 401 + key in message reaches client; frontend logs user out | **502 BAD_GATEWAY**, generic message, no leak |
| `TypeError: Cannot read properties of undefined` in production | 500 + internal message leaks | 500 `INTERNAL_SERVER_ERROR`, "An unexpected error occurred. Please try again later." |
| MongoDB duplicate key `code: 11000` | 500 (no status) | **409 CONFLICT**, field in `details` |
| `ZodError` | 500 + long JSON string message | **400 VALIDATION_ERROR**, `details: { email: ["Invalid email"] }` |
| Postgres `23505` | 500 + raw Postgres message with user's value | **409 CONFLICT**, generic message |
| Broken JSON body (Next.js `req.json()`) | 500 | **400 BAD_REQUEST** "Malformed JSON in request body." |
| `throw "boom"` | crash on `err.status` or undefined message | 500 safe response, never crashes |

### 1.3 Product thesis

- One package that solves the error handler *once*, with the hard edge cases already handled (third-party errors, hostile throws, request IDs, safe logging), so the same logic works in every framework and transport.
- Clients switch on `error.code`, never on message text.
- The error handler itself must never throw ("never-throw" guarantee). Every property read on an error goes through a safe reader.
- Safe by default: unknown third-party statuses are distrusted (allow list, not deny list); secrets are redacted; raw DB messages are not forwarded.
- "Agent-native": the package ships its own instructions for AI coding agents (keywords in `package.json` include `agent-native`, `agent-skills`, `ai-ready`).

The 30-second pitch the owner memorises (from the learning guide, Hinglish original, English meaning): *"FaultKit is an npm package that turns every error in a Node/TypeScript backend into one JSON shape, hides internal details in production, maps errors from libraries like Prisma/Mongoose/Zod/Postgres to the correct HTTP status, and ships a safe Pino logger that redacts secrets. It has ready Express middleware and helpers for Fastify, Next.js, Lambda, Socket.io and queues."*

### 1.4 Target audience / users

- Backend developers using Express (most common), Fastify, Hono, Koa, Next.js API routes (App Router), AWS Lambda, Bun, Cloudflare Workers, Socket.io servers, and queue workers (RabbitMQ, BullMQ, Kafka).
- Teams that run multiple services (`keywords`: `monorepo`, `microservices`) and want correlated request IDs across them.
- Backends that call AI/LLM providers (dedicated AI error classes; the 502 rule was born from a Gemini/NVIDIA integration).
- Frontend developers consuming the contract (Axios interceptor example in README).
- AI coding agents working inside consumer projects (via the shipped skill).

### 1.5 Primary goals

1. One stable, documented JSON error contract (treated as public API; changing it is a major version).
2. Correct HTTP status for every common library error without user code.
3. Never leak stack traces, internal messages of 5xx errors, secrets or raw DB messages to clients.
4. Never crash inside the error path (handler, formatter, logger, CLI).
5. Work identically across frameworks and transports.
6. Ship CJS + ESM + types that resolve under `moduleResolution` `node`, `node16`, `nodenext`, `bundler`.
7. Stay small: one runtime dependency (`pino`); Express is an optional peer; the CLI uses only Node built-ins.
8. Be honest in docs and messages (no claims the package does not fulfil).

### 1.6 Explicit non-goals

- **GraphQL responses** (`errors: [...]` per the GraphQL spec). Users may throw faultkit errors in resolvers and map them in GraphQL's `formatError`, but faultkit does not produce GraphQL error shapes. (SKILL.md "Not for".)
- **gRPC status codes.** (SKILL.md "Not for".)
- **Frontend code**, except reading the contract. (SKILL.md "Not for".)
- **Alerting / error reporting.** faultkit sends no alerts. It offers an `onError` hook for Sentry-like tools. The default message was changed in 2.0.0 precisely because it falsely claimed "Our team has been notified".
- **Detecting AI SDKs by name.** Rejected (deny list never ends). See ADR-024.
- **Async `errorCoercer`.** Coercers must be synchronous; a returned Promise is ignored with a one-time `FaultKitWarning`.
- **Setting `Retry-After` headers.** `RateLimitError` does not set `Retry-After`; the old skill's claim that it did was removed.
- **Pretty-printing logs in production.** SKILL.md: "Do not add `pino-pretty` in production."
- **Changing user source code from the CLI.** `npx faultkit init` only writes agent instruction files.

### 1.7 Hard constraints

| Constraint | Value / rule | Source |
|---|---|---|
| Node runtime support | `engines.node: ">=18.0.0"` | `package.json` |
| Node used by CI | 22.x, 24.x, 26.x | `.github/workflows/ci.yml` |
| Node used by publish job | 20.x | `.github/workflows/publish.yml` |
| Local dev Node | `22` | `.nvmrc` |
| Contributor Node | "Node.js 22 or newer" | `CONTRIBUTING.md` |
| Runtime dependencies | exactly one: `pino ^10.4.0` | `package.json` |
| Express | optional peer `>=4.0.0` (Express 4 and 5 supported) | `package.json` |
| CLI dependencies | none (Node `fs`, `path`, `readline` only) | `bin/faultkit.js`, ADR-022 |
| `fetch` response build | `new Response(JSON.stringify(...))`, not `Response.json()` | Node 18 compatibility, ADR-028 |
| Public API stability | JSON contract, exports, class signatures: breaking change → major version | `CONTRIBUTING.md` "Compatibility" |
| Never-throw | `coerceToAppError`, `toHttpResponse`, `toErrorResponse`, `sanitizeDetails`, logger calls, Express handler, `withFaultkit` | source comments + adversarial suites |
| Request ID safety | max 256 chars, pattern `^[A-Za-z0-9\-_.:;,=+/@~#]+$` | `src/sanitize.ts` |
| Memory safety | arrays/Sets max 1000 items; objects/Maps max 1000 keys; depth max 20 | `src/sanitize.ts` |
| CI timeout | 10 minutes per job | `ci.yml` |
| Budget / deadlines / compliance | Not yet discussed | — |

---

## 2. Complete Feature & Capability Inventory

Source line numbers below refer to the files as of commit `8db51c3`. Blank lines are counted.

### F-01 · JSON error contract `[IMPLEMENTED]`

- **Purpose & flow:** Every error response, from any adapter, has the same shape so one client interceptor handles everything.
- **Spec** (`src/types.ts`):

  ```ts
  interface ErrorPayload {
    code: ErrorCodeValue;      // machine-readable
    message: string;           // human-readable, safe to display
    details: unknown | null;   // JSON-safe structured context, or null
    requestId?: string;        // correlation ID, only when known
  }
  interface ErrorResponse {
    success: false;
    error: ErrorPayload;
    requestId?: string;        // mirrors error.requestId at top level
  }
  type ErrorCoercer = (err: unknown) => unknown;
  ```

- `requestId` appears in both places only when a valid ID is known; otherwise both keys are absent (not `undefined`, not `null`).
- Validation errors always use `details: { field: [messages] }` (dotted paths for nested fields, `_root` for path-less issues).
- **Linked:** `src/types.ts`, `src/format.ts`, `src/AppError.ts#toJSON`, every adapter.

### F-02 · `ErrorCode` const and code types `[IMPLEMENTED]`

- `ErrorCode` is a frozen-by-type `as const` object (not a TS `enum`). 28 codes:
  - 400: `BAD_REQUEST`, `VALIDATION_ERROR`
  - 401: `UNAUTHORIZED`, `TOKEN_EXPIRED`, `TOKEN_INVALID`
  - 402: `PAYMENT_REQUIRED`
  - 403: `FORBIDDEN`
  - 404: `NOT_FOUND`
  - 405: `METHOD_NOT_ALLOWED`
  - 408: `REQUEST_TIMEOUT`
  - 409: `CONFLICT`
  - 410: `GONE`
  - 413: `PAYLOAD_TOO_LARGE`
  - 415: `UNSUPPORTED_MEDIA_TYPE`
  - 422: `UNPROCESSABLE_ENTITY`
  - 429: `RATE_LIMIT_EXCEEDED`
  - 5xx / distributed: `INTERNAL_SERVER_ERROR`, `NOT_IMPLEMENTED`, `BAD_GATEWAY`, `SERVICE_UNAVAILABLE`, `GATEWAY_TIMEOUT`, `MESSAGE_PROCESSING_FAILED`
  - AI & LLM: `CONTEXT_WINDOW_EXCEEDED`, `MODEL_RATE_LIMIT`, `LLM_PROVIDER_DOWN`, `INSUFFICIENT_CREDITS`, `CONTENT_FILTERED`, `MODEL_NOT_FOUND`
- `StandardErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode]`.
- `ErrorCodeValue = StandardErrorCode | (string & {})` — accepts any custom string without a cast while keeping IDE autocompletion of the standard codes.
- **Linked:** `src/types.ts`.

### F-03 · `AppError` abstract base class `[IMPLEMENTED]`

- `export abstract class AppError extends Error` (`src/AppError.ts`).
- **Fields:** `readonly statusCode: number`, `readonly errorCode: ErrorCodeValue`, `readonly details: unknown | null` (an `undefined` argument is stored as `null`), `readonly isOperational: boolean`, `declare readonly cause?: unknown`.
- **Constructor:** `(message: string, statusCode: number, errorCode: ErrorCodeValue, details: unknown | null = null, isOperational = true, options?: AppErrorOptions)`, where `AppErrorOptions = { cause?: unknown }`.
  1. `super(message)`.
  2. `Object.setPrototypeOf(this, new.target.prototype)` — restores prototype chain when extending built-ins.
  3. `this.name = new.target.name` (e.g. `"NotFoundError"`).
  4. If `options` is an object and has `"cause"`, defines `cause` as a **non-enumerable**, writable, configurable property (like native `Error.cause`). Reading a hostile `options.cause` is wrapped in try/catch.
  5. Calls `Error.captureStackTrace(this, new.target)` only if it exists (V8-only API).
- **`static [Symbol.hasInstance](instance)`:** for subclasses (`this !== AppError`) uses normal prototype semantics; for `AppError` itself returns `instance[Symbol.for("faultkit.AppError")] === true`. Any throw (hostile proxy) returns `false`. The brand is defined on `AppError.prototype` as non-enumerable, non-writable, non-configurable `true`. Result: `x instanceof AppError` is true across duplicate copies (CJS + ESM, or two versions in a monorepo).
- **`toJSON(options?: AppErrorJSONOptions | string): ErrorResponse`:** raw serializer, **no production masking**. Only `toJSON({ requestId })` sets the request ID; a string argument is ignored (breaking change in 2.0.0, ADR-041). Reads `errorCode`, `message`, `details` through safe readers; details go through `sanitizeDetails`; unreadable details become `"[Unreadable]"` before sanitising.
- **`static format(err, options?)` / `static toResponse(err, options?)`:** call the formatter registered by `format.ts` (`AppError._registerFormatter(toErrorResponse)`), i.e. full coercion + masking. If `format.js` was never loaded, a zero-dependency fallback applies masking (non-AppError or production non-operational → generic message and `details: null`).
- `private static _formatter` and `public static _registerFormatter(fn)` (`@internal`) exist to avoid an ESM circular import between `AppError.ts` and `format.ts`.
- `DEFAULT_GENERIC_MESSAGE = "An unexpected error occurred. Please try again later."` (also defined in `format.ts` and `express.ts`).
- **Linked:** `src/AppError.ts`, `src/sanitize.ts`, `src/format.ts` (type-only import into AppError).

### F-04 · Concrete error classes (21) `[IMPLEMENTED]`

Signature for all: `new XxxError(message?, details?, options?)`, except `new ValidationError(details?, message?, options?)` (**details first**). `options = { cause?: unknown }`.

| Class | Status | Code | `isOperational` | Default message |
|---|---|---|---|---|
| `BadRequestError` | 400 | `BAD_REQUEST` | true | "The request could not be understood due to malformed syntax." |
| `ValidationError` | 400 | `VALIDATION_ERROR` | true | "Input validation failed. Please check the provided fields." |
| `UnauthorizedError` | 401 | `UNAUTHORIZED` | true | "Authentication is required to access this resource." |
| `TokenExpiredError` | 401 | `TOKEN_EXPIRED` | true | "Your session has expired. Please sign in again." |
| `TokenInvalidError` | 401 | `TOKEN_INVALID` | true | "The provided authentication token is invalid." |
| `ForbiddenError` | 403 | `FORBIDDEN` | true | "You do not have permission to perform this action." |
| `NotFoundError` | 404 | `NOT_FOUND` | true | "The requested resource could not be found." |
| `ConflictError` | 409 | `CONFLICT` | true | "A conflict occurred with the current state of the resource." |
| `UnprocessableEntityError` | 422 | `UNPROCESSABLE_ENTITY` | true | "The request was well-formed but contained semantic errors." |
| `RateLimitError` | 429 | `RATE_LIMIT_EXCEEDED` | true | "Too many requests. Please slow down and try again later." |
| `InternalServerError` | 500 | `INTERNAL_SERVER_ERROR` | false | "An unexpected internal server error occurred." |
| `MessageProcessingFailedError` | 500 | `MESSAGE_PROCESSING_FAILED` | false | "The message could not be processed." |
| `BadGatewayError` | 502 | `BAD_GATEWAY` | false | "An upstream service returned an invalid response." |
| `ServiceUnavailableError` | 503 | `SERVICE_UNAVAILABLE` | false | "The service is temporarily unavailable. Please try again shortly." |
| `GatewayTimeoutError` | 504 | `GATEWAY_TIMEOUT` | false | "An upstream service did not respond in time." |
| `ContextWindowExceededError` | 400 | `CONTEXT_WINDOW_EXCEEDED` | true | "The token context window limit for this model has been exceeded." |
| `ContentFilteredError` | 400 | `CONTENT_FILTERED` | true | "Request was blocked by safety filters or guardrails." |
| `InsufficientCreditsError` | 402 | `INSUFFICIENT_CREDITS` | true | "Insufficient AI credits or balance to complete this request." |
| `ModelNotFoundError` | 404 | `MODEL_NOT_FOUND` | true | "The specified AI model could not be found." |
| `ModelRateLimitError` | 429 | `MODEL_RATE_LIMIT` | true | "AI model rate limit exceeded. Please retry after backoff." |
| `LlmProviderDownError` | 503 | `LLM_PROVIDER_DOWN` | false | "The upstream AI provider is currently unreachable or experiencing an outage." |

- Rule: 4xx = operational (message + details sent to client, logged at `warn`); 5xx = non-operational (masked in production, logged at `error`).
- `RateLimitError` JSDoc tip: pass `{ retryAfterSeconds }` in `details`. It does **not** set a `Retry-After` header.
- Codes in `ErrorCode` without a dedicated class: `PAYMENT_REQUIRED`, `METHOD_NOT_ALLOWED`, `REQUEST_TIMEOUT`, `GONE`, `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE`, `NOT_IMPLEMENTED` (reachable through coercion of status codes or custom subclasses).
- Custom domain errors: `class PaymentDeclinedError extends AppError { constructor(details = null, options?) { super("The payment was declined.", 402, "PAYMENT_DECLINED", details, true, options); } }` (README / `examples/03-domain-custom-errors/customErrors.ts`).
- Private (not exported) `CoercedError extends AppError` in `coerce.ts` carries third-party statuses/codes and an optional custom `name`.
- **Linked:** `src/errors.ts`, `src/index.ts`.

### F-05 · Coercion engine `coerceToAppError(err, customCoercer?)` `[IMPLEMENTED]`

- **Purpose:** turn any thrown value into an `AppError`. Public wrapper catches everything and returns `new InternalServerError("An unexpected error occurred.")` on internal failure. **Never throws.**
- **Decision ladder** (first match wins; `src/coerce.ts` function `coerce` and `coerceObject`):

| Step | Condition | Result |
|---|---|---|
| 0 | `customCoercer` is a function | Call it. If it returns a thenable: attach a no-op rejection handler, emit `process.emitWarning("faultkit: errorCoercer returned a Promise. Coercers must be synchronous; the result was ignored.", "FaultKitWarning")` once per process, ignore it. If it returns something other than `undefined`/`null`/the same `err`, that value replaces `err`. A throwing coercer is ignored. |
| 1 | `err instanceof AppError` (brand check) | If it is this copy's own instance (`AppError.prototype.isPrototypeOf(err)`) → `normalizeAppError`; else (foreign/branded) → `coerceObject` path that reads each field once. |
| 1a | `normalizeAppError` | Integer status 400–599 → returned unchanged. Finite non-integer number in range (e.g. 404.5) → floored in place (if not frozen). NaN, Infinity, strings, out of range → new `InternalServerError(message, details)` with original stack/cause. |
| 2a | object has non-empty string `errorCode` **and** a valid status (`statusCode`, falling back to `status`) | `CoercedError(message ?? ("Bad Request" or 5xx default), status, foreignCode, details, isOperational ?? status < 500, name)` |
| 2b | `name === "ZodError"` and `issues` is an array | `ValidationError(issuesToFieldErrors(issues))` |
| 2c | `name === "ValidationError"` and (`isJoi === true` or `details` is an array), `details` array | `ValidationError(issuesToFieldErrors(details), message ?? "Validation failed")` |
| 2d | `name === "ValidationError"` and `errors` is an object (Mongoose) | `ValidationError({ field: [errors[field].message ?? "Validation failed on '<field>'"] }, message ?? "Validation failed")` |
| 2e | `code` is `11000`, `"11000"`, `11001` or `"11001"` (MongoDB duplicate key) | `ConflictError("Duplicate key error: A record with this <fields> already exists.", keyValue ?? keyPattern ?? null)` — field names joined by `", "`, fallback `"record"` |
| 2f | `name === "CastError"` (Mongoose) | `BadRequestError("Invalid format for '<path>'.", { path, value })` (path fallback `"identifier"`) |
| 2g | `name === "DocumentNotFoundError"` (Mongoose) | `NotFoundError("The requested document could not be found.")` |
| 2h | `code` matches `/^P\d{4}$/` and (`name === "PrismaClientKnownRequestError"` or `clientVersion` present) | `P2002` → `ConflictError("Duplicate key error: A record with this <fields> already exists.", { fields })`; `P2025` → `NotFoundError("The requested record could not be found.")`; `P2003` → `ConflictError("The operation violates a related-record (foreign key) constraint.", { field })`; `P2000` → `BadRequestError("The provided value is too long for the field.", { field: column })`; other P-codes fall through |
| 2i | `name === "SyntaxError"` and message matches `/JSON/` | `BadRequestError("Malformed JSON in request body.")` (code comment: `shortcut:` — a server-side `JSON.parse` failure also becomes 400) |
| 2j | `code` is an **own** key of `PG_ERRORS` and `isPostgresError` (`name` is `PostgrestError` or `DatabaseError`, or object has `severity` (pg) or `hint` (PostgREST)) | `22P02` → `BadRequestError("Invalid input format.")`; `23505` → `ConflictError("A record with this value already exists.")`; `23503` → `ConflictError("The operation violates a related-record (foreign key) constraint.")`; `PGRST116` → `NotFoundError("The requested record could not be found.")` |
| 2k-untrusted | valid status < 500 and **not** `isTrustedStatus` | `BadGatewayError()` (502, non-operational, default message) |
| 2k-trusted | any valid status | `CoercedError(message ?? fallback, status, errorCodeFromStatus(status), details ?? null, expose (if boolean) ?? status < 500, name ?? "BadRequestError"/"InternalServerError")` |
| 2l | any other object | `InternalServerError(message ?? "An unexpected internal server error occurred.")` |
| 3 | primitive (string, number, boolean, `null`, `undefined`, symbol, bigint) | `InternalServerError(non-empty string ?? "An unknown error occurred.")` |

- **`isTrustedStatus(obj, name, code)`:** `expose` is a boolean (http-errors, body-parser, csurf, Koa) → trusted; `name === "HTTPException"` (Hono) → trusted; `code` starts with `"FST_"` (Fastify) → trusted; otherwise trusted only if the object is **not** an `Error` (neither `instanceof Error` nor `util.types.isNativeError`, which catches cross-realm errors from `vm`/iframes). Plain objects like `{ status: 404 }` are trusted because "nobody throws a literal by accident".
- **Status reading:** `toErrorStatus(statusCode) ?? toErrorStatus(status)` — so an invalid `statusCode` falls back to `status`.
- **Origin preservation (`adoptOrigin`):** every coerced error gets the original `stack` (non-enumerable) and `cause` (non-enumerable, unless the cause is the error itself), so logs point at the real throw site. Frozen targets are tolerated.
- **Field maps:** built with `setOwn`/`pushOwn` so keys like `__proto__`, `toString`, `constructor` become plain data.
- **Linked:** `src/coerce.ts`, `src/errors.ts`, `src/sanitize.ts` (`setOwn`), `node:util` (`types.isNativeError`).

### F-06 · Status helpers `errorCodeFromStatus`, `toErrorStatus` `[IMPLEMENTED]`

- `errorCodeFromStatus(status)`: lookup `400→BAD_REQUEST, 401→UNAUTHORIZED, 402→PAYMENT_REQUIRED, 403→FORBIDDEN, 404→NOT_FOUND, 405→METHOD_NOT_ALLOWED, 408→REQUEST_TIMEOUT, 409→CONFLICT, 410→GONE, 413→PAYLOAD_TOO_LARGE, 415→UNSUPPORTED_MEDIA_TYPE, 422→UNPROCESSABLE_ENTITY, 429→RATE_LIMIT_EXCEEDED, 500→INTERNAL_SERVER_ERROR, 501→NOT_IMPLEMENTED, 502→BAD_GATEWAY, 503→SERVICE_UNAVAILABLE, 504→GATEWAY_TIMEOUT`. Unknown 4xx → `BAD_REQUEST`; everything else → `INTERNAL_SERVER_ERROR`.
- `toErrorStatus(raw)`: accepts numbers and strings matching `/^\s*\d{3}\s*$/`; must be finite; floors; returns 400–599 or `undefined`.

### F-07 · Formatting `toHttpResponse`, `toErrorResponse`, `formatError` `[IMPLEMENTED]`

- `toHttpResponse(err, options?: FormatErrorOptions | null): HttpErrorResponse` returns `{ statusCode, body, error }` (`error` is the normalized `AppError`, for logging only — "Never send this to the client").
  1. `coerceToAppError(err, opts.errorCoercer)`.
  2. `genericMessage` = non-empty `opts.genericServerErrorMessage` or default.
  3. `requestId = normalizeRequestId(opts.requestId)`.
  4. `statusCode = safeHttpStatus(appError.statusCode)` (finite, floored, 400–599, else 500).
  5. `buildBody(...)`; if that throws, status 500 and a hardcoded `INTERNAL_SERVER_ERROR` body.
- `toErrorResponse(err, options?)` = `toHttpResponse(...).body`. `formatError` is an alias.
- `FormatErrorOptions`: `isProduction?: boolean` (default `process.env.NODE_ENV === "production"`, evaluated per call), `genericServerErrorMessage?: string`, `requestId?: string | number`, `errorCoercer?: ErrorCoercer`.
- **Linked:** `src/format.ts`.

### F-08 · Production masking `[IMPLEMENTED]`

- Rule in `buildBody`: `shouldMask = isProduction && !isOperational` (where `isOperational` must be exactly `true` to count as operational).
- Masked: `message = genericServerErrorMessage`, `details = null`. Not masked: original message (non-strings are `String()`-ed), `sanitizeDetails(details)`.
- `code` is the error's `errorCode` if it is a string, else `"INTERNAL_SERVER_ERROR"`. Custom string codes are kept verbatim.
- Stack traces are never in any response body, in any mode.
- In development (`isProduction: false`) 5xx messages and details are shown (changed in 1.2.0 so dev Express responses include 500 `details`).

| | Operational (4xx) | Non-operational (5xx, unknown) |
|---|---|---|
| message to client (prod) | original | `genericServerErrorMessage` |
| details to client (prod) | sanitized details | `null` |
| stack to client | never | never |
| server log | `warn`, full error | `error`, full error with stack and cause |

### F-09 · `sanitizeDetails(value)` `[IMPLEMENTED]`

Turns any value into a JSON-safe structure. Never throws (top-level failure → `"[Unserializable Details]"`). Rules:

- `null`/`undefined` at top level → `null`.
- strings, booleans as is; numbers: finite as is, otherwise `null`; `bigint` → string; functions, symbols, `undefined` dropped from objects and `null` inside arrays (JSON.stringify rules).
- Real circular references → `"[Circular]"` (ancestor `Set`, removed in `finally`, so a shared non-circular object appearing twice is serialized both times).
- Depth ≥ 20 → `"[Max Depth Exceeded]"`.
- `Error` → `{ name, message }` only (never the stack).
- `ArrayBuffer.isView` (Buffers, typed arrays) → `"[Binary: N bytes]"`.
- Objects with a `toJSON` function (Date, Decimal, ObjectId…) → `toJSON("")` then recurse; throwing `toJSON` or `toJSON` returning itself → `"[Unserializable]"`.
- Arrays: first 1000 items, then `"[N more items]"`.
- `Map` → plain object (keys `String()`-ed), max 1000 entries then key `"[truncated]"` with `"N more entries"`.
- `Set` → array, max 1000 items then `"[N more items]"`.
- Plain objects: `Object.keys`, max 1000 keys then key `"[truncated]"` with `"N more keys"`. All keys set via `setOwn`.
- Throwing getters → `"[Unreadable]"`. Any other failure inside an object → `"[Unserializable]"`.
- Constants: `MAX_DEPTH = 20`, `MAX_ARRAY_ITEMS = 1000`, `MAX_OBJECT_KEYS = 1000`.

### F-10 · `normalizeRequestId(value)` `[IMPLEMENTED]`

- Strings are trimmed; finite numbers become strings (supports `pino-http`'s numeric `req.id`); anything else → `undefined`.
- Rejected (not truncated) if empty or longer than `MAX_REQUEST_ID_LENGTH = 256`, or not matching `/^[A-Za-z0-9\-_.:;,=+/@~#]+$/` (covers UUID, ULID, nanoid, base64, W3C `traceparent`, AWS `X-Amzn-Trace-Id`; blocks whitespace, quotes, angle brackets, control characters / CRLF).

### F-11 · Express error handler `createExpressErrorHandler(options?)` `[IMPLEMENTED]`

- Import from `"faultkit/express"` only. Must be the **last** middleware. Returns a 4-argument `(err, req, res, next)` function named `globalErrorHandler` (Express identifies error middleware by `fn.length === 4`).
- **Options (`ErrorHandlerOptions`):**

| Option | Default | Behaviour |
|---|---|---|
| `logger` | built-in Pino `logger` | Any object with `warn` and `error`. `false` disables logging. `null`/`undefined` → default logger (1.2.0 fixed `logger: null` crash). |
| `loggerStyle` | `"auto"` | `"object-first"` → `fn(payload, message)` (Pino, Bunyan); `"message-first"` → `fn(message, payload)` (console, Winston). Auto: has `transports` **and** `format` → Winston/message-first; else has `child()` → object-first; else message-first. |
| `includeStackInLog` | `process.env.NODE_ENV !== "production"` (read once, at factory time) | When false, the logged `err` is a plain object without `stack` (`type, name, message, statusCode, errorCode, isOperational, details?`). |
| `isProduction` | `NODE_ENV === "production"` checked **per request** | Masking switch. |
| `genericServerErrorMessage` | "An unexpected error occurred. Please try again later." | Text for masked errors. |
| `errorCoercer` | none | Sync hook, runs first. |
| `includeRequestId` | `true` | Read an ID and add it to logs, body and response header. |
| `requestIdHeader` | `"x-request-id"` (trimmed; blank → default) | Header read (lower-cased) and echoed. `x-correlation-id` is always also read. |
| `getRequestId` | none | `(req) => string \| number \| undefined`; throwing ignored. |
| `generateRequestId` | `false` | `true` → `crypto.randomUUID()`; function → custom; result normalized; throwing ignored. |
| `onError` | none | `(appError, req, originalError) => void`, called once per error after logging; wrapped in `Promise.resolve(...).catch(() => undefined)` and try/catch. |

- **Per-request flow:**
  1. Request ID: `getRequestId(req)` → `req.id` → `req.requestId` → `req.correlationId` → header `requestIdHeader` (first element if array) → `x-correlation-id` → generated (if enabled). Each candidate goes through `normalizeRequestId`.
  2. `toHttpResponse(err, { errorCoercer, genericServerErrorMessage, isProduction, requestId })`.
  3. Build log payload: `err` (full AppError, or stack-less object), `statusCode`, `errorCode`, `isOperational`, `details` (sanitized), `path` (`originalUrl` or `url` **without query string**), `method`, `requestId?`, `stack?`, `headersSent: true?`. Message: `` `[AppError] ${name}: ${message}` ``.
  4. Level: `error` if non-operational, status ≥ 500, or headers already sent; otherwise `warn`. Logger failures are caught and reported with `console.error("[FaultKit] Logger invocation failed:", loggingErr)`.
  5. `onError` hook.
  6. If `res.headersSent` or `res.writableEnded` (or no `res`): `next(err)` so Express closes the connection; return.
  7. Set response header `requestIdHeader: requestId` (try/catch).
  8. `res.status(statusCode).json(body)`; on failure retry with a minimal body without details and requestId; on second failure `next(appError)`.
- **Linked:** `src/express.ts`, `src/format.ts`, `src/logger.ts`, `src/sanitize.ts`, `node:crypto`, `express` types only (type import).

### F-12 · `createNotFoundHandler(options?)` `[IMPLEMENTED]`

- Mount after all routes and before the error handler. Calls `next(new NotFoundError(message))`.
- `options.message`: string or `(req) => string`; throwing or empty → default `` `Route ${method ?? "GET"} ${path ?? "/"} not found.` `` (path without query string).

### F-13 · `asyncHandler(fn)` `[IMPLEMENTED]`

- Wraps a route so a rejected promise or a sync throw reaches `next(err)`. Needed in Express 4; harmless in Express 5.
- A thrown falsy value (`null`, `false`, `0`, `""`), `"route"` or `"router"` is wrapped as `new Error("Route handler threw <String(value)>")` because Express treats `next(falsy)` as "no error" and `next("route" | "router")` as "skip route" (which used to send 200 silently).

### F-14 · `withFaultkit(handler, options?)` for fetch-style handlers `[IMPLEMENTED]`

- Exported from root `"faultkit"`. For `(req: Request, ...args) => Response | Promise<Response>` handlers: Next.js App Router, Bun, Deno, Cloudflare Workers, Hono.
- `WithFaultkitOptions` = `FormatErrorOptions` without `requestId`, plus `logger?: { warn, error } | false | null` (default built-in) and `onError?: (error, req, originalError) => void`. `null` options accepted.
- On throw: read `req.method`; request ID = `normalizeRequestId(x-request-id) ?? normalizeRequestId(x-correlation-id) ?? randomUUID()` (**always** generates when missing, unlike Express's default); `toHttpResponse`; log at `error` (status ≥ 500 or non-operational) or `warn`, payload `{ err, statusCode, requestId, method }`, message `[AppError] <name>: <message>` — logging in its own try; `onError` in its own try with `Promise.resolve(...).catch`; return `new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-request-id": requestId } })`.
- Hostile or missing `req` is tolerated (still logs).
- **Linked:** `src/fetch.ts`, `node:crypto`, `src/logger.ts`, `src/format.ts`.

### F-15 · Logger: `logger`, `createLogger`, `createAppErrorSerializer`, `DEFAULT_REDACT_KEYS` `[IMPLEMENTED]`

- Importable from `"faultkit"` and `"faultkit/logger"`.
- `logger` is a singleton created at module load (`createLogger()`), so `import "faultkit"` instantiates Pino.
- `createLogger(options?, destination?)`; `FaultKitLoggerOptions`:

| Option | Default | Notes |
|---|---|---|
| `service` | `process.env.SERVICE_NAME` or `"api"` | added to every line |
| `level` | `options.level ?? pinoOptions.level ?? process.env.LOG_LEVEL`, resolved | trimmed, lower-cased; unknown → `"info"` (or first custom level if `useOnlyCustomLevels`) with `FaultKitWarning` |
| `redact` | `DEFAULT_REDACT_KEYS` | censor `"[REDACTED]"`; non-array → defaults |
| `base` | `{ pid, hostname, service, ...base }` | `null` → `{ service }` only |
| `includeStackInLog` | `true` | serializer drops `stack` when false |
| `pinoOptions` | `{}` | spread over defaults, but `level`, `serializers` (faultkit `err`/`error` first, user's merged after) and `hooks.logMethod` (always faultkit's safe wrapper around the user's hook) are always applied |
| `destination` | stdout | second positional argument wins over `options.destination` |

- Timestamp: `pino.stdTimeFunctions.isoTime` (ISO-8601).
- **Redaction:** `SECRET_KEYS` = `authorization, Authorization, cookie, Cookie, set-cookie, Set-Cookie, x-api-key, X-Api-Key, password, Password, PASSWORD, passwd, token, Token, TOKEN, accessToken, access_token, refreshToken, refresh_token, idToken, id_token, secret, Secret, SECRET, clientSecret, client_secret, apiKey, ApiKey, APIKey, api_key, API_KEY, privateKey, private_key, creditCard, credit_card` × `REDACT_PREFIXES = ["", "*.", "*[*].", "*.*.", "*.*.*.", "*.*.*.*."]`. Keys with `-` use bracket syntax (`*["set-cookie"]`) and cannot appear at the top level (no prefix). Total: 206 paths.
- **Serializer** (`createAppErrorSerializer(includeStack | { includeStack })`): non-object → `{ raw: err }`; otherwise `pino.stdSerializers.err` (fallback: manual `type`, `message`, `stack`, sanitized `cause` for frozen/hostile errors) + `statusCode` (number), `errorCode` (string), `isOperational` (boolean), sanitized `details`, `isAppError` (`instanceof AppError` or string `errorCode`). Registered for both `err` and `error` keys.
- **Crash-proofing:** pino `hooks.logMethod` wrapper (`createSafeLogMethod`) catches serialization failures and logs `{ logSerializationError: reason }` with the first string argument (or `"[Unserializable Log Entry]"`). It applies to every level, every child, and survives `logger.level` changes. `child()` is wrapped on the root (`wrapSafeChild`): on failure, bindings are sanitized key by key and retried; on second failure the parent is returned.
- **Public types are self-contained** (2026-11-28): `Logger`, `LogFn`, `LogLevel` (standard levels | `(string & {})`), `DestinationStream`, `RedactOptions`, `ChildLoggerOptions`, `FaultKitPinoOptions`, `FaultKitLoggerOptions`, and alias `FaultGuardLoggerOptions`. They mirror Pino's runtime API "without leaking `pino` / `thread-stream` / `@types/node` version coupling into consumer `.d.ts` builds".
- Sample line: `{"level":50,"time":"2026-01-01T12:00:00.000Z","pid":4242,"hostname":"api-7d9f","service":"api","err":{"type":"NotFoundError","message":"User 'usr_42' was not found.","stack":"...","statusCode":404,"errorCode":"NOT_FOUND","isOperational":true,"isAppError":true},"msg":"Lookup failed"}`.
- **Linked:** `src/logger.ts`, `pino`, `node:os` (`hostname`).

### F-16 · CLI `faultkit` `[IMPLEMENTED]`

- Plain CommonJS, no build step, no dependencies (`bin/faultkit.js`). Exports `{ main, runInit, printHelp, printInfo }`.
- Commands: `init`, `info`, `version` (`-v`, `--version`; prints `v<package.json version>`), `help` (`-h`, `--help`, or no command). Unknown command → message + exit 1.
- `info` prints package name, description, license, engines, the three subpaths, the contract shape and skill locations.
- **`init` flags:** `--target <name>` / `--target=<name>` (repeatable; values lower-cased), `-y`/`--yes`, `-f`/`--force`, `--dry-run`, `-h`/`--help`. Valid targets: `auto`, `all`, `agents`, `antigravity`, `codex`, `claude`, `cursor`, `copilot`, `claude-md`. Invalid target / missing value / unknown option → exit 1.
- **Targets → files:**

| Target | File | Write mode |
|---|---|---|
| `claude` | `.claude/skills/faultkit/SKILL.md` | whole file |
| `codex`, `antigravity`, `agents` | `.agents/skills/faultkit/SKILL.md` (written once even if several chosen) | whole file |
| `cursor` | `.cursor/rules/faultkit.mdc` (frontmatter replaced by `description: FaultKit Error Handling and Pino Logging Guidelines`, `globs: ["**/*.ts", "**/*.js"]`) | whole file |
| `copilot` | `.github/copilot-instructions.md` | marker block `<!-- BEGIN FAULTKIT INSTRUCTIONS -->` … `<!-- END FAULTKIT INSTRUCTIONS -->`, heading "# FaultKit Error Handling Guidelines" |
| `claude-md` | `CLAUDE.md` | marker block, heading "# FaultKit Guidelines" |
| `all` | `agents` + `claude` + `cursor` + `copilot` (not `claude-md`) | — |
| `auto` | always `agents`; plus `claude` if `.claude/` exists, `cursor` if `.cursor/` exists, `copilot` if `.github/` exists | — |

- **Interactive menu** (only when the sole target is `auto`, no `--yes`, stdin and stdout are TTYs, and `setRawMode` exists): "? Which coding agents do you use?", hint "↑/↓ move · space select · a all · enter confirm · esc cancel"; choices Claude Code (detect `.claude`, `CLAUDE.md`), Codex (detect `.codex`, `AGENTS.md`), Antigravity (detect `.agent`, `GEMINI.md`); detected ones pre-ticked; `k`/`j`/`tab` also move; `a` toggles all; Enter with nothing ticked picks the item under the cursor; Esc/Ctrl+C → "Cancelled. No files were written." exit 130. Colors only when stdout is a TTY and `NO_COLOR` is unset.
- **Write safety:** every path segment under cwd is `lstat`-checked and a symlink anywhere aborts ("traverses a symlink; remove it and retry"); an existing non-file aborts; identical content → `Identical`; different content without `--force` → `Skipped`; `--dry-run` writes nothing. Marker blocks: identical → `Identical`; outdated → `Outdated` (update only with `--force`); start marker without end → `Skipped` (fix manually); file without markers → append only with `--force`; user content outside markers is never touched.
- Output statuses use emoji prefixes: `✅ [Created]`, `✅ [Updated]`, `✅ [Appended]`, `🔹 [Identical]`, `⚠️  [Skipped]`, `⚠️  [Outdated]`, `🔍 [Dry-Run]`, `❌ [Error]`. Banner "🛡️  Initializing FaultKit AI-Agent Integration...", end "✨ FaultKit agent integration setup complete!".
- Exit codes: 0 success; 1 errors; 130 cancel.
- Skill source: `skills/faultkit/SKILL.md` in the package, fallback `.agents/skills/faultkit/SKILL.md` when run from the source repo.

### F-17 · `faultguard` CLI alias `[IMPLEMENTED]`

- `bin/faultguard.js` requires `./faultkit.js` and calls `main()`. Kept so old scripts keep working after the rename. `package.json` `bin` maps both `faultkit` and `faultguard`.

### F-18 · Agent skill `skills/faultkit/SKILL.md` `[IMPLEMENTED]`

- Frontmatter `name: faultkit` and a long trigger `description` (error handling, status codes, wiring Express/Fastify/Hono/Koa/Lambda/Next.js, Socket.io/queues, Prisma/Mongoose/Zod/Joi mapping, masking, request IDs, Pino; or code importing `faultkit`, `faultkit/express`, `faultkit/logger`, or mentioning `AppError`, `ValidationError`, `NotFoundError`, `createExpressErrorHandler`, `toHttpResponse`, `faultguard`).
- Sections: "Rules that prevent the common bugs" (10 rules, see §9.3), "Pick the error class", "Express setup" (with options table), "Other frameworks and transports" (Fastify, Hono, Next.js, Lambda, Socket.io recipes), "Third-party errors are mapped for you" (with `details` shapes), "Custom domain errors", "Logging", "Production masking", "Client side", "Testing" (supertest example asserting on `error.code`), "Refactoring existing code" (5-step migration), "Not for", "Reference". Ends "This skill matches faultkit v2.0.0. Run `npx faultkit init --force` after upgrading to refresh it."
- The repo keeps an identical copy at `.agents/skills/faultkit/SKILL.md` (verified identical on 2026-12-21).
- The old `faultguard` skill `[SCRAPPED]` in 2.0.0 (ADR-027).

### F-19 · Packaging: dual CJS/ESM + types + subpath exports `[IMPLEMENTED]`

- `exports`: `"."`, `"./express"`, `"./logger"` each with `types` (first), `import` (`dist/esm/*.js`), `require` (`dist/cjs/*.js`); plus `"./package.json"`.
- `main: ./dist/cjs/index.js`, `module: ./dist/esm/index.js`, `types: ./dist/types/index.d.ts`.
- `typesVersions` maps `express` and `logger` to `dist/types/*.d.ts` so `moduleResolution: "node"` resolves subpath types (added 1.2.0).
- Build writes `dist/cjs/package.json` = `{"type":"commonjs"}` and `dist/esm/package.json` = `{"type":"module"}`.
- `files`: `dist`, `bin`, `skills`, `examples`, `CHANGELOG.md` (src and tests are not published).
- `publishConfig.access: public`. `prepublishOnly: npm run build && npm test`.
- Deep imports (e.g. `faultkit/dist/esm/coerce.js`) are blocked by the exports map.

### F-20 · Test suites `[IMPLEMENTED]`

No Jest/Vitest. Plain Node scripts that `require("../dist/cjs/...")` (or import ESM) — they test the **built** output, so `npm run build` must run first.

| Script | Command | What | Count (2026-12-21) |
|---|---|---|---|
| `test:unit` | `node tests/unit.js` | classes, coerce, format basics | 40 |
| `test:cli` | `node tests/cli.test.js` | init targets, flags, files, version | 39 |
| `test:e2e` | `node tests/e2e/runner.js` | e2e suites 1–5 (real Express server `tests/e2e/server.js`, response shape, non-operational safety, JS interop, adversarial edge cases, ESM consumer `05_esm_consumer.test.mjs`), plus `tests/logger.test.js`, the three stress suites, and `tests/features_v1_1.test.js` | 310 |
| `test:fixes` | `node tests/fixes_v1_2.test.js` | regression checks for every fixed bug (108 added in 1.2.0, +21 in 2dea929) | 127 |
| `test` | unit + cli + e2e + fixes | — | — |
| `test:logger` | `node tests/logger.test.js` | logger | 34 |
| `test:stress` (+ `:logger`, `:handler`, `:combined`) | three stress files | load and concurrency | — |
| `test:adversarial` | `node tests/adversarial/runner.js` | 21 suites (01–11, 13–22; 12 is type-level only) | 568 |
| `test:types` | `tsc --noEmit --strict ... NodeNext ... ES2022` | `tests/adversarial/12_type_level.test.ts`, `tests/express.test.ts`, `tests/index.test.ts`, all four examples | pass |
| `typecheck` | `tsc --noEmit -p tsconfig.types.json` | source | pass |

Adversarial suite names: 01 unknown and hostile throws; 02 database and mongoose attacks; 03 request id and correlation; 04 non-http and esm transport; 05 custom codes and status attacks; 06 production security and redaction; 07 nested causes and serialization; 08 async and express edge cases; 09 logger hostile attacks; 10 cli adversarial; 11 agent skill audit; 12 type level (TS); 13 fuzz property and metamorphic; 14 mutation verification; 15 prototype pollution and object safety; 16 express lifecycle and async bypass; 17 withFaultkit fetch edge cases; 18 logger redaction and resilience; 19 third party sdk and orm coercion; 20 dual package isolation and packaging; 21 cli filesystem and tty attacks; 22 concurrency leak and latency stress.

### F-21 · CI, publishing, Dependabot `[IMPLEMENTED]`

- `ci.yml` "CI": on push/PR to `main` and `workflow_dispatch`; `ubuntu-latest`; 10-min timeout; matrix Node `22.x, 24.x, 26.x`; steps: checkout@v7, setup-node@v7 (npm cache), `npm ci`, `npm run typecheck`, `npm run build`, `npm run test:types`, `npm test`, `npm run test:adversarial`.
- `publish.yml` "Publish to npm": on GitHub `release: published` and `workflow_dispatch`; permissions `contents: read`, `id-token: write`; Node `20.x` with registry `https://registry.npmjs.org`; `npm ci`, typecheck, build, test, adversarial, then `npm publish --access public --provenance` with `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}`.
- `dependabot.yml`: npm weekly with a `dev-dependencies` group; github-actions monthly.
- Release process (CONTRIBUTING): bump `package.json` version, move `Unreleased` notes to a new version section, publish a GitHub Release → workflow publishes.

### F-22 · Examples `[IMPLEMENTED]`

| Path | Shows |
|---|---|
| `examples/01-express-production/server.ts` | validation, conflicts, auth, request IDs with Pino child loggers (`req.log`, `req.id` via `declare global`), not-found handling, masking, redaction |
| `examples/02-structured-logging-tracing/logging.ts` | child loggers, trace IDs, redaction |
| `examples/03-domain-custom-errors/customErrors.ts` | extending `AppError` |
| `examples/04-framework-agnostic/fastify-or-lambda.ts` | `toHttpResponse` outside Express (Fastify, Hono, Lambda) |

All are typechecked in CI (`test:types`) and shipped in the npm tarball.

### F-23 · Repository community files and branding `[IMPLEMENTED]`

`LICENSE` (MIT © Sahil Sharma), `CHANGELOG.md` (Keep a Changelog 1.1.0 + SemVer), `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md` (private reporting via GitHub advisories; acknowledge within 3 working days; fix/mitigation within 14 days), `.github/ISSUE_TEMPLATE/{bug_report.yml, feature_request.yml, config.yml}` (blank issues disabled; security and docs contact links), `.github/PULL_REQUEST_TEMPLATE.md`, `.github/CODEOWNERS`, `.github/copilot-instructions.md`, `.editorconfig`, `.nvmrc`, `assets/logo.svg`.

### F-24 · Learning guide "FaultKit Field Guide" `[IMPLEMENTED]` (outside the repo)

- Private claude.ai artifact, https://claude.ai/artifact/4FMDtmFkfLLan45THUJZ9h, published 2026-11-30, written in Hinglish for the owner.
- Part 1, phases 00–15: Shuru yahan se; Ye hai kya; Normal handler vs FaultKit; Folder structure; src ke modules; Ek error ka safar (with sequence diagram and coerce ladder table); Bade decisions, kyun; Dual CJS + ESM build; Logger; CLI + agent skill; Tests + CI; Package banana + publish; Use kaise karein; Ready FAQ (13 English answers with Copy buttons); Kamzor jagah (weak spots); Khud check karo (5 quiz questions).
- Part 2 "Code deep dive", D1–D6: class basics via AppError (keyword table, class diagram); export chain to user `import` (flowchart, real CJS/ESM output, why `.js` extensions in TS); why the folder structure (layer dependency diagram, "a lower layer never imports a higher one"); every function file by file (tables with in → out and line numbers, `sanitizeValue` flowchart); design patterns actually in the code; 15 code-level interview questions.
- Labels used in it: **Fact** (in code, with file:line), **Assumption** (needs verification), **Opinion** (design view).
- Owner rule: update this guide instead of making a new one.

### F-25 · Features and claims that were removed or never shipped `[SCRAPPED]`

| Item | What happened |
|---|---|
| `faultguard` agent skill | Deleted in 2.0.0; it told agents to send `err.toJSON()` to clients. |
| `--target claude` writing a block into `CLAUDE.md` | Replaced in 2026-11-27 by a native Claude Code skill; old behaviour moved to `--target claude-md`. `--target all` no longer touches `CLAUDE.md`. |
| `toJSON("req-id")` string form | Removed (ignored) in 2.0.0. |
| Trusting any third-party 4xx status | Removed in 2.0.0 (502 rule). |
| "Our team has been notified" default message | Removed in 2.0.0. |
| `RateLimitError` sets `Retry-After` | Never implemented; the claim was removed from the skill. |
| `examples/05-frontend-integration` | Referenced by the old skill but never existed; link removed. Frontend handling lives in the README "Handling errors on the client" section. |
| Async `errorCoercer` | Not supported by design; result ignored with a warning. |
| Package name `@sahilsharma30/faultguard` | Used for ~10 minutes on 2026-10-06, replaced by `faultkit` (not on npm). |
| CI on Node 20.x | Matrix was 20/22 on 2026-10-06 12:38, replaced by 22/24/26 the same day. |

### F-26 · Ideas raised but not built `[PROPOSED/UNDECIDED]`

| Idea | Origin | Notes |
|---|---|---|
| Add Node 18 and 20 to the CI matrix | Learning guide "Kamzor jagah" (opinion) | `engines` claims ≥18, publish runs on 20, CI tests only 22/24/26. |
| Send only field names (not values) for Mongo duplicate key `details` | Learning guide "Kamzor jagah" (opinion) | Would be a contract-visible change; consistency with the Postgres path. |
| Verify / fix edge runtime support (Cloudflare Workers, Vercel Edge) | Learning guide (assumption, untested) | Root import loads Pino and `node:` modules. |
| Map Postgres `23502` (not-null violation) | Learning guide exercise ("Chhota kaam tere liye") | Would go into `PG_ERRORS` in `src/coerce.ts` plus a test in `tests/adversarial/19_third_party_sdk_and_orm_coercion.test.js` or `tests/fixes_v1_2.test.js`. |
| A `faultkit/koa` adapter subpath | Learning guide D6 Q15 (hypothetical interview answer) | Not requested by the owner; illustrative only. |
| NestJS exception filter recipe | FAQ answer ("call toHttpResponse inside an exception filter") | Docs only; no adapter exists. |

---

## 3. Architectural & Product Decision Log (ADR Style)

Chronological. Dates are commit author dates in the owner's local time (IST, +05:30) unless stated. For entries before 2026-11-27 the DECISION_LOG says: *"Only the 'what' is known for these. Reasons can be added later."* Where the reason below comes from a commit message, code comment, or later discussion, it says so; where it is inferred, it is marked **(inferred)**.

### ADR-001 · Package name: `faultguard` → `@sahilsharma30/faultguard` → `faultkit`
- **Date:** 2026-10-06 00:26–00:51 (`22ef8b1`, `86bc1bd`, `78eab28`). **Status:** Accepted (final name `faultkit`).
- **Context:** The initial build used the name `faultguard`. The repo was first called `Error_Handler` (`100cc0c` pointed the repository URL there).
- **Options considered:** `faultguard` (unscoped), `@sahilsharma30/faultguard` (scoped), `faultkit`.
- **Chosen:** `faultkit` (unscoped). Reason not recorded.
- **Rejected:** `@sahilsharma30/faultguard` (never published; registry returns "Not found"). Reason not recorded.
- **Trade-offs / impact:** Backward-compat leftovers that must stay: `faultguard` bin alias, `FaultGuardLoggerOptions` type alias, `faultguard` mentioned in the skill's trigger description. npm has a `0.0.0-stage` version created 2026-10-05 19:27 UTC.

### ADR-002 · OpenAPI-style `{ success: false, error: {...} }` envelope with duplicated `requestId`
- **Date:** 2026-10-06 (initial build). **Status:** Accepted; frozen as public API.
- **Context:** Need one shape for every error across routes and transports.
- **Chosen:** `success: false` discriminator, inner `error` with `code`/`message`/`details`/`requestId?`, top-level `requestId?` mirror "for convenient tracing" (`src/types.ts`).
- **Rejected / alternatives:** Not recorded (RFC 7807 Problem Details was not discussed in any available source).
- **Impact:** CONTRIBUTING: any change to `{ success: false, error: { code, message, details } }` is breaking and needs a major version. PR template checklist: "No breaking change to the JSON error contract (or it is called out above)".

### ADR-003 · `as const` object instead of TypeScript `enum`; `(string & {})` for custom codes
- **Date:** 2026-10-06. **Status:** Accepted.
- **Rationale (code comment):** values must be tree-shakeable, autocompletable, and work correctly in CJS and ESM. `ErrorCodeValue` accepts any custom string without `as unknown as ErrorCodeValue` casts.
- **Rejected:** TS `enum` (compiles to an IIFE object, not tree-shakeable, interop quirks — learning guide D6 Q11). Plain `StandardErrorCode | string` (TS collapses the union to `string` and autocomplete is lost — D6 Q10).

### ADR-004 · Abstract `AppError extends Error` with `isOperational`
- **Date:** 2026-10-06. **Status:** Accepted.
- **Rationale (file header):** extends native `Error` for try/catch, `instanceof` and crash reporters; abstract to force semantically named subclasses; framework-agnostic (zero HTTP imports); `captureStackTrace` only when available (V8-only).
- **Operational split:** 4xx operational (shown, `warn`), 5xx non-operational (masked in prod, `error`).
- **Rejected:** an interface (no runtime existence, no `instanceof`, no shared code — D6 Q1).

### ADR-005 · Express isolated in `faultkit/express`; Express an optional peer
- **Date:** 2026-10-06. **Status:** Accepted.
- **Rationale (`src/index.ts` header):** keeps Fastify/Hono/Lambda consumers from pulling Express types or peer-dependency references. `src/express.ts` is "the ONLY place in the package that depends on Express types" (and only via `import type`).
- **Impact:** SKILL rule 2: import Express helpers from `"faultkit/express"`, never `"faultkit"`. `withFaultkit` (fetch) lives in the root entry because it has no framework dependency.

### ADR-006 · Pino as the single runtime dependency, Loki-optimised JSON output
- **Date:** 2026-10-06. **Status:** Accepted.
- **Rationale:** structured single-line ISO JSON to stdout is directly ingestible by Grafana Loki / Datadog / CloudWatch (README, logger header). Reason for Pino over Winston/Bunyan not recorded **(inferred: performance and JSON-first design)**.
- **Impact:** importing the root entry creates a Pino logger at module load (see §7 edge-runtime gotcha). Express handler still accepts Winston/Bunyan/console loggers.

### ADR-007 · Dual build with three tsconfigs and nested `package.json` `type` markers
- **Date:** 2026-10-06. **Status:** Accepted.
- **Chosen:** `tsconfig.cjs.json` (CommonJS, ES2020) → `dist/cjs` + `{"type":"commonjs"}`; `tsconfig.esm.json` (ESNext, `moduleResolution: Bundler`) → `dist/esm` + `{"type":"module"}`; `tsconfig.types.json` → declarations + declaration maps in `dist/types`. Source imports use `.js` extensions (required by Node ESM; TS does not rewrite paths).
- **Rejected:** not recorded (no bundler such as tsup/rollup was discussed).
- **Impact:** created the dual-package hazard solved in ADR-009; `.js.map` files are git-ignored (`*.js.map`) but shipped in `dist`.

### ADR-008 · CI Node matrix: 20/22 → 22/24/26
- **Date:** 2026-10-06 12:38 (`ca7198c`: 20.x, 22.x with a 10-minute timeout guard) then 17:26 (`ecf83df`: 22.x, 24.x, 26.x and `workflow_dispatch`). **Status:** Accepted, supersedes the 20/22 matrix.
- **Reason:** commit says "modern Node". Full reasoning not recorded.
- **Trade-off:** `engines` still says `>=18.0.0` and the publish job uses Node 20.x, so the oldest supported runtimes are not tested in CI. Flagged as an open issue (§7, §8).

### ADR-009 · `Symbol.for("faultkit.AppError")` brand for cross-copy `instanceof`
- **Date:** 2026-11-03 (v1.2.0, `77cf33b`). **Status:** Accepted.
- **Context:** CJS and ESM copies (or two versions in a monorepo) create two `AppError` classes; normal `instanceof` returned false → errors became wrong 500s; AppError-shaped errors from older copies lost their `errorCode` (became `BAD_REQUEST`).
- **Chosen:** global symbol brand on the prototype + `static [Symbol.hasInstance]`; foreign AppError-shaped objects coerced via step 2a keeping their `errorCode`.
- **Downstream:** 2.0.0 later restricted the fast path to own instances (ADR-033).

### ADR-010 · Coerced errors keep the original stack and `cause`
- **Date:** 2026-11-03 (v1.2.0). **Status:** Accepted.
- **Rationale (commit):** "so logs point at the real throw site instead of coerce.ts". Implemented by `adoptOrigin` using non-enumerable properties.

### ADR-011 · Async `errorCoercer` results are ignored safely
- **Date:** 2026-11-03 (v1.2.0). **Status:** Accepted.
- **Context:** an async coercer turned every error into a 500 and left an unhandled rejection.
- **Chosen:** detect thenables, swallow their rejection, emit a single `FaultKitWarning`, ignore the result.
- **Rejected:** supporting async coercers (would make `toHttpResponse` async and break its synchronous contract) **(inferred)**.

### ADR-012 · Invalid `LOG_LEVEL` falls back to `"info"` with a warning
- **Date:** 2026-11-03 (v1.2.0). **Status:** Accepted.
- **Context:** an invalid `LOG_LEVEL` crashed the app at import time (Pino throws on unknown levels and the logger is created on import).

### ADR-013 · Logger crash-safety via Pino `logMethod` hook; serializers merged not replaced
- **Date:** 2026-11-03 (v1.2.0). **Status:** Accepted.
- **Context:** earlier crash safety did not survive `logger.level` changes; custom `pinoOptions.serializers` dropped the AppError serializer; base fields did not match docs.
- **Chosen:** `hooks.logMethod` wrapper (always applied), serializer merge order (faultkit first, user overrides after), base `{ pid, hostname, service }`, `base: null` keeps `service`.

### ADR-014 · Express handler v1.2.0 behaviour set
- **Date:** 2026-11-03. **Status:** Accepted.
- Winston gets message-first; `includeStackInLog: false` really removes stacks; numeric `req.id` (pino-http) used; request IDs validated (length, CRLF, markup); errors after headers sent are logged then forwarded; logged path drops the query string ("query strings often carry tokens"); dev-mode 500 details match `toErrorResponse`; new options `isProduction`, `generateRequestId`, `onError`, `loggerStyle`, `logger: false`; `null` options no longer crash.

### ADR-015 · 413 maps to `PAYLOAD_TOO_LARGE` (was `BAD_REQUEST`)
- **Date:** 2026-11-03 (v1.2.0, CHANGELOG "Changed"). **Status:** Accepted.

### ADR-016 · Development-mode Express responses include 500 `details`
- **Date:** 2026-11-03 (v1.2.0). **Status:** Accepted. Production still hides them.

### ADR-017 · Every error class accepts `details` and `{ cause }`; new classes and helpers
- **Date:** 2026-11-03 (v1.2.0). **Status:** Accepted.
- Added `GatewayTimeoutError`, `BadGatewayError`, `MessageProcessingFailedError`, `toHttpResponse`, `errorCodeFromStatus`, `toErrorStatus`, `normalizeRequestId`, `createNotFoundHandler`, `asyncHandler`, Prisma/Zod/Joi/Mongoose `DocumentNotFoundError` coercion ("the docs already promised Prisma"), `typesVersions`.

### ADR-018 · 1.2.1 docs-only release
- **Date:** 2026-11-12 (`7863a0e`, `ea7111f`). **Status:** Accepted.
- **Context:** 1.2.0 was published before the README rewrite, and "npm does not allow republishing a version".
- **Chosen:** README rewritten "as a standard npm package README" (install, quick start, contract, classes, Express options, other frameworks, mapping, logging, production safety, custom errors, client handling, API reference, module support), "Remove marketing claims, merge duplicated sections, and document every 1.2.0 API and option"; shipped as 1.2.1 with no code changes.

### ADR-019 · Repo renamed `Error_Handler` → `faultkit`; community files; Keep a Changelog
- **Date:** 2026-11-13 (`dc6b546`). **Status:** Accepted.
- **Reason (commit):** "to match the npm package". CHANGELOG back-filled from 1.0.0 and shipped in the tarball. Added issue forms, PR template, CODEOWNERS, Dependabot, `.editorconfig`, `.nvmrc`, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY.

### ADR-020 · Logo redesign to a transparent icon
- **Date:** 2026-11-13 (`837c925`). **Status:** Accepted, supersedes first logo.
- **Context (commit):** "The first logo sat on a dark rounded square and used a flat silver wrench, which looked basic."
- **Chosen:** no background (works on light and dark pages, GitHub and npm); kit box with a lid seam and stronger face shading; raised gold wrench emblem laid flat on the lid in isometric projection; glowing fault crack (glow strokes previously not rendering).

### ADR-021 · Combine Dependabot PRs #1 and #2
- **Date:** 2026-11-13 (`acdfde2`). **Status:** Accepted.
- **Reason (commit):** "They change adjacent lines in the same two workflow files, so merging them one by one would conflict." Bumped `actions/checkout` and `actions/setup-node` from 4 to 7.

### ADR-022 · Accept major dev-dependency bumps (Express 5, TypeScript 7, @types/node 26)
- **Date:** 2026-11-13 (`f9cf0a1`, merged via PR #3 `9eaa02c`). **Status:** Accepted.
- `@types/node` 22.20.5 → 26.6.6, `express` 4.22.3 → 5.3.0, `typescript` 5.9.3 → 7.0.2. Later patch bumps of `@types/node` to 26.6.11 (PR #5, 2026-12-04) and 26.6.12 (PR #6, 2026-12-20).
- **Downstream:** TS 7 required `types: ['node']` in Suite 20's generated consumer tsconfig (ADR-045).

### ADR-023 · `--target claude` installs a native Claude Code skill; old behaviour kept as `claude-md`
- **Date:** 2026-11-27 11:33 (`703be00`). **Status:** Accepted, supersedes the CLAUDE.md block behaviour for `claude`.
- **Context (commit):** appending to `CLAUDE.md` meant "the full skill text was always loaded into the agent's context". Claude Code has native skills that load only when needed.
- **Chosen:** `.claude/skills/faultkit/SKILL.md`; auto-detect installs it when `.claude/` exists; `--target all` includes it and no longer touches `CLAUDE.md`; `--target claude-md` keeps the old block.
- **Impact:** breaking for anyone scripting `--target claude` expecting CLAUDE.md (documented in 2.0.0 CHANGELOG "Changed").

### ADR-024 · Interactive dependency-free agent menu in `npx faultkit init`
- **Date:** 2026-11-27 11:38 (`6a50943`). **Status:** Accepted.
- **Chosen:** arrow-key multi-select using Node `readline` only; Claude Code, Codex, Antigravity; detected agents pre-ticked; Esc/Ctrl+C cancels without writing; non-interactive shells, CI, `--target` and new `--yes` skip it "so scripts do not hang". Codex and Antigravity share `.agents/skills` and it is written once.
- **Rejected:** adding a prompt library dependency (CLI must stay dependency-free).

### ADR-025 · Rewrite the agent skill, verified against source
- **Date:** 2026-11-27 11:40 (`124a933`). **Status:** Accepted.
- **Context:** old skill linked to non-existent `examples/05-frontend-integration`, implied `RateLimitError` handles `Retry-After`, omitted most Express options and every non-Express framework.
- **Chosen:** organised "around what an agent has to decide"; every signature, default and mapping checked against `src/`; cause logging, level fallback, masking and Zod details shape verified at runtime; repo `.agents` copy synced.

### ADR-026 · Only trust a third-party 4xx status when the error is meant for the client (502 rule)
- **Date:** 2026-11-27 12:17 (`2dea929`). **Status:** Accepted. Breaking (part of 2.0.0).
- **Context:** an integration of faultkit 1.2.1 into a Next.js app calling AI providers (Gemini, NVIDIA). Review rated faultkit 7/10, issue #1 (High): any third-party error with a 4xx `.status` passed its status and raw message to the client. A Gemini 400 showed `API key not valid. key=AIza...`; an NVIDIA 401 reached the client as `401 UNAUTHORIZED`. The app's frontend followed faultkit's documented pattern "on `UNAUTHORIZED`, log the user out", so a wrong provider key looked like "your session ended" to every user and could leak part of the key.
- **Options considered:**
  1. Trust only `expose: true` (the reviewer's suggestion).
  2. Keep trusting all statuses, only mask the message.
  3. Detect AI SDKs by name (deny list).
  4. Allow list of "meant for the client" shapes.
- **Chosen:** option 4. Trusted: `expose` boolean (http-errors convention used by body-parser, csurf, Koa), Fastify (`FST_*`), Hono `HTTPException`, plain objects. Everything else (`Error` instance with 4xx, no `expose`) → non-operational `502 BAD_GATEWAY`, masked in production. 5xx unchanged.
- **Rejected:** (1) Fastify's own errors and Hono's `HTTPException` do not set `expose`, so valid 400/404/415 from those frameworks would become 500s. (2) The wrong status (401) was itself the bug because it triggered logouts. (3) A deny list never ends (OpenAI, Anthropic, Gemini, Vercel AI SDK, …); allow list is safe by default.
- **Why 502:** the server failed while talking to an upstream; that is what 502 means; no frontend treats 502 as "log out".
- **Trade-off:** user code that throws `Object.assign(new Error("Not found"), { status: 404 })` now gets 502 (upgrade guide: extend `AppError` or set `expose = true`). Tests that faked library errors were updated to set `expose = true`. Cross-realm hole closed later (ADR-036). If a user wants an SDK's 429 to stay 429, they return `ModelRateLimitError` from `errorCoercer` (learning guide quiz Q1).

### ADR-027 · JSON `SyntaxError` maps to 400
- **Date:** 2026-11-27 (`2dea929`). **Status:** Accepted with a known shortcut.
- **Context:** review issue #2 (Medium): broken JSON body became 500 on Next.js and Hono (Express hid it because body-parser already sets 400).
- **Chosen:** only when `name === "SyntaxError"` and message mentions `JSON`; fixed client message "Malformed JSON in request body."; other syntax errors stay 500.
- **Known limit:** a server-side `JSON.parse` failure (e.g. bad upstream response) also returns 400; marked with a `shortcut:` comment; user can override with `errorCoercer`.

### ADR-028 · Map Postgres / Supabase codes with generic messages
- **Date:** 2026-11-27 (`2dea929`). **Status:** Accepted.
- **Context:** review issue #3 (Medium): Prisma and Mongo were mapped but Postgres/Supabase were not; bad uuid (`22P02`) or FK error (`23503`) returned 500.
- **Chosen:** `22P02` → 400, `23505` and `23503` → 409, `PGRST116` → 404, only when the error looks like Postgres (`severity` from `pg`, `hint` from PostgREST, or name `PostgrestError`/`DatabaseError`). A bare `code: "23505"` from another library stays 500.
- **Rejected:** forwarding raw Postgres messages (they contain user values, e.g. `Key (email)=(x) already exists`).

### ADR-029 · Delete the `faultguard` skill instead of aliasing it
- **Date:** 2026-11-27 (`2dea929`). **Status:** Accepted.
- **Context:** review issue #4 (Low): two skills; the old one told agents to send `err.toJSON()` to clients.
- **Rejected:** keeping an alias skill in sync. **Kept:** the `faultguard` CLI command.

### ADR-030 · Add `withFaultkit(handler)` for fetch-style handlers
- **Date:** 2026-11-27 (`2dea929`). **Status:** Accepted.
- **Context:** review issue #5 (Low): no ready Next.js adapter; the app wrote its own wrapper and request-ID logic.
- **Chosen details:** one wrapper for `(Request) => Response`; `x-request-id` or `x-correlation-id`, UUID when missing or unsafe; sets `x-request-id` header; `new Response(JSON.stringify(...))` instead of `Response.json()` so it works on every supported Node (18+); logging and `onError` in separate `try` blocks.

### ADR-031 · Honest default masked message
- **Date:** 2026-11-27 (`2dea929`). **Status:** Accepted.
- **Context:** review issue #6 (Low): default said "Our team has been notified", but faultkit sends no alert.
- **Chosen:** "An unexpected error occurred. Please try again later." Principle: a library should not promise an alert it does not send.

### ADR-032 · Keep the decision log out of git
- **Date:** 2026-11-27 12:28 (`75ca7f5`). **Status:** Accepted (but see ADR-047).
- **Chosen:** `docs/DECISION_LOG.md` listed in `.gitignore` under "# Private decision log, local only". The file exists only in the owner's local folder (mirrored in the project's shared files at `Error_Handler/docs/DECISION_LOG.md`).
- **Reason:** not recorded beyond "private, local only".

### ADR-033 · One `setOwn` helper for untrusted keys; keep `Object.prototype` on outputs
- **Date:** 2026-11-27 12:44 (`13c48b0`). **Status:** Accepted.
- **Context:** new adversarial suites 15–22: 544 run, 462 passed, 82 failed (suites 1–14 still passed). All 82 were real bugs. Fields named `__proto__`, `toString`, `constructor` in Zod/Joi/Mongoose errors became 500s or replaced the prototype of `details`.
- **Chosen:** `setOwn` (`Object.defineProperty`) everywhere a map is built from untrusted keys (fixes Zod, Joi, Mongoose and `sanitizeDetails` at the root).
- **Rejected:** filtering key names one by one; `Object.create(null)` outputs (breaks callers that use `details.hasOwnProperty`).

### ADR-034 · Memory DoS caps in `sanitizeDetails`
- **Date:** 2026-11-27 (`13c48b0`). **Status:** Accepted.
- **Context:** a sparse array of length 5,000,001 or a 1 MB Buffer turned into megabytes of JSON.
- **Chosen:** arrays capped at 1000 items with `"[N more items]"`; Buffers/typed arrays → `"[Binary: N bytes]"`. Rationale: real error details never need 1000+ items. (Map/Set/object key caps of 1000 present in code as well.)
- **Rejected:** no limit.

### ADR-035 · Foreign branded `AppError` goes through the read-once path
- **Date:** 2026-11-27 (`13c48b0`). **Status:** Accepted, refines ADR-009.
- **Context:** a branded `AppError` from another copy with a getter that throws on the second read crashed `toHttpResponse` (which promises never to throw).
- **Chosen:** only this copy's own instances skip coercion; others use step 2a reading each field once.

### ADR-036 · `asyncHandler` wraps falsy / `"route"` / `"router"` throws; async `onError` rejections caught; cross-realm errors untrusted
- **Date:** 2026-11-27 (`13c48b0`). **Status:** Accepted.
- `asyncHandler`: Express treats `next(null)` as "no error" and `next("route")` as "skip route", so those throws silently ran the next handler with status 200.
- `onError`: `Promise.resolve(onError(...)).catch(...)` because a rejected async hook (e.g. a Sentry call) raised `unhandledRejection`, which can crash Node.
- Cross-realm: `util.types.isNativeError` in addition to `instanceof Error`, because an error from `vm` or another realm failed `instanceof`, was treated as a trusted plain object, and leaked its 401.
- `statusCode` falls back to `status` when invalid.

### ADR-037 · Generated redaction list
- **Date:** 2026-11-27 (`13c48b0`). **Status:** Accepted.
- **Context:** the hand-written list missed `set-cookie`, `x-api-key`, capitalised keys and 4-level nesting (Axios `err.config.headers`).
- **Chosen:** `DEFAULT_REDACT_KEYS` = one key list × depth prefixes. "A generated list cannot drift."

### ADR-038 · Logger sanitises `err.details`; keeps `cause` on frozen errors; safe child bindings
- **Date:** 2026-11-27 (`13c48b0`). **Status:** Accepted.
- **Context:** one throwing getter made Pino drop the whole log line, including `requestId`.

### ADR-039 · CLI refuses symlinks; repeated `--target`; raw-mode fallback
- **Date:** 2026-11-27 (`13c48b0`). **Status:** Accepted.
- Symlinks: `existsSync` follows links, so a dangling link let the CLI write outside the project. Refusing is safer than replacing a link the user may have made on purpose (rejected: replace the link). Later (6a1cc51) the check walks every path segment so a symlinked directory (e.g. `.github -> /etc`) cannot escape.
- `--target`: a second flag silently replaced the first; now all are installed.
- No raw mode on stdin → auto-detect instead of menu.

### ADR-040 · Postgres lookup uses own-property check
- **Date:** 2026-11-27 (`13c48b0`). **Status:** Accepted.
- **Context:** self-inflicted bug from an hour earlier: `code in PG_ERRORS` also matches inherited keys like `"toString"`, so `coerceToAppError` returned a function's output instead of an `AppError`.
- **Chosen:** `Object.prototype.hasOwnProperty.call(PG_ERRORS, code)`.

### ADR-041 · `AppError#toJSON` ignores string arguments (breaking)
- **Date:** 2026-11-27 (`13c48b0`). **Status:** Accepted.
- **Context:** `JSON.stringify` calls `toJSON(key)` with the property name, so `JSON.stringify({ err })` produced `requestId: "err"`, and arrays produced `requestId: "0"`. No way to tell a key from a real request ID string.
- **Chosen:** only `toJSON({ requestId })` sets it. Three tests that used the string form were updated.
- **Rejected:** keeping the string form ("Wrong data in every logged or serialized error is worse than a small API change").

### ADR-042 · Release as 2.0.0, not 1.3.0
- **Date:** 2026-11-27 12:54 (`7f21cb8`); npm publish 2026-11-28 15:53 UTC. **Status:** Accepted.
- **Context:** two breaking behaviour changes (502 rule, `toJSON` string).
- **Rejected:** 1.3.0 — would give everyone the security fix on next install, but users on `^1.2.1` would get changed responses without warning; breaks semver and trust. Users who want the fix upgrade on purpose.
- **Also:** CHANGELOG "Upgrading from 1.x" with before/after code; skill, Copilot instructions and bug-report template say 2.0.0; CLI version test reads `package.json` instead of expecting `v1.`.
- **Result at the time:** all suites pass, adversarial 550/550.

### ADR-043 · Decouple public logger types from Pino's type package
- **Date:** 2026-11-28 13:50 (`6a1cc51`, included in the `v2.0.0` tag). **Status:** Accepted. Not recorded in DECISION_LOG or CHANGELOG.
- **Context / rationale (code comment):** a self-contained `Logger` interface "matching Pino's runtime API without leaking `pino` / `thread-stream` / `@types/node` version coupling into consumer `.d.ts` builds". Same commit hardened edge cases across `AppError`, `coerce`, `express`, `fetch`, `format`, `sanitize`, the CLI (per-segment symlink walk) and added tests to suites 15–21 (adversarial count 550 → 568).

### ADR-044 · TypeScript 7 consumer config in Suite 20
- **Date:** 2026-11-28 13:52 (`ae49cb7`, the commit tagged `v2.0.0`). **Status:** Accepted.
- Specify `types: ['node']` in the generated consumer tsconfig of `20_dual_package_isolation_and_packaging.test.js` for TS 7.

### ADR-045 · Learning guide for the owner, in Hinglish, updated in place
- **Date:** 2026-11-30. **Status:** Accepted.
- **Context:** after launch, users asked the owner what faultkit is, why it exists, how it differs from a normal global error handler and how to use it. The owner asked for a full walkthrough (folder structure, every decision, how to build a package), then a code-level deep dive (classes, exports, why this folder structure, every function, interview-ready), "with good diagrams and explanation".
- **Chosen:** one private artifact (F-24), Part 1 (15 phases) + Part 2 (D1–D6). No code changed.
- **Rule saved to project memory:** explain faultkit in Hinglish with references to `src/` lines; update that guide rather than making a new one.

### ADR-046 · Track this handoff document in the repository
- **Date:** 2026-12-21. **Status:** Accepted (requested by the owner: "make the file in the project itself and push to main").
- **Chosen:** `PROJECT_CONTEXT.md` at the repo root, committed directly to `main`. Not added to `package.json` `files`, so it is not published to npm.

### ADR-047 · Content of the private DECISION_LOG is now in a public file
- **Date:** 2026-12-21. **Status:** `[PROPOSED/UNDECIDED]` (needs the owner's confirmation).
- **Context:** ADR-032 keeps `docs/DECISION_LOG.md` out of git, but the owner asked for 100% of project context in `PROJECT_CONTEXT.md` pushed to the public repo. This document therefore restates the decision log's reasoning (most of which already appears in public commit messages and the CHANGELOG). The only details not otherwise public: the 7/10 rating and the Gemini/NVIDIA Next.js integration context.
- **Open question:** keep as is, or trim those details from this file.

---

## 4. System Architecture & Technical Stack

### 4.1 High-level architecture

faultkit is a library, not a service. There is no server, database, queue or deployment of its own. It runs inside the consumer's process.

```mermaid
flowchart LR
  subgraph Consumer app
    R[Route / handler / consumer code] -- throw anything --> A
    A{Adapter}
  end
  A -- Express --> EX["createExpressErrorHandler (faultkit/express)"]
  A -- fetch-style --> WF["withFaultkit (faultkit)"]
  A -- Fastify, Koa, Lambda, Hono --> TH["toHttpResponse (faultkit)"]
  A -- Socket.io, queues --> TE["toErrorResponse (faultkit)"]
  EX --> TH
  WF --> TH
  TE --> TH
  TH --> CO["coerceToAppError: ladder"]
  CO --> AE["AppError (normalized)"]
  AE --> FB["buildBody: masking + sanitizeDetails + requestId"]
  FB --> OUT["{ statusCode, body, error }"]
  EX --> LG["Pino logger (redaction, serializer)"]
  WF --> LG
  OUT --> C[Client / socket / queue]
  LG --> S[stdout JSON → Loki / Datadog / CloudWatch]
```

ASCII version of one Express request:

```
Client ──GET /users/42──▶ route handler
                             │ throw new NotFoundError()
                             ▼
                  globalErrorHandler(err, req, res, next)
                   1. extractRequestId(req)        (getRequestId → req.id/requestId/correlationId
                                                     → x-request-id → x-correlation-id → generate?)
                   2. toHttpResponse(err, opts)
                        ├─ coerceToAppError(err, errorCoercer)
                        ├─ safeHttpStatus(statusCode)   → 400..599 else 500
                        └─ buildBody(...)               → mask if isProduction && !isOperational
                   3. log warn|error  (path without query, requestId, sanitized details)
                   4. onError(appError, req, err)      (async-safe)
                   5. headersSent? → next(err)
                   6. setHeader(x-request-id) ; res.status(code).json(body)
                             │
Client ◀── 404 { success:false, error:{ code:"NOT_FOUND", message, details:null, requestId }, requestId }
```

Status is decided in three layers (answer given to the owner on 2026-11-30): (1) the class you threw fixes it; (2) otherwise `coerce.ts`'s ladder infers it; (3) `format.ts`'s `safeHttpStatus` guarantees a valid 400–599 (else 500), so a response is never 200 or 302 by accident.

### 4.2 Module dependency layers

Rule: a lower layer never imports a higher one.

| Layer | File | Imports (runtime) | Imports (type-only) |
|---|---|---|---|
| 1 Contract | `src/types.ts` | — | — |
| 2 Utilities | `src/sanitize.ts` | — (zero internal imports, by design) | — |
| 3 Domain | `src/AppError.ts` | `types`, `sanitize` | `format` (`FormatErrorOptions`) |
| 3 Domain | `src/errors.ts` | `AppError`, `types` | — |
| 4 Logic | `src/coerce.ts` | `AppError`, `errors`, `types`, `sanitize`, `node:util` | — |
| 4 Logic | `src/format.ts` | `AppError`, `coerce`, `sanitize` (registers itself on `AppError`) | `types` |
| 5 Infra | `src/logger.ts` | `pino`, `node:os`, `AppError`, `sanitize` | — |
| 6 Adapters | `src/express.ts` | `node:crypto`, `errors`, `logger`, `format`, `sanitize` | `express`, `AppError`, `types` |
| 6 Adapters | `src/fetch.ts` | `node:crypto`, `logger`, `format`, `sanitize` | `AppError` |
| 7 Public API | `src/index.ts` | re-exports everything except `express.ts` | — |

`src/express.ts` is reachable only through `faultkit/express`. `src/logger.ts` is also reachable through `faultkit/logger`.

### 4.3 Tech stack

| Tool | Version (2026-12-21) | Role | Why |
|---|---|---|---|
| TypeScript | `^7.0.2` (dev) | source language, three builds | typed public API; TS 7 adopted via Dependabot (ADR-022) |
| Node.js | engines `>=18`; CI 22/24/26; `.nvmrc` 22; publish 20 | runtime | — |
| pino | `^10.4.0` (only runtime dep) | logger | JSON-first, Loki-ready (ADR-006) |
| express | `^5.3.0` (dev), peer `>=4.0.0` optional | Express adapter + tests | most common user framework |
| @types/express | `^5.0.0` (dev) | types | — |
| @types/node | `^26.6.6` in `package.json`, 26.6.12 in lockfile | types | — |
| npm | lockfile v3 (`package-lock.json`) | package manager | `npm ci` in CI |
| GitHub Actions | `actions/checkout@v7`, `actions/setup-node@v7` | CI and publish | — |
| Dependabot | npm weekly (grouped dev deps), actions monthly | updates | — |
| Test runner | none; plain Node scripts | tests | test the built `dist/` exactly as shipped |

Compiler settings: all three tsconfigs use `target: ES2020`, `lib: ["ES2020"]`, `strict: true`, `esModuleInterop: true`, `skipLibCheck: true`, `forceConsistentCasingInFileNames: true`, `resolveJsonModule: true`, `rootDir: ./src`, include `src/**/*`, exclude `node_modules`, `dist`, `tests`. CJS/ESM emit `sourceMap: true`, `removeComments: false`. ESM uses `moduleResolution: "Bundler"`. Types config: `declaration`, `declarationMap`, `emitDeclarationOnly`. `test:types` compiles with `--strict --esModuleInterop --skipLibCheck --module NodeNext --moduleResolution NodeNext --target ES2022`.

### 4.4 Repository structure

```
faultkit/
├── .agents/skills/faultkit/SKILL.md   # repo copy of the skill (identical to skills/), CLI fallback source
├── .editorconfig                      # utf-8, lf, 2 spaces, final newline, trim (not for *.md)
├── .github/
│   ├── CODEOWNERS                     # * @Sahil-coder-30
│   ├── ISSUE_TEMPLATE/                # bug_report.yml, feature_request.yml, config.yml
│   ├── PULL_REQUEST_TEMPLATE.md
│   ├── copilot-instructions.md        # FaultKit block for Copilot (older text, see §7)
│   ├── dependabot.yml
│   └── workflows/ci.yml, publish.yml
├── .gitignore                         # node_modules, dist, *.js.map, *.tsbuildinfo, .DS_Store, logs, .env*, docs/DECISION_LOG.md
├── .nvmrc                             # 22
├── CHANGELOG.md  CODE_OF_CONDUCT.md  CONTRIBUTING.md  LICENSE  README.md  SECURITY.md
├── PROJECT_CONTEXT.md                 # this file
├── assets/logo.svg
├── bin/faultkit.js, bin/faultguard.js
├── examples/01-express-production/server.ts
│   02-structured-logging-tracing/logging.ts
│   03-domain-custom-errors/customErrors.ts
│   04-framework-agnostic/fastify-or-lambda.ts
├── package.json  package-lock.json
├── skills/faultkit/SKILL.md           # shipped skill
├── src/types.ts sanitize.ts AppError.ts errors.ts coerce.ts format.ts logger.ts express.ts fetch.ts index.ts
├── tests/unit.js cli.test.js logger.test.js features_v1_1.test.js fixes_v1_2.test.js
│   stress_logger_standalone.test.js stress_errorhandler_standalone.test.js stress_combined_e2e.test.js
│   express.test.ts index.test.ts                       # typecheck-only
│   e2e/runner.js server.js 01..04_*.test.js 05_esm_consumer.test.mjs
│   adversarial/runner.js 01..22_*.test.(js|ts)
└── tsconfig.cjs.json tsconfig.esm.json tsconfig.types.json
```

Not in git: `dist/` (built), `docs/DECISION_LOG.md` (local only; a copy sits in the project's shared files `Error_Handler/docs/DECISION_LOG.md`).

### 4.5 Public API surface (exact exports, verified from `dist` on 2026-12-21)

- **`faultkit`** runtime exports (36): `AppError`, `BadGatewayError`, `BadRequestError`, `ConflictError`, `ContentFilteredError`, `ContextWindowExceededError`, `DEFAULT_REDACT_KEYS`, `ErrorCode`, `ForbiddenError`, `GatewayTimeoutError`, `InsufficientCreditsError`, `InternalServerError`, `LlmProviderDownError`, `MessageProcessingFailedError`, `ModelNotFoundError`, `ModelRateLimitError`, `NotFoundError`, `RateLimitError`, `ServiceUnavailableError`, `TokenExpiredError`, `TokenInvalidError`, `UnauthorizedError`, `UnprocessableEntityError`, `ValidationError`, `coerceToAppError`, `createAppErrorSerializer`, `createLogger`, `errorCodeFromStatus`, `formatError`, `logger`, `normalizeRequestId`, `sanitizeDetails`, `toErrorResponse`, `toErrorStatus`, `toHttpResponse`, `withFaultkit`.
- **`faultkit`** types: `ErrorCodeValue`, `StandardErrorCode`, `ErrorPayload`, `ErrorResponse`, `ErrorCoercer`, `AppErrorOptions`, `AppErrorJSONOptions`, `FormatErrorOptions`, `HttpErrorResponse`, `WithFaultkitOptions`, `Logger`, `LogFn`, `LogLevel`, `DestinationStream`, `RedactOptions`, `ChildLoggerOptions`, `FaultKitPinoOptions`, `FaultKitLoggerOptions`, `FaultGuardLoggerOptions`.
- **`faultkit/express`**: `createExpressErrorHandler`, `createNotFoundHandler`, `asyncHandler`; types `ErrorHandlerOptions`, `ErrorHandlerLogger` (`{ warn(arg1: any, ...args: any[]): void; error(...): void }`), `LoggerStyle`, `NotFoundHandlerOptions`.
- **`faultkit/logger`**: `DEFAULT_REDACT_KEYS`, `logger`, `createAppErrorSerializer`, `createLogger` and logger types.
- Not exported: `readSafe`, `readSafeString`, `setOwn`, `MAX_REQUEST_ID_LENGTH` (exported from `sanitize.ts` but not re-exported from the index), `CoercedError`.

### 4.6 Data models and API contracts

- Error contract: F-01. Codes: F-02. Classes: F-04. Option shapes: F-07, F-11, F-14, F-15.
- `HttpErrorResponse = { statusCode: number /* 400-599 */; body: ErrorResponse; error: AppError }`.
- Mapping table of third-party errors: F-05. `details` shapes produced: Zod/Joi/Mongoose validation → `{ "<dotted.path>": ["msg", ...] }` (`_root` for empty path; message fallback `"Invalid value"`); Mongo duplicate → `keyValue` object (e.g. `{ "email": "a@b.com" }`) or `keyPattern`; CastError → `{ path, value }`; Prisma P2002 → `{ fields: [...] }`; P2003 → `{ field }`; P2000 → `{ field: column }`; Postgres → `null`; 502 from SDK → `null`.
- Database schemas, HTTP endpoints of its own, state stores: none (it is a library). The e2e test server (`tests/e2e/server.js`) defines test-only routes.

### 4.7 Auth, security, environment variables, secrets

| Name | Where read | Effect |
|---|---|---|
| `NODE_ENV` | `format.ts` (per call), `AppError.format` fallback, `express.ts` (`includeStackInLog` default at factory time; `isProduction` per request via format) | `"production"` turns on masking and (Express) removes stacks from logs |
| `LOG_LEVEL` | `logger.ts` at `createLogger` | log level; invalid → `"info"` + warning |
| `SERVICE_NAME` | `logger.ts` at `createLogger` | `service` field, default `"api"` |
| `NO_COLOR` | CLI | disables ANSI colors |
| `NPM_TOKEN` (GitHub secret) | `publish.yml` | npm auth for publishing |

Security model summary: never send stacks; mask 5xx in production; distrust unknown 4xx (502); generic messages for Postgres and JSON errors; redact 206 secret paths in logs; drop query strings from logged paths; validate request IDs (no CRLF/header injection); prototype-pollution-safe maps; memory caps; never-throw readers; CLI refuses symlinks and never overwrites without `--force`. Vulnerability reports: private GitHub advisories (`SECURITY.md`). Supply chain: `npm publish --provenance` with `id-token: write`.

No third-party APIs are called by faultkit at runtime.

### 4.8 Infra / deployment

- Distribution only: npm registry. Versions on npm: `0.0.0-stage` (2026-10-05 19:27 UTC), `1.0.0` (2026-10-05 19:32), `1.0.1` (2026-10-05 20:39), `1.1.0` (2026-10-06 05:38), `1.2.0` (2026-11-12 16:10), `1.2.1` (2026-11-12 16:18), `2.0.0` (2026-11-28 15:53). Git tags: `v1.2.0` (`77cf33b`), `v2.0.0` (`ae49cb7`). GitHub Releases: `v2.0.0`, `v1.2.0`.
- Tarball contents: `dist/**` (cjs, esm, types, source maps), `bin/**`, `skills/**`, `examples/**`, `CHANGELOG.md`, plus npm defaults (`package.json`, `README.md`, `LICENSE`).

### 4.9 AI / LLM elements

- faultkit contains no model calls. Its AI-specific parts are:
  1. AI error classes and codes (F-04): `ContextWindowExceededError`, `ModelRateLimitError`, `LlmProviderDownError`, `InsufficientCreditsError`, `ContentFilteredError`, `ModelNotFoundError`.
  2. The 502 rule (ADR-026), designed around AI SDK errors (OpenAI, Gemini, NVIDIA) that carry upstream 4xx statuses and API key fragments.
  3. The agent skill and CLI (F-16, F-18). The skill is the "prompt" shipped to coding agents. Its 10 rules are listed in §9.3.
- Socket.io example event names used in docs: `"agent:invoke"`, `"agent:error"`, `"prompt"`.

---

## 5. Design System, UX & Aesthetic Guidelines

faultkit has no UI. Its "UX" is the developer experience: the error contract, messages, logs, CLI output and docs.

### 5.1 Developer-experience rules

- **Contract first.** Clients switch on `error.code`, never on message text. Messages are for humans.
- **Message tone:** 4xx messages are written for end users (polite, actionable, full sentences ending with a period, e.g. "Your session has expired. Please sign in again."). 5xx messages are written for developers because they are masked in production (SKILL: "So write 5xx messages for developers and 4xx messages for end users.").
- **Honesty:** messages and docs must not promise behaviour the package does not have ("Our team has been notified" was removed; `Retry-After` claim removed; marketing claims removed from README in 1.2.1).
- **Request IDs** are surfaced to users as a support reference ("Show `error.requestId` to users as a support reference"; Loki query example `{service="api"} |= "<requestId>"`).
- **Validation `details`** are form-bindable: `{ field: [messages] }`.
- **Logs:** one JSON line per entry, ISO timestamps, `level` numeric (Pino), `service`, `pid`, `hostname`; errors logged as `logger.error({ err }, "what failed")`; log message prefix `[AppError] <Name>: <message>`; no `pino-pretty` in production.

### 5.2 CLI look and feel

- Emoji status prefixes (see F-16), banner with 🛡️, completion with ✨.
- Menu glyphs: pointer `❯` (cyan), selected `◉` (green), unselected `◯`, confirmation `✔ Agents: ...`. Hidden cursor during menu (`\x1b[?25l`), restored after.
- Colors: ANSI 2 (dim), 36 (cyan), 32 (green); only on TTY and without `NO_COLOR`.

### 5.3 Brand / logo

- `assets/logo.svg`, 256×256 viewBox, title "faultkit", description "An isometric kit box with a gold wrench emblem on its lid and a glowing fault crack held inside its walls." Transparent background.
- Palette in the SVG: oranges `#FB923C`, `#F97316`, `#EA580C`, `#C2410C`, `#9A3412`; golds/yellows `#FDE047`, `#F59E0B`, `#FFFBEB`; violets/indigos `#C7D2FE`, `#DDD6FE`, `#A78BFA`; white `#FFFFFF`.
- README header: centered logo (128×128) from `raw.githubusercontent.com`, title, tagline "Typed errors, one JSON error contract, and safe structured logging for Node.js and TypeScript.", badges (CI, npm version, downloads, types, node, license).

### 5.4 Documentation style (README, CHANGELOG, commits, DECISION_LOG)

- Plain, short, factual sentences; standard npm README order; tables for options and mappings; code examples that compile (examples typechecked in CI).
- CHANGELOG sections: Added / Fixed / Changed, plus "Upgrading from N.x" for majors with before/after code.
- DECISION_LOG entry shape: **Context**, **Decision**, **Alternatives** (with why each lost), **Result** (with numbers). Newest at top.

### 5.5 Learning-guide design (artifact F-24)

- Layout: sticky left "phase rail" on desktop, single reading column max 780px, stacks on phones (breakpoint 900px).
- Fonts: Bricolage Grotesque (display), Inter (body), JetBrains Mono (code/labels).
- Light tokens: `--bg #f4f6f9`, `--surface #ffffff`, `--fg #141922`, `--muted #566070`, `--line #dde2ea`, `--accent #c2410c`, `--accent-soft #fdeee5`, `--ok #0f766e`, `--warn #a16207`, code background `#0f141c`. Dark mode tokens provided (`--accent #ff8547`, `--bg #0e1117`).
- Labels: green "Fact", amber "Assumption", orange "Opinion". "Done check" line at the end of each phase. FAQ answers in English with a Copy button; rest in Hinglish.

### 5.6 Explicit DO NOTs and taste preferences

- Do not send `err.toJSON()` or `err.message` to clients (skips masking).
- Do not `new AppError(...)` (abstract).
- Do not import Express helpers from the root entry.
- Do not put secrets or PII in `details` of 4xx errors (they are sent as is).
- Do not write async `errorCoercer`s.
- Do not hand-write try/catch around Prisma/Zod just to translate errors.
- Do not add runtime dependencies (CLI must stay dependency-free; runtime has only `pino`).
- Do not promise features in docs or messages that the code does not deliver.
- Do not ship a breaking change to the contract without a major version and an upgrade guide.
- Owner's communication taste: Hinglish (Hindi in Latin script + English), friendly mentor tone ("bhai"), file:line proof for every claim, small code examples, diagrams, clear Fact/Assumption/Opinion labels, no overclaiming.

---

## 6. Discussion Archive, Pivots & Nuanced Context

### 6.1 Timeline of the project

| Date (IST) | Event |
|---|---|
| 2026-10-05/06 (UTC 10-05 19:27 → 10-06 05:38) | Initial build in one night: OpenAPI contract, Pino logging, adversarial suites (`22ef8b1`); author/license/URLs; rename to `@sahilsharma30/faultguard` then `faultkit`; dual bins and agent skills; logger docs; Mongoose coercion, distributed request IDs, non-HTTP formatters, AI error codes and classes. npm 1.0.0, 1.0.1, 1.1.0. |
| 2026-10-06 | CI and publish workflows; CI badge; matrix 20/22 → 22/24/26; Copilot instructions and frontend integration examples docs (`ad6bdc6`). |
| 2026-11-03 | v1.2.0 hardening commit (`77cf33b`), large bug-fix list (ADR-009 to ADR-017). Published 2026-11-12. |
| 2026-11-12 | README rewrite, 1.2.1. |
| 2026-11-13 | Repo renamed to `faultkit`, logo, community files, Dependabot merges (Express 5, TS 7). |
| 2026-11-27 11:32–11:40 | Agent skill work: README install guide, native Claude Code skill target, interactive menu, skill rewrite. |
| 2026-11-27 12:17 | Next.js / AI-provider integration review fixes (502 rule, JSON 400, Postgres, `withFaultkit`, faultguard skill deleted, honest message). |
| 2026-11-27 12:28 | Decision log made local-only. |
| 2026-11-27 12:44 | Adversarial suites 15–22, 82 bugs fixed. |
| 2026-11-27 12:54 | Release commit 2.0.0. |
| 2026-11-28 13:50–13:52 | Logger type decoupling + edge-case hardening; TS 7 test fix; tagged `v2.0.0`; npm publish 15:53 UTC. |
| 2026-11-30 | Learning walkthrough with the owner (§6.3). |
| 2026-12-04, 2026-12-20 | Dependabot `@types/node` bumps (#5, #6). |
| 2026-12-21 | This handoff document. |

### 6.2 The Next.js integration review (2026-11-27) — the biggest pivot

The package was integrated into a real Next.js app that calls AI providers (Gemini, NVIDIA). A review rated faultkit 7/10 and listed six issues (High: SDK 4xx leak; Medium: JSON 500, Postgres unmapped; Low: two conflicting skills, no Next.js adapter, dishonest default message). Each was verified by reading `src/coerce.ts` and running a probe script. This changed the trust model from "trust any status" to an allow list, and produced 2.0.0. The user-visible consequence that justified it: a wrong AI provider key logged every user out because the frontend followed faultkit's own documented pattern (logout on `UNAUTHORIZED`).

### 6.3 The adversarial campaign (2026-11-27)

Eight new adversarial files (15–22) were written to attack prototype pollution, Express lifecycle, `withFaultkit`, logger redaction, SDK/ORM coercion, dual packaging, CLI filesystem/TTY attacks and concurrency. 544 run, 462 passed, 82 failed; every failure was triaged against the source and all 82 were real bugs, including one introduced an hour earlier (`code in PG_ERRORS`). This established the working style: write hostile tests first, read every failure against the source, fix at the root (e.g. one `setOwn` helper instead of key filters).

### 6.4 Owner learning walkthrough (2026-11-30, earlier thread "learning walkthrough")

- **Request (paraphrased from Hinglish):** after launch, people were asking the owner what the package is, how it works, why it was built, how it differs from a normal global error handler, and for usage examples. The owner knows development but wanted confidence, and asked to be taught the whole package: folder structure, every decision, and how to build a package.
- **Delivered:** the Field Guide (F-24), built by reading the whole codebase and probing real outputs from the built package. Also flagged two weak spots (Mongo duplicate key values reach the client; "works everywhere" likely false on edge runtimes, untested).
- **Q: "How does our code decide the status code?"** Answer: three places in order: the class you threw (custom classes pass status to `super()`; invalid statuses normalized by `normalizeAppError`, 404.5 floors to 404, NaN/"abc"/700 → 500); otherwise the `coerce.ts` ladder (Zod/Joi/Mongoose → 400, Mongo 11000 → 409, CastError → 400, Prisma P2002 → 409 / P2025 → 404, JSON SyntaxError → 400, Postgres 23505 → 409 / 22P02 → 400, trusted status → same, SDK 4xx → 502, else 500); finally `safeHttpStatus` clamps to 400–599. One line: "class tells → otherwise coerce guesses → format guarantees it is valid".
- **Q: "How do I add faultkit to my existing server?"** Answer (assumed Express): (1) `npm install faultkit`; (2) remove the old handler, add `app.use(createNotFoundHandler())` and `app.use(createExpressErrorHandler({ generateRequestId: true }))` after all routes (order matters); (3) replace `res.status(...).json(...)` with throws such as `throw new NotFoundError("User not found")`, `ValidationError` or `UnauthorizedError`; let Prisma/Mongoose/Zod errors throw; (4) Express 4 needs `asyncHandler`, Express 5 does not; (5) set `NODE_ENV=production` so 500 messages are hidden. Optional: use `logger` instead of `console.log`; frontend switches on `error.code`. Offered to write Fastify/Next.js/NestJS setups or to look at the main server file (not taken up).
- **Request:** code-level understanding (how classes are made and exposed, class fundamentals, why this folder structure, how each function works) "so I can handle code-level questions in an interview", with good diagrams. Delivered as Part 2 (D1–D6).

### 6.5 Mental models and domain knowledge established

- **Operational vs non-operational:** operational = expected, user-facing (bad input, missing record) → show message, `warn`; non-operational = bug or outage → mask in prod, `error`.
- **Hospital reception analogy** (guide Phase 01): whatever happens inside the OT, the family at reception gets one safe, calm message; the full detail goes into the internal register. Reception = faultkit, register = logger.
- **"An SDK's 401 describes your server's call to the upstream, not the user's request"** → 502.
- **Dual package hazard** and the `Symbol.for` brand.
- **Express identifies error middleware by arity 4**; `next(null)` means no error and `next("route")` skips.
- **`JSON.stringify` passes the property key to `toJSON`.**
- **`in` matches inherited keys; use own-property checks for lookups from untrusted strings.**
- **`existsSync` follows symlinks; use `lstat`.**
- **Pino redaction paths** cannot start with bracket syntax.
- Design patterns present in the code (guide D5): inheritance/template base class, factory functions, closures, adapter, higher-order function/decorator (`asyncHandler`, `withFaultkit`), strategy/hooks (`errorCoercer`, `onError`, `getRequestId`), chain of checks (coerce ladder), registry (`_registerFormatter`, `Symbol.for`), singleton (`logger`), defensive never-throw programming.
- Unspoken assumption: users run on Node (not edge runtimes) — see §7.

---

## 7. Known Issues, Bugs, Gotchas & Tech Debt

### 7.1 Open issues (not fixed as of 2026-12-21)

| # | Issue | Detail | Severity / status |
|---|---|---|---|
| K-01 | Mongo duplicate key leaks values to clients | Step 2e puts `keyValue` (e.g. `{"email":"a@b.com"}`) in `details` of an operational 409, which is sent to the client in production. Postgres path deliberately hides values. Inconsistent, and can confirm "this email is registered". | Open. Fix idea `[PROPOSED/UNDECIDED]`: send field names only. Contract-visible change. |
| K-02 | Mongoose `CastError` echoes the raw `value` | `details: { path, value }` sends user input back. Not discussed before; low risk but similar to K-01. | Open, not discussed. |
| K-03 | Edge runtimes probably unsupported by the root import | `import "faultkit"` creates the Pino logger at load (`logger.ts` last line) and imports `node:util`, `node:os`, `node:crypto`. README says "Works everywhere" and `withFaultkit` docs mention Cloudflare Workers. Untested assumption. | Open, needs verification. |
| K-04 | JSON `SyntaxError` shortcut | Any `SyntaxError` with "JSON" in the message → 400, including server-side parse failures of upstream responses. Marked `shortcut:` in `src/coerce.ts`. Workaround: `errorCoercer`. | Known limit, accepted. |
| K-05 | Node version mismatch | `engines >=18`, publish on 20, CI 22/24/26, CONTRIBUTING says 22+. Node 18/20 behaviour is not tested in CI. | Open. Proposal: add 18/20 to matrix or raise `engines`. |
| K-06 | `generateRequestId` default differs | Express handler default `false`; `withFaultkit` always generates a UUID. | By design so far, but undocumented as a deliberate choice. |
| K-07 | Stale `.github/copilot-instructions.md` | Still says the masked message is "An unexpected error occurred. Our team has been notified." (line ~168) and uses the old pre-rewrite skill text, though the 2.0.0 release commit says Copilot instructions were updated to 2.0.0 (only the version line was). | Open doc debt. Regenerate with `node bin/faultkit.js init --target copilot --force` in the repo. |
| K-08 | `SECURITY.md` supported versions stale | Says `1.2.x` supported, `< 1.2` not. 2.0.0 is current and contains security fixes. | Open doc debt. |
| K-09 | CHANGELOG / DECISION_LOG missing `6a1cc51` | Logger type decoupling and edge-case hardening (2026-11-28) are in the `v2.0.0` tag but not described in CHANGELOG 2.0.0 or DECISION_LOG. CHANGELOG dates 2.0.0 as 2026-11-27; npm publish was 2026-11-28. | Open doc debt. |
| K-10 | DECISION_LOG adversarial count outdated | Says 550/550; current is 568/568. | Doc debt. |
| K-11 | Async `errorCoercer` silently ignored | Only a one-time process warning. | By design. |
| K-12 | `toJSON()` is unmasked | Anyone calling `err.toJSON()` for responses bypasses masking. Documented in README and SKILL rule 5. | By design, documented. |
| K-13 | Postgres detection heuristic | `severity` or `hint` in the object, or name `PostgrestError`/`DatabaseError`. A non-Postgres error with those properties and a matching code would be mapped. | Accepted. |
| K-14 | Plain-object throws are trusted | `throw { status: 401 }` keeps 401. Intended ("nobody throws a literal by accident"). | By design. |
| K-15 | Express `includeStackInLog` default read once | Computed when `createExpressErrorHandler` is called, while `isProduction` is evaluated per request. Changing `NODE_ENV` after startup affects masking but not stack logging. | Minor gotcha. |
| K-16 | README Lambda/Hono heading | Section "AWS Lambda and Hono" shows only a Lambda example. | Cosmetic. |
| K-17 | Default generic message duplicated in three files | `AppError.ts`, `format.ts`, `express.ts` each define `DEFAULT_GENERIC_MESSAGE`. Must change together. | Tech debt. |
| K-18 | `MAX_REQUEST_ID_LENGTH` not re-exported | Exported from `sanitize.ts` only; not public. | Minor. |

### 7.2 Bugs fixed (history)

**v1.0.1 (2026-10-05):** `bin` paths normalized for a clean npm publish.

**v1.2.0 (2026-11-03 commit, 2026-11-12 publish):**
- Coerced errors lost original stack and `cause` → `adoptOrigin`.
- `instanceof AppError` false across CJS/ESM copies; AppError-shaped errors from older copies became `BAD_REQUEST` → `Symbol.for` brand, step 2a.
- AppError with NaN/Infinity/string/out-of-range status exposed with a null status → non-operational 500.
- Async `errorCoercer` turned every error into 500 and left an unhandled rejection → ignored safely.
- `sanitizeDetails` marked shared (non-circular) objects as `[Circular]` → ancestor-set with `finally` delete; Map, Set, Error, Date, depth, hostile getters handled.
- `JSON.stringify(appError)` with BigInt details threw → sanitized.
- `null` options crashed `toErrorResponse`, `createLogger`, the Express handler; `logger: null` crashed every request.
- Invalid `LOG_LEVEL` crashed at import; crash safety lost after `logger.level` changes; custom serializers dropped the AppError serializer; base fields mismatched docs; frozen errors not serialized.
- Express: Winston got object-first args; `includeStackInLog: false` did not remove stacks; numeric `req.id` ignored; request IDs unvalidated; errors after headers sent not logged; query string logged; dev 500 details mismatched.
- CLI: unknown options and FS errors did not exit cleanly; outdated blocks could not be updated.
- Types did not resolve under `moduleResolution: "node"`.

**2.0.0 (2026-11-27/28):** the six review issues (ADR-026 to ADR-031) and the 82 adversarial findings, including: Postgres `in` lookup on `"toString"`; `__proto__`/`toString`/`constructor` field names in Zod/Joi/Mongoose; `sanitizeDetails` prototype change via `__proto__`; memory blow-up from huge arrays/Buffers; branded foreign AppError with throwing getters crashing `toHttpResponse`; invalid `statusCode` not falling back to `status`; cross-realm SDK errors trusted; `asyncHandler` falsy/`"route"`/`"router"` throws; async `onError` `unhandledRejection` (Express and `withFaultkit`); `withFaultkit` with `null` options or hostile `req`; logger redaction gaps (`set-cookie`, `x-api-key`, `clientSecret`, `privateKey`, case variants, deep nesting such as Axios `err.config.headers`); throwing getter or BigInt in `details` dropping the whole log line; frozen errors losing `cause`; child logger losing valid bindings when one binding throws; CLI writing through dangling symlinks; repeated `--target` dropping earlier values; no raw mode crashing the menu; `toJSON(key)` from `JSON.stringify` setting `requestId: "err"`/`"0"`. Then `6a1cc51`: per-segment symlink walk in the CLI and further edge-case hardening, +18 adversarial checks.

**Test infra:** TS 7 needed `types: ['node']` in Suite 20's consumer tsconfig (`ae49cb7`). CLI version test now reads `package.json` instead of expecting `v1.`.

### 7.3 Fragile parts and gotchas for maintainers

- **Tests run against `dist/`.** Always `npm run build` before running tests, or you test stale code.
- **Keep `skills/faultkit/SKILL.md` and `.agents/skills/faultkit/SKILL.md` identical.** Suite 11 (`11_agent_skill_audit`) audits the skill; update the skill whenever public behaviour changes.
- **Circular import guard:** `AppError.ts` must only `import type` from `format.ts`; `format.ts` registers itself with `AppError._registerFormatter`. Do not add a runtime import from AppError to format.
- **`sanitize.ts` must keep zero internal imports.**
- **Every property read on a thrown value must be safe** (`readSafe`/`get`); every map from untrusted keys must use `setOwn`; every lookup by untrusted key must use `hasOwnProperty`.
- **Express handler arity must stay 4** even though `next` is rarely used.
- **Pino redaction path syntax:** keys with `-` need bracket syntax and cannot be top-level paths.
- **`.js` extensions in TS imports** are required for the ESM build.
- **The ladder order matters** (e.g. Joi check before Mongoose because both use `name === "ValidationError"`; foreign AppError check before library checks; trusted-status check after DB checks).
- **Breaking-change sensitivity:** anything visible in the response (status, code, message for 4xx, details shape) is public API.
- **npm cannot republish a version** (reason for 1.2.1).

### 7.4 Performance

- Stress suites (`test:stress`) and adversarial Suite 22 (concurrency, leak and latency) cover load behaviour. No specific bottleneck has been reported. Memory caps (ADR-034) bound worst-case serialization cost.

---

## 8. Plans, Roadmap & Exact Current State

### 8.1 Where we left off

- **Last code change:** `ae49cb7` (2026-11-28), tagged `v2.0.0`, published to npm as `2.0.0` on 2026-11-28. Since then only Dependabot `@types/node` bumps (#5 on 2026-12-04, #6 on 2026-12-20) landed on `main`.
- **Last non-code work:** 2026-11-30 learning walkthrough and Field Guide (Part 1 + Part 2). The owner was told to start reading at D1 and to ask about any function not understood; no follow-up questions arrived after that.
- **This session (2026-12-21):** wrote and committed this `PROJECT_CONTEXT.md` to `main`.
- **Half-done work:** none in the code. `CHANGELOG.md` has an empty `## [Unreleased]` section. No open PRs or issues on GitHub (all six PRs closed, all Dependabot).

### 8.2 Immediate next steps (ordered, none started)

1. `[PROPOSED/UNDECIDED]` Owner to confirm ADR-047: keep DECISION_LOG context in this public file or trim it.
2. `[PROPOSED/UNDECIDED]` Fix doc debt: regenerate `.github/copilot-instructions.md` (K-07); update `SECURITY.md` supported versions to `2.x` (K-08); add a CHANGELOG/DECISION_LOG note for `6a1cc51` and correct counts (K-09, K-10).
3. `[PROPOSED/UNDECIDED]` Decide on Mongo duplicate-key `details` (K-01): field names only vs keep values. If changed, it alters client-visible `details` → needs a CHANGELOG entry and a decision on whether it is breaking.
4. `[PROPOSED/UNDECIDED]` Resolve Node support (K-05): add 18.x and 20.x to the CI matrix, or raise `engines` (raising is breaking).
5. `[PROPOSED/UNDECIDED]` Verify edge runtime behaviour (K-03) with a real Workers/Edge test, then either document "Node runtime only" or make the root import edge-safe (e.g. lazy logger creation).
6. `[PROPOSED/UNDECIDED]` Add Postgres `23502` (not-null violation) mapping as the learning exercise suggested.

### 8.3 Short-term and long-term roadmap

No roadmap has been written or discussed. Candidate backlog items come only from §2 F-26 and §7.1. Long-term ideas: Not yet discussed.

### 8.4 Open questions and unresolved blockers

- ADR-047 (public exposure of decision-log details).
- K-01 Mongo values policy.
- K-03 edge runtime support claim.
- K-05 supported Node versions.
- Whether `withFaultkit` and the Express handler should share the same `generateRequestId` default (K-06).
- Reasons for early decisions (ADR-001 to ADR-008) were never recorded.

---

## 9. Working Rules, Conventions & Glossary

### 9.1 Code conventions

- TypeScript `strict`. Source in `src/`, one responsibility per file, layered imports (§4.2).
- Relative imports end in `.js`. Use `import type` for type-only imports.
- Error classes: `<SemanticName>Error`, thin wrappers that call `super(message, STATUS, ErrorCode.X, details, OPERATIONAL, options)`. Signature `(message?, details?, options?)`; only `ValidationError` is `(details?, message?, options?)`.
- Public functions that touch thrown values never throw. Use `readSafe` / `readSafeString` / local `get`, `setOwn`, `hasOwnProperty.call`, try/catch around user hooks, `Promise.resolve(hook()).catch(() => undefined)` for possibly-async hooks.
- Options parameters accept `null` (`options && typeof options === "object" ? options : {}`).
- Mark known shortcuts with a `shortcut:` code comment.
- File headers: `@file` and `@description` JSDoc blocks with design notes.
- `.editorconfig`: UTF-8, LF, 2-space indent, final newline, trim trailing whitespace (except Markdown).
- CLI stays plain CommonJS with no dependencies.

### 9.2 Process conventions

- **Commits:** Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `ci:`, `test:`, scopes like `feat(cli):`, `docs(skill):`, `feat(ai):`). Bodies explain why, often with bullet lists.
- **Before a PR / push:** `npm run typecheck`, `npm run build`, `npm run test:types`, `npm test`, `npm run test:adversarial`; `npm run test:stress` when touching the logger or Express handler.
- **PR template checklist:** checks pass; test that fails without the change; README updated if public behaviour changed; line under `Unreleased` in `CHANGELOG.md`; no breaking change to the JSON contract (or called out).
- **Versioning:** SemVer. Contract change, removed export, or changed class signature → major. Majors get an "Upgrading from N.x" CHANGELOG section with before/after code.
- **Releases:** bump `package.json` version, move Unreleased notes, publish a GitHub Release → `publish.yml` publishes with provenance. Tag format `vX.Y.Z`.
- **Decision log:** record Context / Decision / Alternatives / Result for every non-trivial decision in `docs/DECISION_LOG.md` (local only). Newest on top.
- **Bug triage style:** write adversarial tests, read each failure against the source, fix at the root, add regression checks.
- **Skill sync:** after any public behaviour change, update `skills/faultkit/SKILL.md`, copy to `.agents/skills/faultkit/SKILL.md`, and keep the "matches faultkit vX" line current.

### 9.3 Agent skill rules (the 10 rules shipped to coding agents)

1. `ValidationError` takes `details` first: `new ValidationError(fieldErrors, "message")`. Every other class takes `(message?, details?, options?)`.
2. Import Express helpers from `"faultkit/express"`, never from `"faultkit"`.
3. Mount order in Express: routes, then `createNotFoundHandler()`, then `createExpressErrorHandler()` last.
4. Never `new AppError(...)`. It is abstract. Use a built-in class or extend `AppError`.
5. Never send `err.toJSON()` or `err.message` to a client. Use `toHttpResponse(err)` or `toErrorResponse(err)`.
6. Never put secrets or PII in `details` of a 4xx error.
7. Keep the original error as `cause` when wrapping: `new ServiceUnavailableError("Payments down", null, { cause: err })`.
8. `errorCoercer` must be synchronous.
9. Log errors as `logger.error({ err }, "what failed")`, not `logger.error(err.message)`.
10. In Express 4, wrap async routes in `asyncHandler`.

### 9.4 Communication preferences (owner)

- Hinglish (Hindi in Latin script mixed with English), friendly mentor tone, file:line proof, small code examples, diagrams.
- Label claims as Fact / Assumption / Opinion; do not overclaim.
- Update the existing Field Guide rather than creating new guides.
- Public-facing text (README, FAQ answers, GitHub) stays in English.

### 9.5 Glossary

| Term | Meaning |
|---|---|
| **AppError** | Abstract base class for all faultkit errors. |
| **Error contract / envelope** | `{ success: false, error: { code, message, details, requestId? }, requestId? }`. |
| **ErrorCode** | Const object of 28 standard machine-readable codes. |
| **Operational error** | Expected, user-facing error (`isOperational: true`, usually 4xx): message and details shown, logged at `warn`. |
| **Non-operational error** | Bug or outage (`isOperational: false`, usually 5xx): masked in production, logged at `error`. |
| **Masking** | Replacing message with `genericServerErrorMessage` and details with `null` when `isProduction && !isOperational`. |
| **Coercion / coerce ladder** | `coerceToAppError`'s ordered checks that turn any thrown value into an `AppError`. |
| **CoercedError** | Internal `AppError` subclass for third-party statuses/codes. |
| **Trusted status** | A 4xx status faultkit keeps: `expose` boolean, Fastify `FST_*`, Hono `HTTPException`, or a non-Error plain object. |
| **502 rule** | Untrusted `Error` with a 4xx status → `502 BAD_GATEWAY`, non-operational. |
| **errorCoercer** | User's synchronous `(err) => unknown` hook that runs first. |
| **Request ID / correlation ID** | Validated ID from headers or `req`, echoed in body and `x-request-id` header. |
| **Brand** | `Symbol.for("faultkit.AppError")` marker for cross-copy `instanceof`. |
| **Dual package hazard** | Two copies (CJS + ESM, or two versions) of a package loaded in one process. |
| **Foreign AppError** | An AppError-shaped or branded object from another copy of faultkit. |
| **adoptOrigin** | Copies original `stack` and `cause` onto a coerced error. |
| **setOwn** | `Object.defineProperty` helper that makes `__proto__`-like keys plain data. |
| **Adversarial suite** | Test file that deliberately attacks the package with hostile input. |
| **Agent skill** | `SKILL.md` instructions for AI coding agents, installed by `npx faultkit init`. |
| **Target** | A CLI destination for the skill (`claude`, `codex`, `antigravity`, `agents`, `cursor`, `copilot`, `claude-md`, `all`, `auto`). |
| **Marker block** | Text between `<!-- BEGIN FAULTKIT INSTRUCTIONS -->` and `<!-- END FAULTKIT INSTRUCTIONS -->` in shared files. |
| **faultguard** | Former package name; still a CLI alias and a logger type alias. |
| **DECISION_LOG** | Local-only `docs/DECISION_LOG.md` decision record. |
| **Field Guide** | The owner's private Hinglish learning artifact. |
| **OT / register analogy** | Guide metaphor: reception (faultkit) vs internal register (logger). |
| **Loki** | Grafana Loki, the log store the JSON output is shaped for. |
| **PGRST116** | PostgREST "no rows" code → 404. |
| **P2002 / P2025 / P2003 / P2000** | Prisma unique / not found / foreign key / value too long. |
| **22P02 / 23505 / 23503** | Postgres invalid text representation / unique violation / foreign key violation. |
| **11000 / 11001** | MongoDB duplicate key. |

---

## 10. Completeness Audit

### 10.1 Context that may be missing, compacted or outside this document's sources

1. **The original build conversations (2026-10-05 to 2026-11-28)** in which faultkit was created and the 2.0.0 work was done are not available here. They are reconstructed only from commit messages, code comments, CHANGELOG and the DECISION_LOG. The DECISION_LOG itself states that reasons for everything before 2026-11-27 were not recorded (ADR-001 to ADR-008 rationales are partly inferred and marked so).
2. **The Next.js integration review document** (the 7/10 rating and six issues) is known only through the DECISION_LOG summary; the review text, the app, and the probe script are not available.
3. **The Field Guide** was read up to its FAQ data and Mermaid runtime script; the remaining ~70 lines are the diagram-rendering script, not content. Its content is summarised, not copied in full (it is ~1,100 lines of HTML).
4. **Interim adversarial results** of the 82-bug campaign (per-suite failures) are not recorded anywhere beyond the totals.
5. **Contents of individual test files** were not read line by line; the inventory lists names, purposes and counts.
6. **`examples/02` and `examples/03`** were not read in full; descriptions come from the README examples table and file headers.
7. **The project's coordinator chat** may hold context not linked from the walkthrough thread; only the walkthrough thread and project memory were read.

### 10.2 Ambiguities and contradictions needing confirmation

1. **Node support:** `engines >=18` vs CI 22/24/26 vs publish job 20.x vs CONTRIBUTING "22 or newer" vs `withFaultkit`'s design choice to support Node 18. Which is the real promise?
2. **2.0.0 date:** CHANGELOG and DECISION_LOG say 2026-11-27; the tagged commit and npm publish are 2026-11-28, and the tag includes `6a1cc51`, which neither document mentions.
3. **Adversarial totals:** DECISION_LOG 550; current 568.
4. **Copilot instructions:** the 2.0.0 commit says they were updated for 2.0.0, but the file still contains the pre-2.0.0 "Our team has been notified" message.
5. **SECURITY.md** lists 1.2.x as the supported line while 2.0.0 is current.
6. **"Works everywhere" / Cloudflare Workers** in README and `fetch.ts` docs vs likely Node-only root import (untested).
7. **Mongo `keyValue` in client `details`** vs the stated principle (Postgres path) that user values are not sent to clients.
8. **Private vs public decision log** (ADR-032 vs this file, ADR-047).
9. **v1.2.0 dates:** commit 2026-11-03, CHANGELOG and npm 2026-11-12.
10. **Original naming history:** whether `faultguard` was ever published unscoped is unknown (only the `0.0.0-stage` faultkit version predates 1.0.0 on npm).

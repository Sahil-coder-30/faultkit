# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.0.0] - 2026-11-27

Security and hardening release with two breaking changes. See "Upgrading from 1.x" below.

### Upgrading from 1.x

1. **Custom errors with a 4xx `status`.** An `Error` with a 4xx `status` or `statusCode` and no `expose` flag now returns 502 `BAD_GATEWAY` instead of its own status. If you throw your own errors this way, either extend `AppError` (recommended) or set `expose = true`:

   ```ts
   // Before: returned 404 in 1.x, returns 502 in 2.0
   throw Object.assign(new Error("Not found"), { status: 404 });

   // After
   throw new NotFoundError("Not found");
   // or
   throw Object.assign(new Error("Not found"), { status: 404, expose: true });
   ```

   Errors from `http-errors`, body-parser, Koa, Fastify (`FST_*`), Hono `HTTPException` and plain objects are not affected.

2. **`toJSON` with a string.** `err.toJSON("req-1")` no longer sets the request ID. Use `err.toJSON({ requestId: "req-1" })`.

3. **Agent skill.** Run `npx faultkit init --force` to refresh the installed skill.

### Added

- `withFaultkit(handler, options?)` for fetch-style handlers (Next.js App Router, Bun, Workers). Catches throws, logs them, handles the request ID and returns the JSON contract.
- Postgres and Supabase mapping: `22P02` → 400, `23505` and `23503` → 409, `PGRST116` → 404. Raw database messages are not sent to the client.
- A `SyntaxError` from `JSON.parse` (for example `await req.json()` on a broken body) now maps to 400 `BAD_REQUEST` instead of 500.
- `npx faultkit init` shows an arrow-key menu to pick your coding agents (Claude Code, Codex, Antigravity), with detected agents ticked. No new dependencies. CI and `--yes` keep the auto-detect behavior.
- `--target codex` and `--target antigravity` write `.agents/skills/faultkit/SKILL.md`, the folder both agents read.
- `npx faultkit init --target claude` installs the skill as a Claude Code skill in `.claude/skills/faultkit/SKILL.md`. Auto-detect does this when a `.claude/` folder exists, and `--target all` includes it.

### Fixed

Found by new adversarial suites 15 to 22 (550 checks).

- Postgres mapping crashed on codes like `"toString"`: the lookup used `in`, which matches inherited keys.
- Zod, Joi and Mongoose errors on fields named `__proto__`, `toString` or `constructor` became 500s, or replaced the details object's prototype. Field maps now use own properties only.
- `sanitizeDetails` could change the output's prototype through a `__proto__` key. Arrays are capped at 1000 items, and Buffers and typed arrays become `"[Binary: N bytes]"`, so one large value cannot blow up memory.
- A branded `AppError` from another copy with throwing getters could crash `toHttpResponse` and the Express handler. Its fields are now read once through the foreign-error path.
- Error status falls back to `status` when `statusCode` is not a valid HTTP error status.
- SDK errors from another realm (`vm`, iframes) are now treated as untrusted too.
- `asyncHandler` turned a thrown `null`, `false`, `0`, `""`, `"route"` or `"router"` into "no error" or a route skip. They now reach the error handler as 500.
- An async `onError` hook that rejects no longer causes an `unhandledRejection` (Express handler and `withFaultkit`).
- `withFaultkit` accepts `null` options and still logs when `req` is missing or hostile.
- Logger: redaction now covers `set-cookie`, `x-api-key`, `clientSecret`, `privateKey`, capitalized variants and deeper nesting (Axios `err.config.headers`). Error `details` are sanitized, so a throwing getter or BigInt no longer drops the whole log line. Frozen errors keep their `cause`. A child logger keeps its valid bindings when one binding throws.
- CLI: refuses to write through a symlink, supports repeated `--target` flags, and falls back to auto-detect when the terminal has no raw mode.

### Changed

- **Security:** a third-party `Error` with a 4xx `status` is trusted only when it is meant for the client: `expose: true` (http-errors, body-parser, Koa), Fastify `FST_*` codes, Hono `HTTPException`, or a plain object. Other errors, such as an OpenAI or Gemini SDK error with the provider's 400 or 401, now become a non-operational 502 `BAD_GATEWAY`. Before, the provider's status and raw message (which can include part of an API key) reached the client, and a provider 401 looked like the user's session had ended.
- **Breaking:** `AppError#toJSON` no longer accepts a request ID string. `JSON.stringify` passes the property key there, so `JSON.stringify({ err })` used to add `requestId: "err"`. Use `toJSON({ requestId })`.
- Default masked 5xx message is now "An unexpected error occurred. Please try again later." The old text claimed the team was notified, which faultkit does not do.
- Rewrote the agent skill (`skills/faultkit/SKILL.md`). Every signature, option and mapping is checked against the source. New: the full Express options table (`onError`, `generateRequestId`, `logger: false` and more), recipes for Fastify, Hono, Next.js, Lambda and Socket.io, the third-party error mapping table with `details` shapes, the logger options, a production masking table, testing and refactoring guides. Removed a link to an example that does not exist and the claim that `RateLimitError` sets `Retry-After`.
- Removed the outdated `faultguard` agent skill. It told agents to send `err.toJSON()` to clients, which the `faultkit` skill forbids. The `faultguard` CLI alias still works.
- **CLI:** the old `--target claude` behavior (a faultkit block in `CLAUDE.md`) is now `--target claude-md`. `--target all` no longer writes to `CLAUDE.md`.

- README: full guide to installing the agent skill with `npx faultkit init` (targets, files written, options, updating after an upgrade, manual install).

## [1.2.1] - 2026-11-12

### Changed

- Rewrote the README as a standard npm package README. No code changes.

## [1.2.0] - 2026-11-12

Bug-fix and hardening release. No breaking changes to the response contract.

### Fixed

- Coerced errors keep the original stack trace and `cause`.
- `instanceof AppError` works across duplicate package copies (CJS and ESM).
- An invalid `LOG_LEVEL` no longer crashes the app at import time.
- Logger crash safety survives `logger.level` changes. Custom serializers no longer drop the `AppError` serializer.
- Express: `logger: null` no longer crashes, Winston is detected, `includeStackInLog: false` really hides stacks, request IDs are validated, and a numeric `req.id` is used.
- `sanitizeDetails` no longer marks shared objects as `[Circular]`. `JSON.stringify(appError)` with BigInt details no longer throws.
- Types resolve under `moduleResolution: "node"`.

### Added

- Prisma, Zod, Joi and Mongoose `DocumentNotFoundError` coercion. More statuses mapped to `ErrorCode`.
- `toHttpResponse`, `createNotFoundHandler`, `asyncHandler`, `GatewayTimeoutError`, `BadGatewayError` and `MessageProcessingFailedError`.
- Every error class accepts `details` and `{ cause }`.

### Changed

- Dev mode Express responses now include 500 `details`. Production still hides them.
- Default log lines include `pid` and `hostname`.
- 413 maps to `PAYLOAD_TOO_LARGE` instead of `BAD_REQUEST`.

## [1.1.0] - 2026-10-06

### Added

- Mongoose coercion, distributed `requestId` support and non-HTTP formatters.
- First-class AI error classes and AI error codes.
- Logger and observability API reference.
- GitHub Actions CI and npm publish workflows.

## [1.0.1] - 2026-10-05

### Fixed

- Normalized `bin` paths in `package.json` for a clean npm publish.

## [1.0.0] - 2026-10-05

### Added

- First release: typed error classes, the OpenAPI-style JSON error contract, Express middleware, Pino structured logging, the `faultkit` CLI and agent skills.

[Unreleased]: https://github.com/Sahil-coder-30/faultkit/compare/v2.0.0...HEAD
[2.0.0]: https://github.com/Sahil-coder-30/faultkit/compare/v1.2.1...v2.0.0
[1.2.1]: https://github.com/Sahil-coder-30/faultkit/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/Sahil-coder-30/faultkit/releases/tag/v1.2.0
[1.1.0]: https://www.npmjs.com/package/faultkit/v/1.1.0
[1.0.1]: https://www.npmjs.com/package/faultkit/v/1.0.1
[1.0.0]: https://www.npmjs.com/package/faultkit/v/1.0.0

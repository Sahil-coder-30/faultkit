# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `npx faultkit init` shows an arrow-key menu to pick your coding agents (Claude Code, Codex, Antigravity), with detected agents ticked. No new dependencies. CI and `--yes` keep the auto-detect behavior.
- `--target codex` and `--target antigravity` write `.agents/skills/faultkit/SKILL.md`, the folder both agents read.
- `npx faultkit init --target claude` installs the skill as a Claude Code skill in `.claude/skills/faultkit/SKILL.md`. Auto-detect does this when a `.claude/` folder exists, and `--target all` includes it.

### Changed

- Rewrote the agent skill (`skills/faultkit/SKILL.md`). Every signature, option and mapping is checked against the source. New: the full Express options table (`onError`, `generateRequestId`, `logger: false` and more), recipes for Fastify, Hono, Next.js, Lambda and Socket.io, the third-party error mapping table with `details` shapes, the logger options, a production masking table, testing and refactoring guides. Removed a link to an example that does not exist and the claim that `RateLimitError` sets `Retry-After`.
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

[Unreleased]: https://github.com/Sahil-coder-30/faultkit/compare/v1.2.1...HEAD
[1.2.1]: https://github.com/Sahil-coder-30/faultkit/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/Sahil-coder-30/faultkit/releases/tag/v1.2.0
[1.1.0]: https://www.npmjs.com/package/faultkit/v/1.1.0
[1.0.1]: https://www.npmjs.com/package/faultkit/v/1.0.1
[1.0.0]: https://www.npmjs.com/package/faultkit/v/1.0.0

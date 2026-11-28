/**
 * @file tests/adversarial/12_type_level.test.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * ADVERSARIAL SUITE 12: TYPESCRIPT COMPILE-TIME TYPE TESTS
 * ─────────────────────────────────────────────────────────────────────────────
 * Validates TypeScript compiler guarantees:
 * 1. AppError cannot be directly instantiated (abstract class)
 * 2. Readonly properties cannot be mutated
 * 3. ErrorCodeValue accepts open union of standard codes and arbitrary custom strings
 * 4. ValidationError requires details as first argument
 * 5. createExpressErrorHandler options typing
 */

import {
  AppError,
  BadRequestError,
  ValidationError,
  UnauthorizedError,
  TokenExpiredError,
  TokenInvalidError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  UnprocessableEntityError,
  RateLimitError,
  InternalServerError,
  MessageProcessingFailedError,
  BadGatewayError,
  ServiceUnavailableError,
  GatewayTimeoutError,
  ContextWindowExceededError,
  ModelRateLimitError,
  LlmProviderDownError,
  InsufficientCreditsError,
  ContentFilteredError,
  ModelNotFoundError,
  ErrorCode,
  coerceToAppError,
  errorCodeFromStatus,
  toErrorStatus,
  toHttpResponse,
  toErrorResponse,
  formatError,
  sanitizeDetails,
  normalizeRequestId,
  withFaultkit,
  logger,
  createLogger,
  createAppErrorSerializer,
  DEFAULT_REDACT_KEYS,
  type ErrorCodeValue,
  type StandardErrorCode,
  type ErrorPayload,
  type ErrorResponse,
  type ErrorCoercer,
  type FormatErrorOptions,
  type HttpErrorResponse,
  type AppErrorOptions,
  type WithFaultkitOptions,
  type Logger,
  type LogLevel,
  type FaultKitLoggerOptions,
} from "../../src/index.js";
import {
  createExpressErrorHandler,
  createNotFoundHandler,
  asyncHandler,
  type ErrorHandlerOptions,
  type ErrorHandlerLogger,
  type LoggerStyle,
  type NotFoundHandlerOptions,
} from "../../src/express.js";
import {
  logger as subpathLogger,
  createLogger as subpathCreateLogger,
  DEFAULT_REDACT_KEYS as subpathRedactKeys,
} from "../../src/logger.js";

// ── 1. Abstract Base Class Guard ─────────────────────────────────────────────
// @ts-expect-error Cannot create an instance of an abstract class.
const illegalInstantiation = new AppError("Direct base", 500, ErrorCode.INTERNAL_SERVER_ERROR);

// ── 2. Readonly Invariant Guards ─────────────────────────────────────────────
const notFound = new NotFoundError("Not found");
// @ts-expect-error Cannot assign to 'statusCode' because it is a read-only property.
notFound.statusCode = 500;
// @ts-expect-error Cannot assign to 'errorCode' because it is a read-only property.
notFound.errorCode = "ANOTHER_CODE";
// @ts-expect-error Cannot assign to 'isOperational' because it is a read-only property.
notFound.isOperational = false;

// ── 3. Open Union String Autocompletion & Custom Codes ────────────────────────
// Standard enum value assigned to ErrorCodeValue
const validStandardCode: ErrorCodeValue = ErrorCode.RATE_LIMIT_EXCEEDED;

// Arbitrary custom string literal assigned WITHOUT 'as any' or 'as unknown'
const validCustomCode: ErrorCodeValue = "MY_CUSTOM_DISTRIBUTED_TX_TIMEOUT";

// ── 4. ValidationError Signature Guard ───────────────────────────────────────
// Details is required as first argument
const validValidation = new ValidationError({ email: ["Invalid"] }, "Custom message");

// ── 5. ErrorHandler Options Type Contract ────────────────────────────────────
const validOptions: ErrorHandlerOptions = {
  includeStackInLog: false,
  genericServerErrorMessage: "Custom safe message",
  includeRequestId: true,
  requestIdHeader: "x-correlation-id",
  getRequestId: (req) => req.headers["x-custom-trace"] as string,
  errorCoercer: (err: unknown) => {
    if (err && typeof err === "object" && "isPrisma" in err) {
      return new BadRequestError("Database format error");
    }
    return err;
  },
};

const handler = createExpressErrorHandler(validOptions);
const notFoundMw = createNotFoundHandler({ message: (req) => `Missing ${req.path}` });
const wrappedRoute = asyncHandler(async (_req, res) => {
  res.json({ ok: true });
});

// ── 6. All Concrete Subclasses + Cause Options ──────────────────────────────
const rootCause = new Error("root");
const allErrors: AppError[] = [
  new BadRequestError("msg", { a: 1 }, { cause: rootCause }),
  new ValidationError({ field: ["err"] }, "msg", { cause: rootCause }),
  new UnauthorizedError(undefined, null, { cause: rootCause }),
  new TokenExpiredError(),
  new TokenInvalidError(),
  new ForbiddenError(),
  new NotFoundError(),
  new ConflictError(),
  new UnprocessableEntityError(),
  new RateLimitError(undefined, { retryAfterSeconds: 30 }),
  new InternalServerError(),
  new MessageProcessingFailedError(),
  new BadGatewayError(),
  new ServiceUnavailableError(),
  new GatewayTimeoutError(),
  new ContextWindowExceededError(),
  new ModelRateLimitError(),
  new LlmProviderDownError(),
  new InsufficientCreditsError(),
  new ContentFilteredError(),
  new ModelNotFoundError(),
];

// ── 7. Formatting, Coercion, Sanitization, Fetch & Logger Subpath Types ─────
const coerced: AppError = coerceToAppError(new Error("x"), (e) => e);
const statusNum: number | undefined = toErrorStatus("404");
const mappedCode: ErrorCodeValue = errorCodeFromStatus(418);
const httpResp: HttpErrorResponse = toHttpResponse(coerced, { requestId: 123, isProduction: true });
const errResp: ErrorResponse = toErrorResponse(coerced, { genericServerErrorMessage: "safe" });
const aliasedResp: ErrorResponse = formatError(coerced);
const cleanDetails: unknown = sanitizeDetails({ a: 1n });
const reqIdStr: string | undefined = normalizeRequestId(42);

const fetchHandler = withFaultkit(
  async (_req: Request, ctx: { params: { id: string } }) => Response.json({ id: ctx.params.id }),
  {
    logger,
    isProduction: true,
    onError: (_err, _req, _orig) => {},
  }
);
const fetchNullLoggerHandler = withFaultkit(async (_req: Request) => new Response("ok"), { logger: null });
const fetchRespPromise: Promise<Response> = fetchHandler(new Request("http://localhost/"), { params: { id: "1" } });

const customLogger: Logger = createLogger({ service: "orders", level: "debug" as LogLevel, redact: [...DEFAULT_REDACT_KEYS] });
const subpathLog: Logger = subpathCreateLogger({ base: null });
const serializer = createAppErrorSerializer({ includeStack: false });

// @ts-expect-error withFaultkit options omit requestId
const badFetchOpts: WithFaultkitOptions = { requestId: "should-fail" };

// @ts-expect-error loggerStyle rejects invalid literal
const badStyle: LoggerStyle = "invalid-style";

// @ts-expect-error ErrorResponse.success is strictly literal false
const badEnvelope: ErrorResponse = { success: true, error: { code: "OK", message: "ok", details: null } };

// Export dummy value to ensure file is treated as a module
export const typeCheckPassed = {
  handler,
  notFoundMw,
  wrappedRoute,
  allErrors,
  statusNum,
  mappedCode,
  httpResp,
  errResp,
  aliasedResp,
  cleanDetails,
  reqIdStr,
  fetchNullLoggerHandler,
  fetchRespPromise,
  customLogger,
  subpathLog,
  subpathLogger,
  subpathRedactKeys,
  serializer,
  badFetchOpts,
  badStyle,
  badEnvelope,
};

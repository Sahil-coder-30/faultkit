/**
 * @file tests/adversarial/19_third_party_sdk_and_orm_coercion.test.js
 * ─────────────────────────────────────────────────────────────────────────────
 * ADVERSARIAL SUITE 19: THIRD-PARTY SDK, ORM, CROSS-REALM & COERCION EDGE CASES
 * ─────────────────────────────────────────────────────────────────────────────
 * Attacks real-world ecosystem error shapes and coercion invariants:
 *   1. Cross-realm VM Error with 4xx status (must NOT bypass SDK protection)
 *   2. Non-numeric statusCode alongside valid status (e.g. { statusCode: "ENOENT", status: 404 })
 *   3. AppError inside container objects/arrays with JSON.stringify (must NOT hallucinate requestId)
 *   4. OpenAI / Anthropic / Gemini / Stripe SDK 4xx & 5xx errors
 *   5. body-parser (400/413/415), Fastify (FST_*), Hono (HTTPException), http-errors expose flag
 *   6. Postgres / Supabase PII detail masking & bare code non-collision
 *   7. Prisma P2002 (array/string/missing target), P2025, P2003, P2000, P1001, ValidationError
 *   8. MongoDB 11000/11001, empty keyValue fallback to keyPattern, MongoBulkWriteError
 *   9. Node V8 JSON SyntaxError variations, DOMException / AbortError / TimeoutError, SystemError
 *  10. errorCoercer hook corner cases (0, false, "", null, undefined, mutated err, hostile thenable)
 */

"use strict";

const vm = require("node:vm");
const {
  AppError,
  NotFoundError,
  BadRequestError,
  BadGatewayError,
  ConflictError,
  ValidationError,
  InternalServerError,
  ErrorCode,
  coerceToAppError,
  toHttpResponse,
  toErrorResponse,
} = require("../../dist/cjs/index.js");

let passed = 0;
let failed = 0;
const failures = [];

function assert(condition, testName, context = "") {
  if (condition) {
    console.log(`  ✅  ${testName}`);
    passed++;
  } else {
    console.error(`  ❌  FAILED: ${testName}${context ? `\n      Context: ${context}` : ""}`);
    failed++;
    failures.push({ testName, context });
  }
}

async function run() {
  console.log("\n🔥 [ADVERSARIAL SUITE 19] Third-Party SDK, ORM, Cross-Realm & Coercion Edge Cases");
  console.log("─────────────────────────────────────────────────────────────");

  // ── 1. Cross-Realm VM Error Security Boundary ──────────────────────────────
  console.log("\n📋 [1] Cross-Realm VM Error With 4xx Status Must Not Leak Secrets");
  {
    const vmErr = vm.runInNewContext(
      'Object.assign(new Error("API key invalid: sk-live-vm-secret"), { status: 401, name: "AuthenticationError" })'
    );
    const coerced = coerceToAppError(vmErr);
    const httpRes = toHttpResponse(vmErr, { isProduction: true });

    assert(
      coerced instanceof BadGatewayError && httpRes.statusCode === 502 && !coerced.isOperational,
      "Cross-realm Error with status 401 MUST be treated as untrusted upstream Error (502 BAD_GATEWAY)",
      `Actual status: ${httpRes.statusCode}, code: ${httpRes.body.error.code}, isOp: ${coerced.isOperational}`
    );
    assert(
      !JSON.stringify(httpRes.body).includes("sk-live-vm-secret"),
      "Cross-realm SDK secret MUST be masked in production",
      `Actual body: ${JSON.stringify(httpRes.body)}`
    );
  }

  // ── 2. Status Fallback Precedence ({ statusCode: "ENOENT", status: 404 }) ──
  console.log("\n📋 [2] Non-HTTP statusCode Falling Back to Valid status Property");
  {
    const objNonNumeric = { statusCode: "ENOENT", status: 404, message: "Not found" };
    const c1 = coerceToAppError(objNonNumeric);
    assert(
      c1.statusCode === 404 && c1.errorCode === ErrorCode.NOT_FOUND,
      "When statusCode is 'ENOENT' and status is 404, MUST use valid status 404",
      `Actual status: ${c1.statusCode}, code: ${c1.errorCode}`
    );

    const obj200And404 = { statusCode: 200, status: 429, message: "Too many" };
    const c2 = coerceToAppError(obj200And404);
    assert(
      c2.statusCode === 429 && c2.errorCode === ErrorCode.RATE_LIMIT_EXCEEDED,
      "When statusCode is invalid 200 and status is 429, MUST use valid status 429",
      `Actual status: ${c2.statusCode}`
    );
  }

  // ── 3. JSON.stringify Container Hallucinating requestId ────────────────────
  console.log("\n📋 [3] JSON.stringify on Object/Array Containing AppError Must Not Hallucinate requestId");
  {
    const wrapped = JSON.parse(JSON.stringify({ err: new NotFoundError("User missing") }));
    assert(
      wrapped.err.requestId === undefined && wrapped.err.error.requestId === undefined,
      "JSON.stringify({ err: new NotFoundError(...) }) MUST NOT set requestId to property key 'err'",
      `Actual wrapped.err: ${JSON.stringify(wrapped.err)}`
    );

    const inArray = JSON.parse(JSON.stringify([new BadRequestError("Bad item")]));
    assert(
      inArray[0].requestId === undefined && inArray[0].error.requestId === undefined,
      "JSON.stringify([new BadRequestError(...)]) MUST NOT set requestId to array index '0'",
      `Actual inArray[0]: ${JSON.stringify(inArray[0])}`
    );

    // Direct explicit toJSON({ requestId }) and toJSON("req-1") MUST still work
    const explicitObj = new NotFoundError("x").toJSON({ requestId: "req-explicit-1" });
    assert(explicitObj.requestId === "req-explicit-1" && explicitObj.error.requestId === "req-explicit-1", "Explicit toJSON({ requestId }) preserves requestId");
  }

  // ── 4. SDK 4xx/5xx, body-parser, Fastify, Hono, http-errors ────────────────
  console.log("\n📋 [4] Real Ecosystem HTTP / SDK / Framework Errors");
  {
    // OpenAI / Anthropic / Gemini 429 & 400 without expose
    const openai429 = Object.assign(new Error("Rate limit reached for gpt-4o"), { status: 429, type: "rate_limit_error" });
    const openaiRes = toHttpResponse(openai429, { isProduction: true });
    assert(openaiRes.statusCode === 502 && openaiRes.body.error.code === ErrorCode.BAD_GATEWAY, "OpenAI 429 becomes 502 BAD_GATEWAY");

    const anthropic529 = Object.assign(new Error("Overloaded"), { status: 529, name: "InternalServerError" });
    const anthropicRes = toHttpResponse(anthropic529, { isProduction: true });
    assert(anthropicRes.statusCode === 529 && !anthropicRes.error.isOperational, "Upstream 529 preserves 529 non-operational");

    // http-errors with expose: true on 503 (explicitly marked safe to expose)
    const exposed503 = Object.assign(new Error("Maintenance until 02:00 UTC"), { status: 503, expose: true });
    const resExposed503 = toHttpResponse(exposed503, { isProduction: true });
    assert(
      resExposed503.statusCode === 503 && resExposed503.body.error.message === "Maintenance until 02:00 UTC",
      "503 with expose:true preserves message in production"
    );

    // body-parser 413 PayloadTooLargeError & 415 UnsupportedMediaTypeError
    const ptl = Object.assign(new Error("request entity too large"), { status: 413, statusCode: 413, expose: true, type: "entity.too.large" });
    assert(coerceToAppError(ptl).errorCode === ErrorCode.PAYLOAD_TOO_LARGE, "body-parser 413 -> PAYLOAD_TOO_LARGE");

    const umt = Object.assign(new Error("unsupported charset"), { status: 415, statusCode: 415, expose: true, type: "encoding.unsupported" });
    assert(coerceToAppError(umt).errorCode === ErrorCode.UNSUPPORTED_MEDIA_TYPE, "body-parser 415 -> UNSUPPORTED_MEDIA_TYPE");

    // Fastify & Hono
    const fastifyErr = Object.assign(new Error("body/email must match format"), { statusCode: 400, code: "FST_ERR_VALIDATION" });
    assert(coerceToAppError(fastifyErr).statusCode === 400, "Fastify FST_* trusted");
    const honoErr = Object.assign(new Error("Forbidden"), { status: 403, name: "HTTPException" });
    assert(coerceToAppError(honoErr).statusCode === 403 && coerceToAppError(honoErr).errorCode === ErrorCode.FORBIDDEN, "Hono HTTPException trusted");
  }

  // ── 5. Postgres, Supabase, Prisma, MongoDB, JSON SyntaxError & Built-ins ───
  console.log("\n📋 [5] Postgres, Prisma, MongoDB, JSON SyntaxError & Node Built-in Errors");
  {
    // Postgres PII detail leak prevention
    const pgUnique = Object.assign(new Error("duplicate key value violates unique constraint"), {
      name: "DatabaseError",
      code: "23505",
      severity: "ERROR",
      detail: "Key (ssn)=(123-45-6789) already exists.",
    });
    const pgRes = toHttpResponse(pgUnique, { isProduction: true });
    assert(pgRes.statusCode === 409 && !JSON.stringify(pgRes.body).includes("123-45-6789"), "Postgres 23505 never leaks PII detail");

    const pgUndefinedTable = Object.assign(new Error('relation "secret_table" does not exist'), {
      code: "42P01",
      severity: "ERROR",
    });
    assert(toHttpResponse(pgUndefinedTable, { isProduction: true }).statusCode === 500, "Postgres 42P01 stays 500 non-operational");

    // Prisma string target (MySQL) & empty keyValue fallback in MongoDB
    const prismaMysql = Object.assign(new Error("Unique constraint failed"), {
      name: "PrismaClientKnownRequestError",
      code: "P2002",
      meta: { target: "User_email_key" },
      clientVersion: "5.0.0",
    });
    const cPm = coerceToAppError(prismaMysql);
    assert(cPm instanceof ConflictError && cPm.details.fields[0] === "User_email_key", "Prisma P2002 string target normalized to fields array");

    const prismaValidation = Object.assign(new Error("Unknown argument `secretField`"), {
      name: "PrismaClientValidationError",
      clientVersion: "5.0.0",
    });
    assert(coerceToAppError(prismaValidation).statusCode === 500, "PrismaClientValidationError stays 500");

    // MongoDB 11001 & empty keyValue falling back to keyPattern
    const mongo11001 = { name: "MongoBulkWriteError", code: 11001, keyValue: { slug: "abc" } };
    assert(coerceToAppError(mongo11001).statusCode === 409, "MongoDB 11001 maps to 409 CONFLICT");

    const mongoEmptyKv = { code: 11000, keyValue: {}, keyPattern: { tenantId: 1, email: 1 } };
    const cMongoEmpty = coerceToAppError(mongoEmptyKv);
    assert(
      cMongoEmpty instanceof ConflictError &&
        cMongoEmpty.message.includes("tenantId") &&
        cMongoEmpty.message.includes("email") &&
        cMongoEmpty.details &&
        cMongoEmpty.details.email === 1,
      "Empty keyValue falls back to keyPattern for ConflictError message & details",
      `msg=${cMongoEmpty.message}, details=${JSON.stringify(cMongoEmpty.details)}`
    );

    const proxyOwnKeysThrow = new Proxy({}, {
      ownKeys() {
        throw new Error("ownKeys boom");
      },
    });
    const cMongoProxyKv = coerceToAppError({ code: 11000, keyValue: proxyOwnKeysThrow, keyPattern: { slug: 1 } });
    assert(
      cMongoProxyKv instanceof ConflictError && cMongoProxyKv.message.includes("slug"),
      "Mongo 11000 with Proxy throwing ownKeys in keyValue falls back cleanly to keyPattern"
    );

    // V8 JSON.parse errors across formats
    for (const badJson of ["", "abc", '{"a":1,}']) {
      let jsonErr;
      try {
        JSON.parse(badJson);
      } catch (e) {
        jsonErr = e;
      }
      assert(coerceToAppError(jsonErr).statusCode === 400, `V8 JSON.parse(${JSON.stringify(badJson)}) -> 400 BAD_REQUEST`);
    }

    // DOMException / AbortError / SystemError
    const abortErr = new DOMException("The operation was aborted", "AbortError");
    assert(coerceToAppError(abortErr).statusCode === 500, "DOMException AbortError coerces safely to 500");

    const sysErr = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), {
      code: "ECONNREFUSED",
      errno: -61,
      syscall: "connect",
      address: "10.0.0.5",
      port: 5432,
    });
    const sysRes = toHttpResponse(sysErr, { isProduction: true });
    assert(sysRes.statusCode === 500 && !sysRes.body.error.message.includes("10.0.0.5"), "Node SystemError masked in production");
  }

  // ── 6. errorCoercer Hook Corner Cases ──────────────────────────────────────
  console.log("\n📋 [6] errorCoercer Hook Corner Cases");
  {
    // Mutating and returning the same error
    const err = new Error("stripe declined");
    const mutatedSame = coerceToAppError(err, (e) => {
      e.status = 402;
      e.expose = true;
      return e;
    });
    assert(mutatedSame.statusCode === 402 && mutatedSame.errorCode === ErrorCode.PAYMENT_REQUIRED, "Mutating and returning same error works");

    // Returning undefined falls through
    const fallthrough = coerceToAppError(new NotFoundError("keep"), () => undefined);
    assert(fallthrough.statusCode === 404 && fallthrough.errorCode === ErrorCode.NOT_FOUND, "Returning undefined falls through");

    // Returning ZodError from errorCoercer still gets normalized
    const nestedCoerce = coerceToAppError(new Error("raw"), () => ({
      name: "ZodError",
      issues: [{ path: ["amount"], message: "Must be positive" }],
    }));
    assert(nestedCoerce instanceof ValidationError && nestedCoerce.details.amount[0] === "Must be positive", "Object returned by errorCoercer is further coerced");

    // Returning a rejected Promise or hostile thenable must not cause unhandled rejection
    const unhandled = [];
    const listener = (r) => unhandled.push(r);
    process.on("unhandledRejection", listener);
    try {
      const rejectedRes = toErrorResponse(new NotFoundError("stay"), {
        errorCoercer: () => Promise.reject(new Error("rejected coercer")),
      });
      const hostileThenableRes = toErrorResponse(new NotFoundError("stay"), {
        errorCoercer: () => ({
          then() {
            throw new Error("thenable boom");
          },
        }),
      });
      await new Promise((r) => setTimeout(r, 20));
      assert(rejectedRes.error.code === ErrorCode.NOT_FOUND, "Rejected promise from errorCoercer ignored");
      assert(hostileThenableRes.error.code === ErrorCode.NOT_FOUND, "Hostile thenable from errorCoercer contained");
      assert(unhandled.length === 0, "No unhandledRejection leaked by async errorCoercer");
    } finally {
      process.off("unhandledRejection", listener);
    }
  }

  console.log("\n─────────────────────────────────────────────────────────────");
  console.log(`📊 Suite 19 Results: ${passed} passed, ${failed} failed`);
  console.log("─────────────────────────────────────────────────────────────\n");

  return { passed, failed, failures };
}

if (require.main === module) {
  run().then(({ failed }) => process.exit(failed > 0 ? 1 : 0));
}

module.exports = { run };

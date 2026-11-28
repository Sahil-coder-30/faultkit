/**
 * @file tests/adversarial/18_logger_redaction_and_resilience.test.js
 * ─────────────────────────────────────────────────────────────────────────────
 * ADVERSARIAL SUITE 18: LOGGER REDACTION LEAKS, SERIALIZER & CHILD SAFETY
 * ─────────────────────────────────────────────────────────────────────────────
 * Attacks structured logging under production threat models:
 *   1. Secret redaction gaps in DEFAULT_REDACT_KEYS (Cookie, set-cookie, x-api-key,
 *      case variants, array-nested cookies, clientSecret/privateKey, 4-level Axios errors)
 *   2. AppError serializer preserving metadata when err.details has throwing getter
 *   3. Precision preservation for huge BigInts in logged error details
 *   4. Frozen AppError preserving cause in serializer fallback
 *   5. wrapSafeChild preserving valid bindings (requestId) when sibling nested binding throws
 *   6. Invalid LOG_LEVEL env, customLevels + useOnlyCustomLevels, runtime level changes,
 *      multi-arg formatting with hostile objects, throwing custom logMethod hooks
 */

"use strict";

const { Writable } = require("node:stream");
const {
  BadRequestError,
  ServiceUnavailableError,
  createLogger,
  createAppErrorSerializer,
  DEFAULT_REDACT_KEYS,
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

function capture(options = {}) {
  const entries = [];
  const raw = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      const str = chunk.toString();
      raw.push(str);
      for (const line of str.split("\n")) {
        if (!line.trim()) continue;
        try {
          entries.push(JSON.parse(line));
        } catch {
          entries.push({ __parseError: line });
        }
      }
      cb();
    },
  });
  return { log: createLogger(options, stream), entries, raw };
}

async function run() {
  console.log("\n🔥 [ADVERSARIAL SUITE 18] Logger Redaction Leaks, Serializer & Child Safety");
  console.log("─────────────────────────────────────────────────────────────");

  // ── 1. Redaction Security Audit ────────────────────────────────────────────
  console.log("\n📋 [1] Secret Redaction Audit (Headers, Cookies, Case Variants, 4-Level Nesting)");
  {
    const { log, entries } = capture();

    log.info(
      {
        req: {
          headers: {
            Cookie: "session=SECRET_CAP_COOKIE",
            "set-cookie": "auth=SECRET_SET_COOKIE",
            "x-api-key": "SECRET_HEADER_API_KEY",
          },
        },
        items: [{ cookie: "SECRET_ARRAY_COOKIE" }],
        session: { cookie: "SECRET_NESTED_COOKIE" },
        user: {
          Token: "SECRET_CAP_TOKEN",
          Secret: "SECRET_CAP_SECRET",
          ApiKey: "SECRET_CAP_APIKEY",
          clientSecret: "SECRET_CLIENT_SECRET",
          privateKey: "-----BEGIN PRIVATE KEY-----SECRET",
        },
        deep: {
          session: {
            auth: {
              token: "SECRET_4LEVEL_TOKEN",
            },
          },
        },
      },
      "Sensitive payload"
    );

    const line = JSON.stringify(entries[0]);
    const secretChecks = [
      ["SECRET_CAP_COOKIE", "req.headers.Cookie"],
      ["SECRET_SET_COOKIE", "req.headers['set-cookie']"],
      ["SECRET_HEADER_API_KEY", "req.headers['x-api-key']"],
      ["SECRET_ARRAY_COOKIE", "items[0].cookie"],
      ["SECRET_NESTED_COOKIE", "session.cookie"],
      ["SECRET_CAP_TOKEN", "user.Token"],
      ["SECRET_CAP_SECRET", "user.Secret"],
      ["SECRET_CAP_APIKEY", "user.ApiKey"],
      ["SECRET_CLIENT_SECRET", "user.clientSecret"],
      ["BEGIN PRIVATE KEY", "user.privateKey"],
      ["SECRET_4LEVEL_TOKEN", "4-level nested token"],
    ];

    for (const [needle, label] of secretChecks) {
      assert(
        !line.includes(needle),
        `Default redaction MUST hide ${label}`,
        `Secret leaked in log: ${line.slice(0, 300)}`
      );
    }

    // Axios-style error carrying config.headers.Authorization (4 levels: err -> config -> headers -> Authorization)
    const axiosErr = Object.assign(new Error("Request failed with status 401"), {
      config: {
        headers: {
          Authorization: "Bearer AXIOS_SECRET_JWT",
          "x-api-key": "AXIOS_SECRET_KEY",
        },
      },
    });
    log.error({ err: axiosErr }, "Axios upstream failure");
    const axiosLine = JSON.stringify(entries[1]);
    assert(
      !axiosLine.includes("AXIOS_SECRET_JWT") && !axiosLine.includes("AXIOS_SECRET_KEY"),
      "Logging Axios-like error MUST redact err.config.headers.Authorization and x-api-key",
      `Leaked Axios secrets in log: ${axiosLine.slice(0, 300)}`
    );
    assert(Array.isArray(DEFAULT_REDACT_KEYS) && DEFAULT_REDACT_KEYS.length > 0, "DEFAULT_REDACT_KEYS exported");
  }

  // ── 2. Serializer Metadata Preservation on Hostile Details & BigInt ────────
  console.log("\n📋 [2] AppError Serializer Resilience (Throwing Details, BigInt, Frozen Cause)");
  {
    const { log, entries } = capture();

    // 2a. AppError whose details contains a throwing getter MUST NOT wipe requestId/statusCode/errorCode!
    const bombDetails = { ok: "yes" };
    Object.defineProperty(bombDetails, "boom", {
      enumerable: true,
      get() {
        throw new Error("details getter exploded");
      },
    });
    const appErrWithBomb = new BadRequestError("Bad payload", bombDetails);
    log.error({ err: appErrWithBomb, requestId: "req-preserve-1" }, "Request failed");

    const e0 = entries[0];
    assert(
      e0 && e0.requestId === "req-preserve-1" && e0.err && e0.err.statusCode === 400 && e0.err.errorCode === "BAD_REQUEST",
      "Throwing getter inside err.details MUST NOT wipe requestId, statusCode, and errorCode from log entry",
      `Actual entry: ${JSON.stringify(e0)}`
    );

    // 2b. Huge BigInt in err.details MUST NOT silently lose precision
    const huge = 123456789012345678901234567890n;
    log.error({ err: new BadRequestError("BigInt precision", { wei: huge }) }, "BigInt log");
    const bigLine = JSON.stringify(entries[1]);
    assert(
      bigLine.includes("123456789012345678901234567890"),
      "Huge BigInt in err.details MUST preserve exact digits as string (not rounded float)",
      `Actual serialized err.details: ${JSON.stringify(entries[1] && entries[1].err && entries[1].err.details)}`
    );

    // 2c. Frozen AppError with { cause } MUST keep cause in serialized output
    const rootCause = new Error("TCP ECONNRESET");
    const frozenWithCause = Object.freeze(new ServiceUnavailableError("DB down", null, { cause: rootCause }));
    log.error({ err: frozenWithCause }, "Frozen with cause");
    const frozenEntry = entries[2];
    assert(
      frozenEntry && frozenEntry.err && frozenEntry.err.isAppError === true && frozenEntry.err.cause !== undefined,
      "Frozen AppError with { cause } MUST preserve cause in serialized error log",
      `Actual serialized err: ${JSON.stringify(frozenEntry && frozenEntry.err)}`
    );

    // 2d. Direct createAppErrorSerializer edge inputs
    const noStackSer = createAppErrorSerializer({ includeStack: false });
    const serApp = noStackSer(new BadRequestError("x"));
    assert(serApp.stack === undefined && serApp.statusCode === 400, "createAppErrorSerializer({ includeStack: false }) omits stack");
    assert(noStackSer(null).raw === null && noStackSer("str").raw === "str", "Serializer handles null & primitives");

    const { proxy: revoked, revoke } = Proxy.revocable(new Error("revoked"), {});
    revoke();
    const serRevoked = noStackSer(revoked);
    assert(typeof serRevoked === "object" && serRevoked !== null, "Serializer survives revoked Proxy without throwing");
  }

  // ── 3. Child Logger Nested Throwing Getter Preservation ───────────────────
  console.log("\n📋 [3] Child Logger Must Preserve requestId When Sibling Nested Binding Throws");
  {
    const { log, entries } = capture();

    const nestedBomb = {};
    Object.defineProperty(nestedBomb, "boom", {
      enumerable: true,
      get() {
        throw new Error("nested child trap");
      },
    });

    const reqLog = log.child({ requestId: "req-child-keep-42", nested: nestedBomb });
    reqLog.info("User checkout step");

    assert(
      entries[0] && entries[0].requestId === "req-child-keep-42",
      "logger.child() MUST preserve valid sibling bindings (requestId) even when a nested property throws",
      `Actual entry: ${JSON.stringify(entries[0])}`
    );

    // Other invalid child bindings must never crash
    let childThrew = false;
    try {
      const cNull = log.child(null);
      const cStr = log.child("bad");
      const cBig = log.child({ big: 900719925474099999999n });
      const circ = { a: 1 };
      circ.self = circ;
      const cCirc = log.child({ circ });
      cNull.info("ok-null");
      cStr.info("ok-str");
      cBig.info("ok-big");
      cCirc.info("ok-circ");
    } catch {
      childThrew = true;
    }
    assert(!childThrew, "logger.child() survives null, primitive, huge BigInt, and circular bindings");
  }

  // ── 4. Env Vars, Custom Levels, Multi-Arg Format & Throwing User Hook ──────
  console.log("\n📋 [4] Env Vars, Custom Levels, Runtime Level Mutation & Custom Hooks");
  {
    const origLevel = process.env.LOG_LEVEL;
    const origSvc = process.env.SERVICE_NAME;
    try {
      process.env.LOG_LEVEL = "NONEXISTENT_LEVEL";
      process.env.SERVICE_NAME = "env-orders-svc";

      const { log, entries } = capture();
      log.info("env test");
      assert(entries[0].service === "env-orders-svc", "SERVICE_NAME env applied");
      assert(log.level === "info", "Invalid LOG_LEVEL env falls back safely to 'info'");

      // useOnlyCustomLevels with invalid LOG_LEVEL env
      process.env.LOG_LEVEL = "debug";
      const customOnly = capture({
        pinoOptions: {
          customLevels: { audit: 35 },
          useOnlyCustomLevels: true,
        },
      });
      customOnly.log.audit("audit event");
      assert(customOnly.entries.length === 1 && customOnly.entries[0].msg === "audit event", "useOnlyCustomLevels survives incompatible LOG_LEVEL env");

      // Runtime level change to trace + multi-arg interpolation with throwing arg
      log.level = "trace";
      const trapArg = {
        get x() {
          throw new Error("arg boom");
        },
      };
      log.trace({ meta: 1 }, "hello %s", trapArg);
      log.fatal("fatal ok");
      assert(entries.length >= 2, "Logging after runtime level='trace' works across all levels without crash");

      // User custom logMethod hook that throws
      const hookCap = capture({
        pinoOptions: {
          hooks: {
            logMethod() {
              throw new Error("user logMethod hook crashed");
            },
          },
        },
      });
      hookCap.log.error("fallback msg");
      assert(
        hookCap.entries.length === 1 && hookCap.entries[0].logSerializationError === "user logMethod hook crashed",
        "Throwing custom pinoOptions.hooks.logMethod falls back cleanly"
      );

      // wrapSafeChild fallback with __proto__ + throwing getter must not mutate child prototype
      const { log: protoLog, entries: protoEntries } = capture();
      const hostileChildBindings = JSON.parse('{"__proto__":{"pollutedChild":true},"tenantId":"t-99"}');
      Object.defineProperty(hostileChildBindings, "boom", {
        enumerable: true,
        get() {
          throw new Error("child binding boom");
        },
      });
      const safeChild = protoLog.child(hostileChildBindings);
      safeChild.info("child ok");
      assert(
        ({}).pollutedChild === undefined &&
          protoEntries.length === 1 &&
          protoEntries[0].tenantId === "t-99" &&
          protoEntries[0].boom === "[Unreadable Property]",
        "wrapSafeChild fallback preserves tenantId and blocks __proto__ prototype mutation"
      );
    } finally {
      if (origLevel === undefined) delete process.env.LOG_LEVEL;
      else process.env.LOG_LEVEL = origLevel;
      if (origSvc === undefined) delete process.env.SERVICE_NAME;
      else process.env.SERVICE_NAME = origSvc;
    }
  }

  console.log("\n─────────────────────────────────────────────────────────────");
  console.log(`📊 Suite 18 Results: ${passed} passed, ${failed} failed`);
  console.log("─────────────────────────────────────────────────────────────\n");

  return { passed, failed, failures };
}

if (require.main === module) {
  run().then(({ failed }) => process.exit(failed > 0 ? 1 : 0));
}

module.exports = { run };

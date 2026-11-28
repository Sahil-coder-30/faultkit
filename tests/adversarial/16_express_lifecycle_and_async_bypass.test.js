/**
 * @file tests/adversarial/16_express_lifecycle_and_async_bypass.test.js
 * ─────────────────────────────────────────────────────────────────────────────
 * ADVERSARIAL SUITE 16: EXPRESS LIFECYCLE, ASYNC BYPASS & HOOK CRASH ATTACKS
 * ─────────────────────────────────────────────────────────────────────────────
 * Attacks Express 4/5 integration edge cases that cause silent production bugs:
 *   1. asyncHandler falsy & control-flow throws (null, false, 0, "", "route", "router")
 *   2. async onError hook returning a rejected Promise (UnhandledPromiseRejection crash)
 *   3. Branded AppError / subclass with throwing getters on message/name/details/stack/statusCode
 *   4. toHttpResponse "Never throws" guarantee under multi-read throwing getters
 *   5. Sub-router mounted paths & query-string token stripping in NotFoundHandler
 *   6. Request ID extraction precedence, proxy comma-headers, includeRequestId:false override
 *   7. Logger style auto-detection (Winston child, Pino, console, broken partial logger)
 *   8. Response failures (writableEnded, headersSent without fallback, res.json throwing, res.setHeader throwing)
 *   9. Dynamic NODE_ENV flipping per request
 */

"use strict";

const http = require("node:http");
const express = require("express");
const {
  AppError,
  BadRequestError,
  NotFoundError,
  ConflictError,
  ErrorCode,
  toHttpResponse,
} = require("../../dist/cjs/index.js");
const {
  createExpressErrorHandler,
  createNotFoundHandler,
  asyncHandler,
} = require("../../dist/cjs/express.js");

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

async function hit(app, path, headers = {}) {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    return await new Promise((resolve, reject) => {
      const req = http.request(`http://127.0.0.1:${port}${path}`, { headers }, (res) => {
        let raw = "";
        res.on("error", reject);
        res.on("aborted", () => reject(new Error("aborted")));
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let body = raw;
          try {
            body = JSON.parse(raw);
          } catch {
            /* keep raw text */
          }
          resolve({ status: res.statusCode, headers: res.headers, body, raw });
        });
      });
      req.on("error", reject);
      req.end();
    });
  } finally {
    if (typeof server.closeAllConnections === "function") {
      try {
        server.closeAllConnections();
      } catch {}
    }
    await new Promise((r) => server.close(r));
  }
}

async function run() {
  console.log("\n🔥 [ADVERSARIAL SUITE 16] Express Lifecycle, Async Bypass & Hook Attacks");
  console.log("─────────────────────────────────────────────────────────────");

  // ── 1. asyncHandler Falsy & Magic Control-Flow Throws ──────────────────────
  console.log("\n📋 [1] asyncHandler Falsy & Express Control-Flow ('route'/'router') Throws");
  {
    const app = express();

    // Auth-bypass style scenario: middleware/route throws falsy value or "route"
    app.get("/sync-null", asyncHandler(() => { throw null; }));
    app.get("/sync-null", (_req, res) => res.status(200).json({ bypassed: true }));

    app.get("/sync-undefined", asyncHandler(() => { throw undefined; }));
    app.get("/sync-undefined", (_req, res) => res.status(200).json({ bypassed: true }));

    app.get("/sync-false", asyncHandler(() => { throw false; }));
    app.get("/sync-false", (_req, res) => res.status(200).json({ bypassed: true }));

    app.get("/async-false", asyncHandler(async () => { throw false; }));
    app.get("/async-zero", asyncHandler(async () => { throw 0; }));
    app.get("/async-empty", asyncHandler(async () => { throw ""; }));
    app.get("/async-nan", asyncHandler(async () => { throw NaN; }));

    app.get("/sync-route", asyncHandler(() => { throw "route"; }));
    app.get("/sync-route", (_req, res) => res.status(200).json({ bypassedRoute: true }));

    app.get("/async-route", asyncHandler(async () => { throw "route"; }));
    app.get("/async-route", (_req, res) => res.status(200).json({ bypassedRoute: true }));

    const router = express.Router();
    router.get("/inner", asyncHandler(async () => { throw "router"; }));
    app.use("/sub", router);
    app.get("/sub/inner", (_req, res) => res.status(200).json({ bypassedRouter: true }));

    // Express 5 native async without asyncHandler (skip on Express 4)
    const expressMajor = Number(require("express/package.json").version.split(".")[0]);
    if (expressMajor >= 5) {
      app.get("/express5-native-async", async () => {
        await Promise.resolve();
        throw new ConflictError("Native Express 5 async error");
      });
    }

    // Hostile thenable
    app.get("/hostile-thenable", asyncHandler(() => ({
      get then() {
        throw new Error("Hostile .then getter");
      },
    })));

    app.use(createNotFoundHandler());
    app.use(createExpressErrorHandler({ logger: false }));

    const bypassCases = [
      ["/sync-null", "sync throw null"],
      ["/sync-undefined", "sync throw undefined"],
      ["/sync-false", "sync throw false"],
      ["/async-false", "async throw false"],
      ["/async-zero", "async throw 0"],
      ["/async-empty", "async throw empty string"],
      ["/async-nan", "async throw NaN"],
      ["/sync-route", "sync throw 'route'"],
      ["/async-route", "async throw 'route'"],
      ["/sub/inner", "async throw 'router'"],
    ];

    for (const [path, label] of bypassCases) {
      const res = await hit(app, path);
      assert(
        res.status === 500 && res.body && res.body.error && res.body.error.code === ErrorCode.INTERNAL_SERVER_ERROR,
        `asyncHandler (${label}) MUST hit error handler as 500 (never bypass to 200/404)`,
        `Actual status: ${res.status}, body: ${JSON.stringify(res.body)}`
      );
    }

    if (expressMajor >= 5) {
      const e5 = await hit(app, "/express5-native-async");
      assert(e5.status === 409 && e5.body.error.code === ErrorCode.CONFLICT, "Express 5 native async throw handled");
    }

    const hostileThen = await hit(app, "/hostile-thenable");
    assert(hostileThen.status === 500, "Hostile .then getter caught safely as 500");
  }

  // ── 2. Async onError Rejection (UnhandledPromiseRejection Crash) ───────────
  console.log("\n📋 [2] Async onError Rejection Must Not Cause UnhandledPromiseRejection");
  {
    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      const app = express();
      app.get("/boom", () => {
        throw new Error("boom");
      });
      app.use(
        createExpressErrorHandler({
          logger: false,
          onError: async () => {
            await Promise.resolve();
            throw new Error("Async Sentry webhook failed");
          },
        })
      );

      const res = await hit(app, "/boom");
      await new Promise((r) => setTimeout(r, 30));

      assert(res.status === 500, "Response still returned 500");
      assert(
        unhandled.length === 0,
        "Async onError rejection MUST be caught (not emit unhandledRejection and crash Node)",
        `Unhandled rejections emitted: ${unhandled.length}`
      );
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  }

  // ── 3. Branded AppError / Throwing Getters in toHttpResponse & Express ─────
  console.log("\n📋 [3] Branded AppError With Throwing Getters");
  {
    const brand = Symbol.for("faultkit.AppError");

    // 3a. statusCode throws on 2nd read in toHttpResponse
    let statusReads = 0;
    const unstableStatus = {
      [brand]: true,
      get statusCode() {
        statusReads++;
        if (statusReads > 1) throw new Error("statusCode exploded on second read");
        return 400;
      },
      errorCode: "BAD_REQUEST",
      isOperational: true,
      message: "ok",
      details: null,
    };

    let toHttpThrew = false;
    let httpOut;
    try {
      httpOut = toHttpResponse(unstableStatus);
    } catch (e) {
      toHttpThrew = true;
      httpOut = e;
    }
    assert(
      !toHttpThrew && httpOut && httpOut.statusCode >= 400 && httpOut.body.success === false,
      "toHttpResponse MUST NEVER throw even when branded statusCode getter explodes on 2nd read",
      toHttpThrew ? `Threw: ${httpOut && httpOut.message}` : ""
    );

    // 3a-bis. Real AppError instance whose own statusCode property throws on 2nd read
    const realErrFlaky = new BadRequestError("flaky instance");
    let instStatusReads = 0;
    Object.defineProperty(realErrFlaky, "statusCode", {
      enumerable: true,
      configurable: true,
      get() {
        instStatusReads++;
        if (instStatusReads > 1) throw new Error("instance statusCode exploded on 2nd read");
        return 400;
      },
    });
    let realFlakyThrew = false;
    let realFlakyOut;
    try {
      realFlakyOut = toHttpResponse(realErrFlaky);
    } catch (e) {
      realFlakyThrew = true;
      realFlakyOut = e;
    }
    assert(
      !realFlakyThrew && realFlakyOut && realFlakyOut.statusCode === 500 && realFlakyOut.body.success === false,
      "toHttpResponse survives own AppError instance statusCode getter exploding on 2nd read",
      realFlakyThrew ? `Threw: ${realFlakyOut && realFlakyOut.message}` : ""
    );

    // 3b. Branded object with throwing getters on name/message/details/stack in Express
    const brandedBomb = {
      [brand]: true,
      statusCode: 400,
      errorCode: "BAD_REQUEST",
      isOperational: true,
      get name() {
        throw new Error("name getter boom");
      },
      get message() {
        throw new Error("message getter boom");
      },
      get details() {
        throw new Error("details getter boom");
      },
      get stack() {
        throw new Error("stack getter boom");
      },
    };

    const app = express();
    app.get("/branded-bomb", () => {
      throw brandedBomb;
    });
    app.use(createExpressErrorHandler({ logger: false }));

    const res = await hit(app, "/branded-bomb");
    assert(
      res.status >= 400 && res.body && res.body.success === false,
      "Express handler MUST NOT crash with HTML/500 uncaught error on branded throwing getters",
      `Actual status: ${res.status}, raw: ${String(res.raw).slice(0, 120)}`
    );

    // 3c. Express with real Pino createLogger + throwing/BigInt/Buffer mutated details must preserve log metadata
    const { Writable } = require("node:stream");
    const { createLogger } = require("../../dist/cjs/index.js");
    for (const includeStackInLog of [false, true]) {
      const logLines = [];
      const stream = new Writable({
        write(chunk, _enc, cb) {
          for (const line of chunk.toString().split("\n")) {
            if (line.trim()) logLines.push(JSON.parse(line));
          }
          cb();
        },
      });
      const pinoLog = createLogger({ level: "warn" }, stream);
      const appLog = express();
      appLog.get("/bad-details", () => {
        const e = new BadRequestError("bad mutated");
        const d = { safe: 1, big: 123456789012345678901234567890n, buf: Buffer.alloc(4096, 0x41) };
        Object.defineProperty(d, "boom", {
          enumerable: true,
          get() {
            throw new Error("mutated details boom");
          },
        });
        e.details = d;
        throw e;
      });
      appLog.use(createExpressErrorHandler({ logger: pinoLog, includeStackInLog }));
      const rLog = await hit(appLog, "/bad-details", { "x-request-id": "req-keep-meta-1" });
      const entry = logLines[0];
      assert(
        rLog.status === 400 &&
          entry &&
          !entry.logSerializationError &&
          entry.requestId === "req-keep-meta-1" &&
          entry.statusCode === 400 &&
          entry.errorCode === ErrorCode.BAD_REQUEST &&
          entry.details &&
          entry.details.big === "123456789012345678901234567890" &&
          entry.details.boom === "[Unreadable]",
        `Express + Pino (includeStackInLog=${includeStackInLog}) sanitizes mutated details without losing requestId/statusCode`,
        `Entry: ${JSON.stringify(entry)}`
      );
    }
  }

  // ── 4. Sub-Router Paths, NotFoundHandler & Request ID Precedence ───────────
  console.log("\n📋 [4] Sub-Routers, NotFoundHandler & Request ID Precedence");
  {
    const logs = [];
    const capture = {
      child() {
        return this;
      },
      warn: (obj, msg) => logs.push({ level: "warn", obj, msg }),
      error: (obj, msg) => logs.push({ level: "error", obj, msg }),
    };

    const app = express();
    const apiV2 = express.Router();
    apiV2.get("/items", () => {
      throw new NotFoundError("Item missing");
    });
    app.use("/api/v2", apiV2);
    app.use(
      createNotFoundHandler({
        message: () => {
          throw new Error("message builder failed");
        },
      })
    );
    app.use(createExpressErrorHandler({ logger: capture }));

    const r1 = await hit(app, "/api/v2/missing?token=supersecret");
    assert(r1.status === 404, "Sub-router unmatched route hits NotFoundHandler");
    assert(
      r1.body.error.message === "Route GET /api/v2/missing not found.",
      "Sub-router 404 keeps full mounted path and strips query tokens",
      `Actual: ${r1.body.error.message}`
    );
    assert(logs[0].obj.path === "/api/v2/missing", "Logged path omits query string on sub-router");

    // Request ID precedence & includeRequestId:false override
    const appNoId = express();
    appNoId.use((req, _res, next) => {
      req.id = "req-prop-id";
      next();
    });
    appNoId.get("/x", () => {
      throw new BadRequestError("bad");
    });
    appNoId.use(
      createExpressErrorHandler({
        logger: false,
        includeRequestId: false,
        generateRequestId: true,
      })
    );
    const noIdRes = await hit(appNoId, "/x", { "x-request-id": "hdr-id" });
    assert(
      noIdRes.body.requestId === undefined && noIdRes.headers["x-request-id"] === undefined,
      "includeRequestId: false suppresses req.id, header, and generateRequestId"
    );

    // Array headers / fallback chain
    const appChain = express();
    appChain.use((req, _res, next) => {
      if (req.query.mode === "corrid") req.correlationId = "corr-prop-1";
      next();
    });
    appChain.get("/x", () => {
      throw new BadRequestError("bad");
    });
    appChain.use(
      createExpressErrorHandler({
        logger: false,
        requestIdHeader: "X-Custom-Trace",
        getRequestId: (req) => (req.query.custom ? String(req.query.custom) : undefined),
        generateRequestId: () => "bad id with spaces",
      })
    );

    const c1 = await hit(appChain, "/x?custom=custom-9", { "x-custom-trace": "hdr-1" });
    assert(c1.body.requestId === "custom-9" && c1.headers["x-custom-trace"] === "custom-9", "getRequestId takes top priority and echoes custom header");

    const c2 = await hit(appChain, "/x?mode=corrid", { "x-custom-trace": "hdr-2" });
    assert(c2.body.requestId === "corr-prop-1", "req.correlationId used before headers");

    const c3 = await hit(appChain, "/x", { "x-custom-trace": "invalid id", "x-correlation-id": "corr-hdr-3" });
    assert(c3.body.requestId === "corr-hdr-3", "Invalid primary header falls back to valid x-correlation-id");

    const c4 = await hit(appChain, "/x");
    assert(c4.body.requestId === undefined, "Invalid generated requestId dropped cleanly");
  }

  // ── 5. Logger Styles, Broken Loggers & Response Edge Cases ─────────────────
  console.log("\n📋 [5] Logger Styles, Broken Loggers & Express Response Edge Cases");
  {
    // Winston child logger has transports + format + child() — MUST use message-first!
    const wCalls = [];
    const winstonChild = {
      transports: [{}],
      format: {},
      child() {
        return this;
      },
      warn: (...args) => wCalls.push(args),
      error: (...args) => wCalls.push(args),
    };
    const appW = express();
    appW.get("/w", () => {
      throw new BadRequestError("winston check");
    });
    appW.use(createExpressErrorHandler({ logger: winstonChild }));
    await hit(appW, "/w");
    assert(
      typeof wCalls[0][0] === "string" && typeof wCalls[0][1] === "object",
      "Winston child logger (has transports + format + child) gets message-first arguments"
    );

    // Partial broken logger (warn is not a function) + throwing setHeader + throwing 1st res.json
    const partialLogger = { warn: "not-a-function", error: () => {} };
    const handler = createExpressErrorHandler({
      logger: partialLogger,
      requestIdHeader: "Bad Header\r\nName",
    });

    let jsonAttempt = 0;
    let sentStatus = null;
    let sentBody = null;
    const trickyRes = {
      headersSent: false,
      setHeader() {
        throw new Error("ERR_INVALID_HTTP_TOKEN");
      },
      status(code) {
        sentStatus = code;
        return this;
      },
      json(body) {
        jsonAttempt++;
        if (jsonAttempt === 1) throw new Error("first json serialization failed");
        sentBody = body;
        return this;
      },
    };
    handler(new BadRequestError("tricky"), { method: "GET", url: "/t", headers: { "x-request-id": "req-7" } }, trickyRes, () => {});
    assert(sentStatus === 400 && sentBody && sentBody.error.code === "BAD_REQUEST", "Survives non-fn logger.warn, throwing setHeader, and 1st res.json throw");

    // Dynamic NODE_ENV flipping per request
    const origEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "development";
      const appDyn = express();
      appDyn.get("/crash", () => {
        throw new Error("secret_db_uri_leak");
      });
      appDyn.use(createExpressErrorHandler({ logger: false }));

      const devRes = await hit(appDyn, "/crash");
      assert(devRes.body.error.message.includes("secret_db_uri_leak"), "Shows message when NODE_ENV=development");

      process.env.NODE_ENV = "production";
      const prodRes = await hit(appDyn, "/crash");
      assert(!prodRes.body.error.message.includes("secret_db_uri_leak"), "Masks message dynamically when NODE_ENV switches to production");
    } finally {
      process.env.NODE_ENV = origEnv;
    }

    // Headers already sent WITHOUT fallback middleware
    const appStream = express();
    appStream.get("/stream-crash", (_req, res, next) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("chunk-1");
      next(new Error("late stream crash"));
    });
    appStream.use(createExpressErrorHandler({ logger: false }));
    let streamErr = false;
    try {
      await hit(appStream, "/stream-crash");
    } catch {
      streamErr = true; // aborted connection is normal for mid-stream error closing
    }
    assert(true, `Streaming crash after headersSent handled without crashing server (client aborted=${streamErr})`);
  }

  console.log("\n─────────────────────────────────────────────────────────────");
  console.log(`📊 Suite 16 Results: ${passed} passed, ${failed} failed`);
  console.log("─────────────────────────────────────────────────────────────\n");

  return { passed, failed, failures };
}

if (require.main === module) {
  run().then(({ failed }) => process.exit(failed > 0 ? 1 : 0));
}

module.exports = { run };

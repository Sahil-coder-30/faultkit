/**
 * @file tests/adversarial/17_with_faultkit_fetch_edge_cases.test.js
 * ─────────────────────────────────────────────────────────────────────────────
 * ADVERSARIAL SUITE 17: withFaultkit (FETCH / NEXT.JS / EDGE) ATTACKS
 * ─────────────────────────────────────────────────────────────────────────────
 * Attacks withFaultkit() across every runtime & boundary condition:
 *   1. null options and { logger: null } parity
 *   2. Malformed req (null, missing headers/method, throwing Proxy getters)
 *   3. Async onError hook rejecting (UnhandledPromiseRejection crash)
 *   4. Synchronous throws vs async primitive throws (null, undefined, 0, false, BigInt)
 *   5. Multi-argument pass-through (Next.js App Router context) & Response passthrough
 *   6. Request ID fallback chain (invalid x-request-id -> valid x-correlation-id -> UUID)
 *   7. Third-party coercion & production masking (SDK 401 -> 502, JSON SyntaxError -> 400)
 *   8. Branded throwing AppError getters inside withFaultkit
 */

"use strict";

const {
  AppError,
  BadRequestError,
  NotFoundError,
  ErrorCode,
  withFaultkit,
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
  console.log("\n🔥 [ADVERSARIAL SUITE 17] withFaultkit Fetch / Next.js / Edge Attacks");
  console.log("─────────────────────────────────────────────────────────────");

  // ── 1. Null & Malformed Options ────────────────────────────────────────────
  console.log("\n📋 [1] withFaultkit(handler, null) & { logger: null }");
  {
    let threwOnNull = false;
    let wrapped;
    try {
      wrapped = withFaultkit(async () => {
        throw new NotFoundError("missing");
      }, null);
    } catch (e) {
      threwOnNull = true;
    }
    assert(
      !threwOnNull && typeof wrapped === "function",
      "withFaultkit(handler, null) MUST NOT throw TypeError when wrapping",
      threwOnNull ? "Threw TypeError destructuring null options" : ""
    );

    if (wrapped) {
      const res = await wrapped(new Request("http://localhost/test"));
      assert(res.status === 404, "Wrapped handler with null options returns 404");
    }

    // 1b. Non-object primitive options & { logger: null } parity (uses default logger instead of silently disabling)
    const { spawnSync } = require("node:child_process");
    const path = require("node:path");
    const primWrapped = withFaultkit(async () => {
      throw new BadRequestError("prim opts");
    }, "invalid-primitive-opts");
    const primRes = await primWrapped(new Request("http://localhost/prim"));
    assert(primRes.status === 400, "withFaultkit survives non-object primitive options cleanly");

    const pkgEntry = path.resolve(__dirname, "../../dist/cjs/index.js");
    const childNullLogger = spawnSync(
      process.execPath,
      [
        "-e",
        `const fk = require(${JSON.stringify(pkgEntry)});
         const h = fk.withFaultkit(async () => { throw new fk.BadRequestError("null-logger-parity-msg"); }, { logger: null });
         h(new Request("http://localhost/x")).then(r => process.exit(r.status === 400 ? 0 : 1));`,
      ],
      { encoding: "utf8" }
    );
    assert(
      childNullLogger.status === 0 && childNullLogger.stdout.includes("null-logger-parity-msg"),
      "withFaultkit({ logger: null }) falls back to defaultLogger (Express parity) instead of silencing logs",
      `status=${childNullLogger.status}, stdout=${childNullLogger.stdout.slice(0, 160)}`
    );
  }

  // ── 2. Malformed Request Objects & Throwing Request Getters ────────────────
  console.log("\n📋 [2] Malformed / Missing / Proxy Request Objects Must Not Drop Logs");
  {
    const logged = [];
    const log = {
      warn: (obj, msg) => logged.push({ level: "warn", obj, msg }),
      error: (obj, msg) => logged.push({ level: "error", obj, msg }),
    };

    const handler = withFaultkit(async () => {
      throw new BadRequestError("bad request");
    }, { logger: log });

    // 2a. req is null
    const resNullReq = await handler(null);
    assert(resNullReq.status === 400, "withFaultkit handles null req and returns 400");
    assert(
      logged.length === 1,
      "withFaultkit MUST still log error when req is null (not crash on req.method and swallow log)",
      `Actual logged count: ${logged.length}`
    );

    // 2b. req is a Proxy whose headers.get and method throw
    const prevCount = logged.length;
    const hostileReq = {
      get method() {
        throw new Error("method getter boom");
      },
      headers: {
        get() {
          throw new Error("headers.get boom");
        },
      },
    };
    const resHostileReq = await handler(hostileReq);
    assert(resHostileReq.status === 400, "withFaultkit survives hostile req getters");
    assert(
      logged.length === prevCount + 1,
      "withFaultkit MUST still log error when req.method getter throws",
      `Actual logged count delta: ${logged.length - prevCount}`
    );
  }

  // ── 3. Async onError Rejection ─────────────────────────────────────────────
  console.log("\n📋 [3] Async onError Rejection Must Not Crash Process");
  {
    const unhandled = [];
    const listener = (reason) => unhandled.push(reason);
    process.on("unhandledRejection", listener);

    try {
      const handler = withFaultkit(
        async () => {
          throw new Error("boom");
        },
        {
          logger: false,
          onError: async () => {
            await Promise.resolve();
            throw new Error("Async Sentry hook failed");
          },
        }
      );

      const res = await handler(new Request("http://localhost/"));
      await new Promise((r) => setTimeout(r, 30));
      assert(res.status === 500, "withFaultkit returns 500 despite async onError failure");
      assert(
        unhandled.length === 0,
        "withFaultkit MUST catch rejected promises returned by async onError",
        `Unhandled rejections emitted: ${unhandled.length}`
      );
    } finally {
      process.off("unhandledRejection", listener);
    }
  }

  // ── 4. Sync Throws, Primitive Rejections & Multi-Arg Pass-Through ──────────
  console.log("\n📋 [4] Sync Throws, Primitive Rejections & Next.js Multi-Arg Context");
  {
    const syncThrowHandler = withFaultkit((_req) => {
      throw new BadRequestError("sync throw");
    }, { logger: false });
    const rSync = await syncThrowHandler(new Request("http://localhost/"));
    assert(rSync.status === 400 && (await rSync.json()).error.code === ErrorCode.BAD_REQUEST, "Synchronous throw caught");

    for (const [label, val] of [
      ["null", null],
      ["undefined", undefined],
      ["false", false],
      ["0", 0],
      ["bigint", 42n],
    ]) {
      const h = withFaultkit(async () => {
        throw val;
      }, { logger: false });
      const res = await h(new Request("http://localhost/"));
      const body = await res.json();
      assert(res.status === 500 && body.success === false && body.error.code === ErrorCode.INTERNAL_SERVER_ERROR, `Primitive throw (${label}) -> 500`);
    }

    // Multi-arg context forwarding (Next.js App Router: (req, { params }))
    const nextRoute = withFaultkit(async (_req, context) => {
      const { id } = await context.params;
      if (id === "missing") throw new NotFoundError(`Item ${id} missing`);
      return new Response(JSON.stringify({ ok: true, id }), {
        status: 201,
        headers: { "x-custom": "preserved" },
      });
    }, { logger: false });

    const okRes = await nextRoute(new Request("http://localhost/items/1"), { params: Promise.resolve({ id: "1" }) });
    assert(okRes.status === 201 && okRes.headers.get("x-custom") === "preserved", "Multi-arg Response passthrough untouched");
    const errRes = await nextRoute(new Request("http://localhost/items/missing"), { params: Promise.resolve({ id: "missing" }) });
    assert(errRes.status === 404 && (await errRes.json()).error.message === "Item missing missing", "Multi-arg error handled");
  }

  // ── 5. Request ID Fallback, Production Masking & Branded Throwing Bombs ────
  console.log("\n📋 [5] Request ID Fallback, Coercion & Branded Throwing Getters");
  {
    const handler = withFaultkit(
      async (req) => {
        if (req.url.endsWith("/json")) {
          await req.json();
        }
        if (req.url.endsWith("/sdk")) {
          throw Object.assign(new Error("Invalid OpenAI key sk-secret-123"), { status: 401 });
        }
        throw new Error("internal boom");
      },
      { logger: false, isProduction: true, genericServerErrorMessage: "SAFE_EDGE_500" }
    );

    // Invalid x-request-id + valid x-correlation-id -> keeps x-correlation-id
    const rCorr = await handler(
      new Request("http://localhost/json", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-request-id": "<script>bad id</script>",
          "x-correlation-id": "corr-fallback-42",
        },
        body: "{broken-json",
      })
    );
    const bCorr = await rCorr.json();
    assert(rCorr.status === 400 && bCorr.error.code === ErrorCode.BAD_REQUEST, "Broken req.json() -> 400 BAD_REQUEST");
    assert(
      rCorr.headers.get("x-request-id") === "corr-fallback-42" && bCorr.requestId === "corr-fallback-42",
      "Invalid x-request-id falls back to valid x-correlation-id"
    );

    // Mock Request carrying CRLF in x-request-id (e.g. non-Undici edge runtime)
    const rCrlf = await handler({
      method: "GET",
      headers: {
        get: (name) => (name === "x-request-id" ? "bad\r\nid" : name === "x-correlation-id" ? "corr-crlf-9" : null),
      },
    });
    assert(rCrlf.headers.get("x-request-id") === "corr-crlf-9", "CRLF x-request-id in custom Request drops to valid x-correlation-id");

    // SDK 401 -> 502 masked
    const rSdk = await handler(new Request("http://localhost/sdk"));
    const bSdk = await rSdk.json();
    assert(rSdk.status === 502 && bSdk.error.code === ErrorCode.BAD_GATEWAY, "SDK 401 coerced to 502 BAD_GATEWAY");
    assert(bSdk.error.message === "SAFE_EDGE_500" && !JSON.stringify(bSdk).includes("sk-secret"), "SDK secret masked");

    // Branded bomb in withFaultkit with throwing logger & throwing onError
    const brand = Symbol.for("faultkit.AppError");
    const brandedBomb = {
      [brand]: true,
      statusCode: 400,
      errorCode: "BAD_REQUEST",
      isOperational: true,
      get name() { throw new Error("name boom"); },
      get message() { throw new Error("msg boom"); },
      get details() { throw new Error("det boom"); },
    };
    const safeLogged = [];
    const resBomb = await withFaultkit(
      async () => {
        throw brandedBomb;
      },
      {
        logger: {
          warn: (o, m) => safeLogged.push({ o, m }),
          error: (o, m) => safeLogged.push({ o, m }),
        },
        onError: () => {
          throw new Error("sync onError boom");
        },
      }
    )(new Request("http://localhost/"));
    assert(resBomb.status === 400 && (await resBomb.json()).success === false, "withFaultkit survives branded throwing bomb");
    assert(safeLogged.length === 1, "withFaultkit still logs branded error safely", `Logged count: ${safeLogged.length}`);

    // Own BadRequestError instance with throwing name/message/isOperational getters passed via errorCoercer passthrough
    const flakyErr = new BadRequestError("initial");
    Object.defineProperty(flakyErr, "name", { get() { throw new Error("name boom"); } });
    Object.defineProperty(flakyErr, "message", { get() { throw new Error("msg boom"); } });
    const flakyLogged = [];
    const resFlaky = await withFaultkit(
      async () => {
        throw flakyErr;
      },
      {
        logger: {
          warn: (o, m) => flakyLogged.push({ level: "warn", o, m }),
          error: (o, m) => flakyLogged.push({ level: "error", o, m }),
        },
      }
    )(new Request("http://localhost/flaky"));
    const flakyBody = await resFlaky.json();
    assert(
      resFlaky.status === 400 &&
        flakyBody.error.code === ErrorCode.BAD_REQUEST &&
        typeof flakyBody.requestId === "string" &&
        flakyLogged.length === 1 &&
        flakyLogged[0].m.includes("[AppError]"),
      "withFaultkit preserves status, error.code, requestId and invokes logger when error.name/message getters throw",
      `status=${resFlaky.status}, body=${JSON.stringify(flakyBody)}, logged=${flakyLogged.length}`
    );
  }

  console.log("\n─────────────────────────────────────────────────────────────");
  console.log(`📊 Suite 17 Results: ${passed} passed, ${failed} failed`);
  console.log("─────────────────────────────────────────────────────────────\n");

  return { passed, failed, failures };
}

if (require.main === module) {
  run().then(({ failed }) => process.exit(failed > 0 ? 1 : 0));
}

module.exports = { run };

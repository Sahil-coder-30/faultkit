/**
 * @file tests/adversarial/22_concurrency_leak_and_latency_stress.test.js
 * ─────────────────────────────────────────────────────────────────────────────
 * ADVERSARIAL SUITE 22: HIGH-CONCURRENCY CHAOS, MEMORY LEAK & LATENCY STRESS
 * ─────────────────────────────────────────────────────────────────────────────
 * Stress-tests the full production error-handling pipeline under load:
 *   1. 300 concurrent HTTP requests across 12 heterogeneous error & success routes
 *      with unique correlation IDs, production masking, and NDJSON log auditing
 *   2. Zero listener / memory leaks across repeated middleware & logger creation
 *   3. High-throughput coercion + sanitization + formatting (5,000 hostile ops)
 *   4. ReDoS / backtracking immunity on normalizeRequestId with pathological inputs
 */

"use strict";

const http = require("node:http");
const { Writable } = require("node:stream");
const express = require("express");
const {
  NotFoundError,
  ValidationError,
  ConflictError,
  RateLimitError,
  InternalServerError,
  ModelRateLimitError,
  ErrorCode,
  createLogger,
  coerceToAppError,
  toHttpResponse,
  sanitizeDetails,
  normalizeRequestId,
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

async function run() {
  console.log("\n🔥 [ADVERSARIAL SUITE 22] Concurrency Chaos, Leak & Latency Stress");
  console.log("─────────────────────────────────────────────────────────────");

  // ── 1. 300 Concurrent Heterogeneous Requests + NDJSON Audit ────────────────
  console.log("\n📋 [1] 300 Concurrent Mixed Requests (Zero Bleed, 100% Contract & NDJSON)");
  {
    const logs = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        for (const line of chunk.toString().split("\n")) {
          if (!line.trim()) continue;
          try {
            logs.push(JSON.parse(line));
          } catch {
            logs.push({ __parseError: line });
          }
        }
        cb();
      },
    });
    const testLogger = createLogger({ service: "stress-gauntlet", destination: stream });

    const app = express();
    app.use(express.json());

    app.get("/ok", (_req, res) => res.json({ success: true }));
    app.get("/nf", asyncHandler(async (req) => {
      await Promise.resolve();
      throw new NotFoundError(`Missing ${req.query.item}`);
    }));
    app.get("/zod", () => {
      throw Object.assign(new Error("zod"), {
        name: "ZodError",
        issues: [{ path: ["profile", "email"], message: "Invalid email" }],
      });
    });
    app.get("/prisma", () => {
      throw Object.assign(new Error("unique"), {
        name: "PrismaClientKnownRequestError",
        code: "P2002",
        meta: { target: ["email"] },
        clientVersion: "5.0.0",
      });
    });
    app.get("/pg", () => {
      throw Object.assign(new Error("Key (secret_ssn)=(999-99-9999) already exists"), {
        code: "23505",
        severity: "ERROR",
      });
    });
    app.get("/sdk", () => {
      throw Object.assign(new Error("OpenAI key sk-secret-abc invalid"), { status: 401 });
    });
    app.get("/bigint", () => {
      throw new ValidationError({ balance: 99999999999999999999n }, "BigInt validation");
    });
    app.get("/circular", () => {
      const c = { tag: "loop" };
      c.self = c;
      throw new ConflictError("Circular details", c);
    });
    app.get("/ai-limit", () => {
      throw new ModelRateLimitError("Too many tokens", { retryAfterSeconds: 10 });
    });
    app.get("/crash", () => {
      throw new InternalServerError("postgres://root:PASS_SECRET@db:5432/prod");
    });
    app.post("/json", (_req, res) => res.json({ ok: true }));

    app.use(createNotFoundHandler());
    app.use(
      createExpressErrorHandler({
        logger: testLogger,
        isProduction: true,
        genericServerErrorMessage: "SAFE_PROD_ERROR",
      })
    );

    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();
    const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });

    const fire = (ep, idx) =>
      new Promise((resolve, reject) => {
        const reqId = `stress-${idx}-${ep.key}`;
        const headers = {
          "x-request-id": reqId,
          ...(ep.rawBody ? { "content-type": "application/json", "content-length": Buffer.byteLength(ep.rawBody) } : {}),
        };
        const req = http.request(
          { hostname: "127.0.0.1", port, path: ep.path, method: ep.method || "GET", headers, agent },
          (res) => {
            let raw = "";
            res.on("data", (c) => (raw += c));
            res.on("end", () => {
              try {
                resolve({ expectedId: reqId, ep, status: res.statusCode, headers: res.headers, body: JSON.parse(raw), raw });
              } catch {
                resolve({ expectedId: reqId, ep, status: res.statusCode, headers: res.headers, body: raw, raw });
              }
            });
          }
        );
        req.on("error", reject);
        if (ep.rawBody) req.write(ep.rawBody);
        req.end();
      });

    try {
      const endpoints = [
        { key: "ok", path: "/ok", expectStatus: 200 },
        { key: "nf", path: "/nf?item=42&secretToken=XYZ", expectStatus: 404, expectCode: ErrorCode.NOT_FOUND },
        { key: "zod", path: "/zod", expectStatus: 400, expectCode: ErrorCode.VALIDATION_ERROR },
        { key: "prisma", path: "/prisma", expectStatus: 409, expectCode: ErrorCode.CONFLICT },
        { key: "pg", path: "/pg", expectStatus: 409, expectCode: ErrorCode.CONFLICT },
        { key: "sdk", path: "/sdk", expectStatus: 502, expectCode: ErrorCode.BAD_GATEWAY, masked: true },
        { key: "bigint", path: "/bigint", expectStatus: 400, expectCode: ErrorCode.VALIDATION_ERROR },
        { key: "circular", path: "/circular", expectStatus: 409, expectCode: ErrorCode.CONFLICT },
        { key: "ai", path: "/ai-limit", expectStatus: 429, expectCode: ErrorCode.MODEL_RATE_LIMIT },
        { key: "crash", path: "/crash", expectStatus: 500, expectCode: ErrorCode.INTERNAL_SERVER_ERROR, masked: true },
        { key: "json", path: "/json", method: "POST", rawBody: "{bad-json", expectStatus: 400, expectCode: ErrorCode.BAD_REQUEST },
        { key: "missing", path: "/does-not-exist?token=HIDE_ME", expectStatus: 404, expectCode: ErrorCode.NOT_FOUND },
      ];

      const tasks = [];
      for (let i = 0; i < 300; i++) {
        tasks.push(fire(endpoints[i % endpoints.length], i));
      }
      const results = await Promise.all(tasks);

      let allValid = true;
      let leakedSecret = false;
      for (const r of results) {
        if (r.status !== r.ep.expectStatus) allValid = false;
        if (r.status !== 200) {
          if (
            r.body.success !== false ||
            !r.body.error ||
            r.body.error.code !== r.ep.expectCode ||
            r.body.requestId !== r.expectedId ||
            r.body.error.requestId !== r.expectedId ||
            r.headers["x-request-id"] !== r.expectedId ||
            r.body.error.stack !== undefined
          ) {
            allValid = false;
          }
          if (r.ep.masked && r.body.error.message !== "SAFE_PROD_ERROR") leakedSecret = true;
          if (r.raw.includes("999-99-9999") || r.raw.includes("sk-secret-abc") || r.raw.includes("PASS_SECRET") || r.raw.includes("HIDE_ME")) {
            leakedSecret = true;
          }
        }
      }

      assert(results.length === 300 && allValid, "All 300 concurrent responses match exact OpenAPI contract, status, and isolated requestId");
      assert(!leakedSecret, "0 secrets, PII, or query tokens leaked across 300 concurrent error responses");
      assert(logs.length === 275 && logs.every((l) => !l.__parseError), "All 275 error log lines are valid NDJSON");
      assert(logs.every((l) => !String(l.path || "").includes("secretToken") && !String(l.path || "").includes("HIDE_ME")), "Query tokens stripped from all 275 logs");
    } finally {
      agent.destroy();
      if (typeof server.closeAllConnections === "function") {
        try { server.closeAllConnections(); } catch {}
      }
      await new Promise((r) => server.close(r));
    }
  }

  // ── 2. Listener / Resource Leak Check ──────────────────────────────────────
  console.log("\n📋 [2] Resource & EventListener Leak Check");
  {
    const baseUnhandled = process.listenerCount("unhandledRejection");
    const baseUncaught = process.listenerCount("uncaughtException");
    const baseWarning = process.listenerCount("warning");

    const sink = new Writable({ write(_c, _e, cb) { cb(); } });
    for (let i = 0; i < 100; i++) {
      createExpressErrorHandler({ logger: false });
      createLogger({ service: `svc-${i}`, destination: sink });
    }

    assert(
      process.listenerCount("unhandledRejection") === baseUnhandled &&
        process.listenerCount("uncaughtException") === baseUncaught &&
        process.listenerCount("warning") === baseWarning,
      "Creating 100 handlers & loggers adds zero process event listener leaks"
    );
  }

  // ── 3. Throughput & ReDoS Immunity ─────────────────────────────────────────
  console.log("\n📋 [3] High-Throughput Latency & ReDoS Immunity");
  {
    const t0 = Date.now();
    const circ = { a: 1 };
    circ.self = circ;
    for (let i = 0; i < 5000; i++) {
      const c = coerceToAppError(i % 2 === 0 ? { status: 400, message: "bad", details: circ } : new Error("boom"));
      toHttpResponse(c, { isProduction: true, requestId: `req-${i}` });
      sanitizeDetails({ big: 10n, arr: [1, 2, circ] });
    }
    const elapsed = Date.now() - t0;
    assert(elapsed < 3000, `5,000 full coerce+format+sanitize cycles completed rapidly (${elapsed}ms < 3000ms)`);

    // ReDoS / pathological strings on normalizeRequestId
    const tRedos = Date.now();
    for (let i = 0; i < 1000; i++) {
      normalizeRequestId("A".repeat(255) + "!");
      normalizeRequestId("a-b_c:d.e/f+g=h;i,j".repeat(15));
      normalizeRequestId("x".repeat(50000));
    }
    const redosElapsed = Date.now() - tRedos;
    assert(redosElapsed < 150, `normalizeRequestId immune to ReDoS on pathological inputs (${redosElapsed}ms < 150ms)`);
  }

  console.log("\n─────────────────────────────────────────────────────────────");
  console.log(`📊 Suite 22 Results: ${passed} passed, ${failed} failed`);
  console.log("─────────────────────────────────────────────────────────────\n");

  return { passed, failed, failures };
}

if (require.main === module) {
  run().then(({ failed }) => process.exit(failed > 0 ? 1 : 0));
}

module.exports = { run };

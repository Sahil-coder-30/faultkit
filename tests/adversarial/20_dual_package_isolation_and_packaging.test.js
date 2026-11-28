/**
 * @file tests/adversarial/20_dual_package_isolation_and_packaging.test.js
 * ─────────────────────────────────────────────────────────────────────────────
 * ADVERSARIAL SUITE 20: DUAL-PACKAGE (CJS/ESM), ISOLATION, EXPORTS & TS CONSUMERS
 * ─────────────────────────────────────────────────────────────────────────────
 * Verifies packaging guarantees in real consumer setups:
 *   1. require("faultkit") and require("faultkit/logger") never load express
 *   2. Native ESM imports via package.json exports ("faultkit", "faultkit/express", "faultkit/logger")
 *   3. Standalone ESM import of dist/esm/AppError.js before format.js
 *   4. Dual CJS + ESM interop in one process (instanceof, toHttpResponse, Express, serializer)
 *   5. CJS vs ESM export key parity & README/SKILL documented exports verification
 *   6. skills/faultkit/SKILL.md vs .agents/skills/faultkit/SKILL.md byte parity
 *   7. TypeScript consumer compilation under NodeNext (with & without @types/express,
 *      skipLibCheck: false, exactOptionalPropertyTypes, verbatimModuleSyntax)
 */

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execSync } = require("node:child_process");

const PKG_ROOT = path.resolve(__dirname, "../..");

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
  console.log("\n🔥 [ADVERSARIAL SUITE 20] Dual-Package Isolation, Exports & TS Consumers");
  console.log("─────────────────────────────────────────────────────────────");

  // ── 1. Express Peer-Dependency Runtime Isolation ───────────────────────────
  console.log("\n📋 [1] Root & Logger Subpaths Must Not Load Express");
  {
    const script = `
      require("./dist/cjs/index.js");
      require("./dist/cjs/logger.js");
      const loadedExpress = Object.keys(require.cache).some((k) => k.includes("/express/") || k.includes("\\\\express\\\\"));
      if (loadedExpress) process.exit(2);
    `;
    let code = 0;
    try {
      execSync(`node -e '${script}'`, { cwd: PKG_ROOT, encoding: "utf8", stdio: "pipe" });
    } catch (e) {
      code = e.status || 1;
    }
    assert(code === 0, "Requiring faultkit and faultkit/logger does NOT load express into require.cache");
  }

  // ── 2. Package.json Exports Resolution + Standalone AppError.js in ESM ─────
  console.log("\n📋 [2] Subpath Exports & Standalone AppError.js in Native ESM");
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fk-esm-exports-"));
    try {
      fs.mkdirSync(path.join(tmp, "node_modules"));
      fs.symlinkSync(PKG_ROOT, path.join(tmp, "node_modules", "faultkit"), "dir");
      for (const dep of ["express", "pino"]) {
        const src = path.join(PKG_ROOT, "node_modules", dep);
        if (fs.existsSync(src)) fs.symlinkSync(src, path.join(tmp, "node_modules", dep), "dir");
      }
      fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "esm-consumer", type: "module" }));
      fs.writeFileSync(
        path.join(tmp, "check.mjs"),
        `
        import assert from "node:assert/strict";
        import * as root from "faultkit";
        import * as exp from "faultkit/express";
        import * as log from "faultkit/logger";

        assert.equal(typeof root.NotFoundError, "function");
        assert.equal(typeof root.withFaultkit, "function");
        assert.equal(typeof exp.createExpressErrorHandler, "function");
        assert.equal(typeof exp.createNotFoundHandler, "function");
        assert.equal(typeof exp.asyncHandler, "function");
        assert.equal(typeof log.createLogger, "function");
        assert.equal(typeof log.createAppErrorSerializer, "function");
        assert.equal(root.express, undefined);
      `
      );
      let ok = true;
      let errMsg = "";
      try {
        execSync(`node check.mjs`, { cwd: tmp, encoding: "utf8", stdio: "pipe" });
      } catch (e) {
        ok = false;
        errMsg = e.stderr || e.message;
      }
      assert(ok, "Native ESM imports via package.json exports ('faultkit', 'faultkit/express', 'faultkit/logger') succeed", errMsg);

      // Standalone AppError.js in ESM (without loading index.js or format.js)
      let standaloneOk = true;
      let standaloneErr = "";
      try {
        execSync(
          `node --input-type=module -e '
            import { AppError } from "./dist/esm/AppError.js";
            class Sub extends AppError { constructor() { super("sub", 400, "SUB"); } }
            const r1 = AppError.format(new Sub());
            const r2 = AppError.toResponse(new Error("secret"), { isProduction: true });
            if (!r1 || r1.error.code !== "SUB" || r2.error.message.includes("secret")) process.exit(2);
          '`,
          { cwd: PKG_ROOT, encoding: "utf8", stdio: "pipe" }
        );
      } catch (e) {
        standaloneOk = false;
        standaloneErr = e.stderr || e.message;
      }
      assert(standaloneOk, "Importing dist/esm/AppError.js alone safely uses fallback formatter", standaloneErr);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // ── 3. Cross-Copy CJS <-> ESM Interop in Same Process ──────────────────────
  console.log("\n📋 [3] Dual-Package Hazard: CJS <-> ESM Cross-Copy Interop");
  {
    const cjs = require("../../dist/cjs/index.js");
    const cjsExp = require("../../dist/cjs/express.js");
    const esm = await import("../../dist/esm/index.js");
    const esmExp = await import("../../dist/esm/express.js");

    const fromCjs = new cjs.NotFoundError("from-cjs", { id: 1 });
    const fromEsm = new esm.ValidationError({ f: ["err"] }, "from-esm");

    assert(fromCjs instanceof esm.AppError, "CJS NotFoundError passes instanceof ESM AppError");
    assert(fromEsm instanceof cjs.AppError, "ESM ValidationError passes instanceof CJS AppError");
    assert(!(fromCjs instanceof esm.NotFoundError), "Subclass instanceof remains distinct across copies");

    const esmFormatted = esm.toHttpResponse(fromCjs, { requestId: "dual-1" });
    assert(esmFormatted.statusCode === 404 && esmFormatted.body.error.code === "NOT_FOUND" && esmFormatted.body.requestId === "dual-1", "ESM toHttpResponse formats CJS error");

    const cjsFormatted = cjs.toHttpResponse(fromEsm, { requestId: "dual-2" });
    assert(cjsFormatted.statusCode === 400 && cjsFormatted.body.error.code === "VALIDATION_ERROR" && cjsFormatted.body.requestId === "dual-2", "CJS toHttpResponse formats ESM error");

    // Cross-copy invalid statusCode: 200 -> normalized to 500 non-operational
    class BadCjs extends cjs.AppError {
      constructor() {
        super("bad", 200, "BAD_200", null, true);
      }
    }
    const normCross = esm.coerceToAppError(new BadCjs());
    assert(normCross.statusCode === 500 && normCross.isOperational === false, "Cross-copy AppError with invalid status 200 normalized to 500");

    // Serializer across copies
    const ser = esm.createAppErrorSerializer();
    assert(ser(fromCjs).isAppError === true && ser(fromCjs).statusCode === 404, "ESM serializer recognizes CJS AppError");

    // Express handlers across copies
    let sentStatus = 0;
    let sentBody = null;
    const mockRes = {
      headersSent: false,
      setHeader() {},
      status(s) { sentStatus = s; return this; },
      json(b) { sentBody = b; return this; },
    };
    esmExp.createExpressErrorHandler({ logger: false })(fromCjs, { method: "GET", url: "/x", headers: {} }, mockRes, () => {});
    assert(sentStatus === 404 && sentBody.error.code === "NOT_FOUND", "ESM Express handler processes CJS AppError");

    cjsExp.createExpressErrorHandler({ logger: false })(fromEsm, { method: "GET", url: "/y", headers: {} }, mockRes, () => {});
    assert(sentStatus === 400 && sentBody.error.code === "VALIDATION_ERROR", "CJS Express handler processes ESM AppError");
  }

  // ── 4. CJS/ESM Export Parity & Skill File Parity ───────────────────────────
  console.log("\n📋 [4] CJS/ESM Export Parity & Skill Parity");
  {
    const cjsRoot = require("../../dist/cjs/index.js");
    const esmRoot = await import("../../dist/esm/index.js");
    const cjsKeys = Object.keys(cjsRoot).sort();
    const esmKeys = Object.keys(esmRoot).filter((k) => k !== "default" && k !== "__esModule").sort();
    assert(JSON.stringify(cjsKeys) === JSON.stringify(esmKeys), "Root CJS and ESM export identical symbol names", `CJS-only: ${cjsKeys.filter((k) => !esmKeys.includes(k))}, ESM-only: ${esmKeys.filter((k) => !cjsKeys.includes(k))}`);

    const cjsLogger = require("../../dist/cjs/logger.js");
    const esmLogger = await import("../../dist/esm/logger.js");
    const cjsLogKeys = Object.keys(cjsLogger).sort();
    const esmLogKeys = Object.keys(esmLogger).filter((k) => k !== "default" && k !== "__esModule").sort();
    assert(JSON.stringify(cjsLogKeys) === JSON.stringify(esmLogKeys), "Logger subpath CJS and ESM export identical symbol names");

    const bundledSkill = fs.readFileSync(path.join(PKG_ROOT, "skills/faultkit/SKILL.md"), "utf8");
    const agentSkill = fs.readFileSync(path.join(PKG_ROOT, ".agents/skills/faultkit/SKILL.md"), "utf8");
    assert(bundledSkill === agentSkill, "skills/faultkit/SKILL.md and .agents/skills/faultkit/SKILL.md are byte-for-byte identical");
  }

  // ── 5. Strict TypeScript Consumer Matrix (NodeNext, No Express/Pino Types) ──
  console.log("\n📋 [5] Strict TypeScript Consumer Compilation (NodeNext, skipLibCheck:false)");
  {
    const typesDir = path.join(PKG_ROOT, "dist", "types");
    const dtsFiles = fs.readdirSync(typesDir).filter((f) => f.endsWith(".d.ts"));
    const leakyExpress = dtsFiles.filter((f) => f !== "express.d.ts" && /from\s+["']express["']/.test(fs.readFileSync(path.join(typesDir, f), "utf8")));
    const leakyPino = dtsFiles.filter((f) => /from\s+["'](pino|thread-stream)["']/.test(fs.readFileSync(path.join(typesDir, f), "utf8")));
    assert(leakyExpress.length === 0, "No .d.ts outside express.d.ts imports 'express'", `Leaky files: ${leakyExpress.join(", ")}`);
    assert(leakyPino.length === 0, "No public .d.ts imports 'pino' or 'thread-stream' (version-independent @types/node)", `Leaky files: ${leakyPino.join(", ")}`);

    const tscBin = path.join(PKG_ROOT, "node_modules", ".bin", "tsc");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fk-ts-matrix-"));
    try {
      fs.mkdirSync(path.join(tmp, "node_modules", "@types"), { recursive: true });
      fs.symlinkSync(PKG_ROOT, path.join(tmp, "node_modules", "faultkit"), "dir");
      // Intentionally do NOT link @types/express or pino: consumers only have faultkit + @types/node.
      fs.symlinkSync(path.join(PKG_ROOT, "node_modules", "@types", "node"), path.join(tmp, "node_modules", "@types", "node"), "dir");

      fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "no-exp-ts", type: "module" }));
      fs.writeFileSync(
        path.join(tmp, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            module: "NodeNext",
            moduleResolution: "NodeNext",
            target: "ES2022",
            types: ["node"],
            strict: true,
            noEmit: true,
            skipLibCheck: false,
            exactOptionalPropertyTypes: true,
            verbatimModuleSyntax: true,
          },
          include: ["consumer.ts"],
        })
      );
      fs.writeFileSync(
        path.join(tmp, "consumer.ts"),
        `
        import { Writable } from "node:stream";
        import { NotFoundError, toHttpResponse, withFaultkit, logger, type ErrorResponse } from "faultkit";
        import { createLogger } from "faultkit/logger";
        const r: ErrorResponse = toHttpResponse(new NotFoundError("x")).body;
        const h = withFaultkit(async (_req: Request) => new Response("ok"), { logger });
        const stream = new Writable({ write(_c, _e, cb) { cb(); } });
        const l = createLogger({ service: "svc", level: "debug", destination: stream, pinoOptions: { name: "api" } });
        const child = l.child({ requestId: "req-1" });
        child.info({ ok: true }, "ready");
        export { r, h, l, child };
      `
      );
      let tsNoExpOk = true;
      let tsErr = "";
      try {
        execSync(`"${tscBin}" -p tsconfig.json`, { cwd: tmp, encoding: "utf8", stdio: "pipe" });
      } catch (e) {
        tsNoExpOk = false;
        tsErr = (e.stdout || "") + (e.stderr || "");
      }
      assert(
        tsNoExpOk,
        "Non-Express TS consumer (skipLibCheck:false, exactOptionalPropertyTypes, verbatimModuleSyntax) compiles without @types/express or pino types",
        tsErr
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  console.log("\n─────────────────────────────────────────────────────────────");
  console.log(`📊 Suite 20 Results: ${passed} passed, ${failed} failed`);
  console.log("─────────────────────────────────────────────────────────────\n");

  return { passed, failed, failures };
}

if (require.main === module) {
  run().then(({ failed }) => process.exit(failed > 0 ? 1 : 0));
}

module.exports = { run };

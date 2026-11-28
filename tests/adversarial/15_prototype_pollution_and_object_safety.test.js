/**
 * @file tests/adversarial/15_prototype_pollution_and_object_safety.test.js
 * ─────────────────────────────────────────────────────────────────────────────
 * ADVERSARIAL SUITE 15: PROTOTYPE POLLUTION, PROTOTYPE KEYS & SANITIZATION DOS
 * ─────────────────────────────────────────────────────────────────────────────
 * Attacks Object.prototype lookup collisions, __proto__ prototype mutation,
 * sparse array / oversized buffer DoS, and revoked proxies across:
 *   1. PG_ERRORS lookup in coerceToAppError
 *   2. Zod & Joi issuesToFieldErrors field map construction
 *   3. Mongoose ValidationError field map construction
 *   4. sanitizeDetails (__proto__, Map, sparse arrays, Buffers, TypedArrays, Proxy)
 *   5. Prisma meta.target non-stringifiable objects
 */

"use strict";

const {
  AppError,
  ValidationError,
  ConflictError,
  ErrorCode,
  coerceToAppError,
  toHttpResponse,
  toErrorResponse,
  sanitizeDetails,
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
  console.log("\n🔥 [ADVERSARIAL SUITE 15] Prototype Pollution, Prototype Keys & Sanitization DoS");
  console.log("─────────────────────────────────────────────────────────────");

  // ── 1. PG_ERRORS Prototype Lookup Collision ────────────────────────────────
  console.log("\n📋 [1] Postgres PG_ERRORS Prototype Lookup Collisions");
  {
    const protoKeys = ["toString", "valueOf", "constructor", "hasOwnProperty", "__proto__", "toLocaleString"];
    for (const key of protoKeys) {
      const pgLike = { code: key, severity: "ERROR", message: "db error" };
      const out = coerceToAppError(pgLike);
      assert(
        out instanceof AppError,
        `coerceToAppError({ code: "${key}", severity: "ERROR" }) MUST return an AppError`,
        `Actual type: ${typeof out}, value: ${String(out)}`
      );
      if (out instanceof AppError) {
        assert(
          out.statusCode === 500 && out.errorCode === ErrorCode.INTERNAL_SERVER_ERROR,
          `Proto key "${key}" maps to 500 INTERNAL_SERVER_ERROR`
        );
      }

      const postgrestLike = { code: key, hint: "check query" };
      const outPg = coerceToAppError(postgrestLike);
      assert(
        outPg instanceof AppError,
        `coerceToAppError({ code: "${key}", hint: "check query" }) MUST return an AppError`,
        `Actual type: ${typeof outPg}`
      );
    }
  }

  // ── 2. Zod & Joi Prototype-Key Path Attacks ────────────────────────────────
  console.log("\n📋 [2] ZodError & Joi ValidationError Prototype-Key Path Attacks");
  {
    const hostileFields = ["toString", "constructor", "valueOf", "hasOwnProperty", "isPrototypeOf", "__proto__"];

    for (const field of hostileFields) {
      const zodErr = Object.assign(new Error("Validation failed"), {
        name: "ZodError",
        issues: [{ path: [field], message: `Invalid ${field}` }],
      });
      const coercedZod = coerceToAppError(zodErr);
      assert(
        coercedZod instanceof ValidationError && coercedZod.statusCode === 400,
        `ZodError on field "${field}" MUST coerce to 400 ValidationError (not crash into 500)`,
        `Actual status: ${coercedZod.statusCode}, code: ${coercedZod.errorCode}`
      );
      assert(
        coercedZod.details &&
          Object.prototype.hasOwnProperty.call(coercedZod.details, field) &&
          Array.isArray(coercedZod.details[field]),
        `ZodError preserves own field entry for "${field}"`,
        `Actual details: ${JSON.stringify(coercedZod.details)}`
      );

      const joiErr = Object.assign(new Error("Validation failed"), {
        name: "ValidationError",
        isJoi: true,
        details: [{ path: [field], message: `Joi invalid ${field}` }],
      });
      const coercedJoi = coerceToAppError(joiErr);
      assert(
        coercedJoi instanceof ValidationError && coercedJoi.statusCode === 400,
        `Joi ValidationError on field "${field}" MUST coerce to 400 ValidationError`,
        `Actual status: ${coercedJoi.statusCode}, code: ${coercedJoi.errorCode}`
      );
    }

    // Non-stringifiable object in Zod path (e.g. Object.create(null) or throwing toString)
    const nullProtoSegment = Object.create(null);
    const throwingToString = {
      toString() {
        throw new Error("toString exploded");
      },
    };
    const zodWeirdPath = Object.assign(new Error("Validation failed"), {
      name: "ZodError",
      issues: [
        { path: [nullProtoSegment], message: "Null-proto path segment" },
        { path: [throwingToString], message: "Throwing path segment" },
        { path: [Symbol("symKey"), 0, "name"], message: "Symbol path segment" },
      ],
    });
    const coercedWeird = coerceToAppError(zodWeirdPath);
    assert(
      coercedWeird instanceof ValidationError && coercedWeird.statusCode === 400,
      "ZodError with Object.create(null)/throwing-toString/Symbol path MUST still coerce to 400 ValidationError",
      `Actual status: ${coercedWeird.statusCode}, code: ${coercedWeird.errorCode}`
    );
  }

  // ── 3. Mongoose ValidationError & Mongo keyValue __proto__ Attacks ─────────
  console.log("\n📋 [3] Mongoose ValidationError & Mongo Duplicate __proto__ Attacks");
  {
    const rawErrors = JSON.parse('{"__proto__":{"message":"Invalid proto"},"email":{"message":"Invalid email"}}');
    const mongooseErr = {
      name: "ValidationError",
      message: "Validation failed",
      errors: rawErrors,
    };
    const coerced = coerceToAppError(mongooseErr);
    assert(coerced instanceof ValidationError, "Mongoose ValidationError with __proto__ coerces to ValidationError");
    assert(
      Object.getPrototypeOf(coerced.details) === Object.prototype || Object.getPrototypeOf(coerced.details) === null,
      "Mongoose details prototype MUST NOT become the error message array",
      `Actual prototype is Array: ${Array.isArray(Object.getPrototypeOf(coerced.details))}`
    );
    assert(
      Object.prototype.hasOwnProperty.call(coerced.details, "__proto__") ||
        Object.prototype.hasOwnProperty.call(coerced.details, "email"),
      "Mongoose details retains validation fields safely",
      `Keys: ${JSON.stringify(Object.keys(coerced.details))}`
    );
    assert(
      Object.prototype.hasOwnProperty.call(coerced.details, "__proto__"),
      "Mongoose __proto__ field error MUST NOT vanish from details",
      `Actual JSON: ${JSON.stringify(coerced.details)}`
    );

    // Null-prototype errors object in Mongoose ValidationError
    const nullProtoErrors = Object.assign(Object.create(null), {
      age: { message: "Too young" },
    });
    const coercedNullProto = coerceToAppError({ name: "ValidationError", errors: nullProtoErrors });
    assert(
      coercedNullProto instanceof ValidationError && coercedNullProto.details.age[0] === "Too young",
      "Mongoose ValidationError with Object.create(null) errors map handled"
    );
  }

  // ── 4. sanitizeDetails __proto__ & Prototype Pollution Attacks ─────────────
  console.log("\n📋 [4] sanitizeDetails __proto__ Prototype Mutation & Map Attacks");
  {
    const hostileJson = JSON.parse('{"__proto__":{"isAdmin":true},"user":"bob"}');
    const sanitized = sanitizeDetails(hostileJson);

    assert(
      ({}.isAdmin) === undefined,
      "Global Object.prototype is NOT polluted"
    );
    assert(
      sanitized && sanitized.isAdmin === undefined,
      "sanitizeDetails MUST NOT mutate returned object's prototype via __proto__ key",
      `Actual sanitized.isAdmin: ${sanitized && sanitized.isAdmin}`
    );
    assert(
      Object.getPrototypeOf(sanitized) === Object.prototype,
      "sanitizeDetails keeps Object.prototype intact on returned object"
    );
    assert(
      Object.prototype.hasOwnProperty.call(sanitized, "__proto__") && sanitized.__proto__.isAdmin === true,
      "sanitizeDetails preserves __proto__ as a harmless own data property (or safely omits it without mutating prototype)",
      `hasOwnProperty(__proto__): ${Object.prototype.hasOwnProperty.call(sanitized, "__proto__")}, JSON: ${JSON.stringify(sanitized)}`
    );

    // {"__proto__": null} attack: turns sanitized.__proto__ setter into null prototype!
    const nullProtoPayload = JSON.parse('{"__proto__":null,"ok":1}');
    const sanitizedNull = sanitizeDetails(nullProtoPayload);
    assert(
      typeof sanitizedNull.hasOwnProperty === "function",
      "sanitizeDetails with {\"__proto__\":null} MUST NOT strip Object.prototype from output",
      `Actual getPrototypeOf: ${Object.getPrototypeOf(sanitizedNull)}, hasOwnProperty: ${typeof sanitizedNull.hasOwnProperty}`
    );

    // Map with __proto__ key
    const hostileMap = new Map([
      ["__proto__", { pollutedViaMap: true }],
      ["safe", 42],
    ]);
    const sanitizedMap = sanitizeDetails(hostileMap);
    assert(
      sanitizedMap && sanitizedMap.pollutedViaMap === undefined,
      "sanitizeDetails(Map) with __proto__ key MUST NOT mutate output prototype",
      `Actual pollutedViaMap: ${sanitizedMap && sanitizedMap.pollutedViaMap}`
    );
  }

  // ── 5. sanitizeDetails DoS: Sparse Arrays, Huge Buffers, TypedArrays ───────
  console.log("\n📋 [5] sanitizeDetails Memory / CPU DoS Guards");
  {
    // 5a. Sparse array with length 5,000,000
    const sparse = [];
    sparse[5_000_000] = "tail";
    const t0 = Date.now();
    const outSparse = sanitizeDetails(sparse);
    const elapsed = Date.now() - t0;
    assert(
      Array.isArray(outSparse) && outSparse.length <= 10_000 && elapsed < 200,
      "Sparse array (length 5,000,001) MUST be bounded instead of allocating 5M nulls",
      `Actual length: ${Array.isArray(outSparse) ? outSparse.length : typeof outSparse}, elapsed: ${elapsed}ms`
    );

    // 5b. Huge Buffer (1MB)
    const hugeBuf = Buffer.alloc(1_000_000, 0x41);
    const outBuf = sanitizeDetails(hugeBuf);
    const bufJsonLen = JSON.stringify(outBuf).length;
    assert(
      bufJsonLen < 100_000,
      "1MB Buffer in details MUST NOT expand into multi-megabyte JSON byte array",
      `Actual serialized Buffer JSON length: ${bufJsonLen}`
    );

    // 5c. Huge TypedArray (Uint8Array 500,000)
    const hugeTyped = new Uint8Array(500_000);
    const outTyped = sanitizeDetails(hugeTyped);
    const typedJsonLen = JSON.stringify(outTyped).length;
    assert(
      typedJsonLen < 100_000,
      "500K Uint8Array in details MUST NOT expand into 500K indexed object keys",
      `Actual serialized Uint8Array JSON length: ${typedJsonLen}`
    );

    // 5d. Huge Set / Map / Plain Object (5,000 items/keys) + infinite Set iterator + throwing size getter
    const hugeSet = new Set(Array.from({ length: 5000 }, (_, i) => i));
    const hugeMap = new Map(Array.from({ length: 5000 }, (_, i) => [`k${i}`, i]));
    const hugeObj = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, i]));
    const outHugeSet = sanitizeDetails(hugeSet);
    const outHugeMap = sanitizeDetails(hugeMap);
    const outHugeObj = sanitizeDetails(hugeObj);
    assert(Array.isArray(outHugeSet) && outHugeSet.length <= 1001, "Huge Set (5,000) capped cleanly");
    assert(Object.keys(outHugeMap).length <= 1001, "Huge Map (5,000) capped cleanly");
    assert(Object.keys(outHugeObj).length <= 1001, "Huge plain Object (5,000) capped cleanly");

    class InfiniteSet extends Set {
      *[Symbol.iterator]() {
        let i = 0;
        while (true) yield i++;
      }
      get size() {
        throw new Error("size bomb");
      }
    }
    const outInfSet = sanitizeDetails(new InfiniteSet());
    assert(
      Array.isArray(outInfSet) && outInfSet.length === 1001 && outInfSet[1000] === "[truncated]",
      "Infinite Set subclass iterator with throwing size getter stops cleanly at 1000 items"
    );

    // 5e. Hostile options.cause getter on AppError constructor + post-construction throwing details in toJSON
    const { BadRequestError } = require("../../dist/cjs/index.js");
    const hostileCauseOpts = {};
    Object.defineProperty(hostileCauseOpts, "cause", {
      enumerable: true,
      get() {
        throw new Error("constructor cause boom");
      },
    });
    const safeConstructed = new BadRequestError("ok", null, hostileCauseOpts);
    assert(safeConstructed.message === "ok", "AppError constructor survives throwing options.cause getter");

    const throwingDetailsErr = new BadRequestError("ok");
    Object.defineProperty(throwingDetailsErr, "details", {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error("details getter boom");
      },
    });
    const parsedErrJson = JSON.parse(JSON.stringify(throwingDetailsErr));
    assert(
      parsedErrJson.success === false && parsedErrJson.error.details === "[Unreadable]",
      "AppError#toJSON survives throwing details getter"
    );
  }

  // ── 6. Revoked Proxies, Branch Recovery & Prisma Weird Meta ────────────────
  console.log("\n📋 [6] Revoked Proxies, DAG Recovery & Prisma Meta Edge Cases");
  {
    const { proxy: revoked, revoke } = Proxy.revocable({ status: 400, message: "bye" }, {});
    revoke();

    let threw = false;
    try {
      const c = coerceToAppError(revoked);
      const r = toHttpResponse(revoked);
      const s = sanitizeDetails({ nested: revoked });
      void (revoked instanceof AppError);
      assert(c instanceof AppError && c.statusCode === 500, "Revoked proxy coerces safely to 500");
      assert(r.statusCode === 500 && r.body.success === false, "toHttpResponse handles revoked proxy");
      assert(s && s.nested === "[Unserializable]", "sanitizeDetails handles revoked proxy safely");
    } catch (e) {
      threw = true;
      assert(false, "Revoked proxy must never throw", e.message);
    }
    assert(!threw, "All entry points survive revoked Proxy without throwing");

    // Ancestor Set cleanup when a sibling branch throws
    const shared = { tag: "shared" };
    const parent = {
      branchA: {
        toJSON() {
          throw new Error("branchA failed");
        },
        ref: shared,
      },
      branchB: shared,
    };
    const dagOut = sanitizeDetails(parent);
    assert(dagOut.branchB && dagOut.branchB.tag === "shared", "Shared object in branchB not broken by sibling failure");

    // Set and Map circularity
    const circSet = new Set();
    circSet.add(circSet);
    const circMap = new Map();
    circMap.set("self", circMap);
    const outCycles = sanitizeDetails({ circSet, circMap });
    assert(outCycles.circSet[0] === "[Circular]", "Circular Set safely marked [Circular]");
    assert(outCycles.circMap.self === "[Circular]", "Circular Map safely marked [Circular]");

    // Self-returning and multi-hop toJSON
    const selfJson = {
      toJSON() {
        return this;
      },
    };
    assert(sanitizeDetails(selfJson) === "[Unserializable]", "Self-returning toJSON stops safely");

    // Prisma P2002 with Object.create(null) in meta.target
    const prismaBadMeta = {
      name: "PrismaClientKnownRequestError",
      code: "P2002",
      meta: { target: [Object.create(null)] },
      clientVersion: "5.10.0",
    };
    const coercedPrisma = coerceToAppError(prismaBadMeta);
    assert(
      coercedPrisma instanceof ConflictError && coercedPrisma.statusCode === 409,
      "Prisma P2002 with Object.create(null) in meta.target MUST still coerce to 409 ConflictError",
      `Actual status: ${coercedPrisma.statusCode}, code: ${coercedPrisma.errorCode}`
    );

    // Throwing Proxy getPrototypeOf trap with status: 400
    const badProtoProxy = new Proxy(
      { status: 400, message: "bad" },
      {
        getPrototypeOf() {
          throw new Error("getPrototypeOf trap exploded");
        },
      }
    );
    const coercedProtoTrap = coerceToAppError(badProtoProxy);
    assert(coercedProtoTrap instanceof AppError, "Proxy with throwing getPrototypeOf does not crash coerceToAppError");
  }

  console.log("\n─────────────────────────────────────────────────────────────");
  console.log(`📊 Suite 15 Results: ${passed} passed, ${failed} failed`);
  console.log("─────────────────────────────────────────────────────────────\n");

  return { passed, failed, failures };
}

if (require.main === module) {
  run().then(({ failed }) => process.exit(failed > 0 ? 1 : 0));
}

module.exports = { run };

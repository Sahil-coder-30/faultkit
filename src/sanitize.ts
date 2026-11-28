/**
 * @file src/sanitize.ts
 * @description Dependency-free helpers that turn untrusted values into data that is
 *              always safe to send over the wire or write to a log.
 *
 * Kept in its own module (with zero internal imports) so that `AppError`,
 * `format`, and `express` can all share it without circular imports.
 */

const MAX_DEPTH = 20;
/** Longest array/Set/Map/object kept in details. Larger collections are cut so one bad value cannot eat memory. */
const MAX_ARRAY_ITEMS = 1000;
const MAX_OBJECT_KEYS = 1000;

/** Reads a property without letting a throwing getter or proxy trap escape. */
export function readSafe(obj: unknown, key: PropertyKey, fallback?: unknown): unknown {
  if (obj === null || (typeof obj !== "object" && typeof obj !== "function")) return fallback;
  try {
    return (obj as Record<PropertyKey, unknown>)[key];
  } catch {
    return fallback;
  }
}

/** Reads a string property safely, returning `fallback` when missing, non-string, or throwing. */
export function readSafeString(obj: unknown, key: PropertyKey, fallback: string): string {
  const val = readSafe(obj, key, fallback);
  return typeof val === "string" ? val : fallback;
}

/**
 * Sets an own, enumerable property. Unlike `obj[key] = value`, a `"__proto__"`
 * key becomes plain data instead of replacing the prototype, and keys such as
 * `"toString"` do not collide with inherited methods.
 */
export function setOwn(obj: object, key: string, value: unknown): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * Converts any value into a JSON-safe structure.
 *
 * Guarantees:
 *  - Never throws (throwing getters, hostile proxies and broken `toJSON` methods are contained).
 *  - `BigInt` values become strings.
 *  - Real circular references become `"[Circular]"`. A shared object that appears
 *    twice (but is not its own ancestor) is serialized both times.
 *  - `Error` values become `{ name, message }` (never the stack).
 *  - `Map` becomes a plain object, `Set` becomes an array.
 *  - `Date` and other values with `toJSON` use their own JSON form.
 *  - Functions, symbols and `undefined` follow `JSON.stringify` rules
 *    (dropped from objects, `null` inside arrays).
 *  - Nesting deeper than 20 levels becomes `"[Max Depth Exceeded]"`.
 *  - Arrays keep their first 1000 items, then a `"[N more items]"` marker.
 *  - Buffers and typed arrays become `"[Binary: N bytes]"`.
 *
 * `null` or `undefined` at the top level returns `null`.
 */
export function sanitizeDetails(details: unknown): unknown {
  if (details === null || details === undefined) return null;
  try {
    const result = sanitizeValue(details, new Set<object>(), 0);
    return result === undefined ? null : result;
  } catch {
    return "[Unserializable Details]";
  }
}

function sanitizeValue(value: unknown, ancestors: Set<object>, depth: number): unknown {
  switch (typeof value) {
    case "string":
    case "boolean":
      return value;
    case "number":
      return Number.isFinite(value) ? value : null;
    case "bigint":
      return value.toString();
    case "undefined":
    case "function":
    case "symbol":
      return undefined;
  }

  if (value === null) return null;
  const obj = value as object;

  if (ancestors.has(obj)) return "[Circular]";
  if (depth >= MAX_DEPTH) return "[Max Depth Exceeded]";

  ancestors.add(obj);
  try {
    // Errors: expose only the safe, human-readable parts.
    if (obj instanceof Error) {
      return {
        name: safeString(readProp(obj, "name"), "Error"),
        message: safeString(readProp(obj, "message"), ""),
      };
    }

    // Buffers and typed arrays: their JSON form is one entry per byte.
    if (ArrayBuffer.isView(obj)) return `[Binary: ${obj.byteLength} bytes]`;

    // Values that define their own JSON form (Date, Buffer, Decimal, ObjectId, ...).
    const toJSON = readProp(obj, "toJSON");
    if (typeof toJSON === "function") {
      let json: unknown;
      try {
        json = (toJSON as (key: string) => unknown).call(obj, "");
      } catch {
        return "[Unserializable]";
      }
      if (json === obj) return "[Unserializable]";
      return sanitizeValue(json, ancestors, depth + 1);
    }

    if (Array.isArray(obj)) {
      const out: unknown[] = [];
      const limit = Math.min(obj.length, MAX_ARRAY_ITEMS);
      for (let i = 0; i < limit; i++) {
        const item = sanitizeValue(readProp(obj, i), ancestors, depth + 1);
        out.push(item === undefined ? null : item);
      }
      if (obj.length > limit) out.push(`[${obj.length - limit} more items]`);
      return out;
    }

    if (obj instanceof Map) {
      const out: Record<string, unknown> = {};
      let count = 0;
      for (const [k, v] of obj) {
        if (count >= MAX_OBJECT_KEYS) {
          const size = readSafe(obj, "size");
          const extra = typeof size === "number" && size > count ? `${size - count} more entries` : "truncated";
          setOwn(out, "[truncated]", extra);
          break;
        }
        const item = sanitizeValue(v, ancestors, depth + 1);
        if (item !== undefined) setOwn(out, safeString(k, "[key]"), item);
        count++;
      }
      return out;
    }

    if (obj instanceof Set) {
      const out: unknown[] = [];
      let count = 0;
      for (const v of obj) {
        if (count >= MAX_ARRAY_ITEMS) {
          const size = readSafe(obj, "size");
          out.push(typeof size === "number" && size > count ? `[${size - count} more items]` : "[truncated]");
          break;
        }
        const item = sanitizeValue(v, ancestors, depth + 1);
        out.push(item === undefined ? null : item);
        count++;
      }
      return out;
    }

    const out: Record<string, unknown> = {};
    const keys = Object.keys(obj);
    const limit = Math.min(keys.length, MAX_OBJECT_KEYS);
    for (let i = 0; i < limit; i++) {
      const key = keys[i];
      const item = sanitizeValue(readProp(obj, key), ancestors, depth + 1);
      if (item !== undefined) setOwn(out, key, item);
    }
    if (keys.length > limit) {
      setOwn(out, "[truncated]", `${keys.length - limit} more keys`);
    }
    return out;
  } catch {
    return "[Unserializable]";
  } finally {
    ancestors.delete(obj);
  }
}

/** Reads a property without letting a throwing getter escape. */
function readProp(obj: object, key: PropertyKey): unknown {
  try {
    return (obj as Record<PropertyKey, unknown>)[key];
  } catch {
    return "[Unreadable]";
  }
}

function safeString(value: unknown, fallback: string): string {
  if (typeof value === "string") return value;
  try {
    return String(value);
  } catch {
    return fallback;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Request / Correlation IDs
// ─────────────────────────────────────────────────────────────────────────────

/** Longest request ID accepted. Longer values are rejected, not truncated. */
export const MAX_REQUEST_ID_LENGTH = 256;

/**
 * Characters allowed in a request ID. Covers UUID, ULID, nanoid, base64,
 * W3C `traceparent` and AWS `X-Amzn-Trace-Id` formats, while blocking
 * whitespace, quotes, angle brackets and control characters.
 */
const REQUEST_ID_PATTERN = /^[A-Za-z0-9\-_.:;,=+/@~#]+$/;

/**
 * Normalizes an untrusted request ID.
 *
 * - Strings are trimmed and must match a safe character set and length limit.
 * - Finite numbers (for example `pino-http`'s default numeric `req.id`) become strings.
 * - Anything else returns `undefined`.
 */
export function normalizeRequestId(value: unknown): string | undefined {
  let id: string;
  if (typeof value === "string") {
    id = value.trim();
  } else if (typeof value === "number" && Number.isFinite(value)) {
    id = String(value);
  } else {
    return undefined;
  }
  if (id.length === 0 || id.length > MAX_REQUEST_ID_LENGTH) return undefined;
  if (!REQUEST_ID_PATTERN.test(id)) return undefined;
  return id;
}

// JSON as it arrives: request bodies, handoff claims, stored profile documents. Everything the Worker
// reads from outside is parsed into these types first, then checked field by field with the guards
// below before any of it is trusted.

export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

export interface JsonObject {
  [key: string]: JsonValue;
}

export function isRecord(value: JsonValue | undefined): value is JsonObject {
  return value !== null && value !== undefined && !Array.isArray(value) && Object(value) === value;
}

export function isText(value: JsonValue | undefined): value is string {
  return String(value) === value;
}

export function isFiniteNumber(value: JsonValue | undefined): value is number {
  return Number.isFinite(value);
}

/** A string of 1 to `max` characters. */
export function isShortText(value: JsonValue | undefined, max: number): value is string {
  return isText(value) && value.length > 0 && value.length <= max;
}

/** Whether the request says, in its Content-Length, that its body is over `max` bytes (so it need not be read at all). */
export function declaredOver(request: Request, max: number): boolean {
  return Number(request.headers.get("content-length") ?? 0) > max;
}

/** The text parsed as JSON, or undefined when it is not JSON. */
export function parseJson(text: string): JsonValue | undefined {
  try {
    const parsed: JsonValue = JSON.parse(text);

    return parsed;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;

    throw error;
  }
}

/** The object at `key`, or an empty one. */
export function recordAt(source: JsonObject, key: string): JsonObject {
  const value = source[key];

  return isRecord(value) ? value : {};
}

/** The array at `key`, or an empty one. */
export function listAt(source: JsonObject, key: string): JsonValue[] {
  const value = source[key];

  return Array.isArray(value) ? value : [];
}

/** A deep copy, through JSON. */
export function copyOf(value: JsonObject): JsonObject {
  const copy: JsonObject = JSON.parse(JSON.stringify(value));

  return copy;
}

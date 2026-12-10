// openGym's sync on the server side (upstream api/server.js PUT /api/data and commitState), over the
// stored document instead of a file. Each profile is one document with a revision: a device PUTs
// with the revision it last saw (`baseRev`, and the write id `baseWid`), a write over a document it
// never saw is a 409 carrying the current one, and the client merges (lib/sync-merge.js) and
// retries. The stamping rules are upstream's own module, imported unchanged.

import { stampPut } from "./upstream.ts";
import type { StampReport } from "./upstream.ts";
import { isFiniteNumber, isRecord, isText, listAt } from "./json.ts";
import type { JsonObject, JsonValue } from "./json.ts";

/** How many earlier write ids a document keeps (`_wids`), as upstream. */
const WID_KEEP = 50;

/** The server's own notes in a stored document, never sent to a client. */
const SERVER_NOTES = new Set(["_unstamped", "_prior"]);

/** Top-level keys that are not a change of anything a person sees: in-progress workout and sync bookkeeping. */
const NOT_A_CHANGE = new Set(["active", "_ts", "_rev", "_wid", "_wids", "_unstamped", "_prior"]);

/** Upstream sync-stamps.js's own bookkeeping, at any depth: the change stamps every edited entry carries. */
const STAMPS = new Set(["_ts", "_f", "_u", "_rev", "_wid", "_wids", "_unstamped", "_prior", "edited", "deleted", "undone"]);

/** A value as a person sees it: without stamps, so restamping an entry is not a change to it. */
const content = (value: JsonValue | undefined): string => JSON.stringify(value ?? null, (key: string, inner: JsonValue) => (STAMPS.has(key) ? undefined : inner));

/** Top-level document keys as a Member reads them in "Changes by Pump It staff"; the rest are Settings. */
const AREAS = new Map([
  ["routines", "Routines"],
  ["programmes", "Routines"],
  ["week", "Weekly plan"],
  ["dayPlan", "Weekly plan"],
  ["queue", "Weekly plan"],
  ["rotation", "Weekly plan"],
  ["scheduleMode", "Weekly plan"],
  ["workouts", "Workout history"],
  ["bodyweight", "Body weight"],
  ["targetW", "Body weight"],
  ["measurements", "Body measurements"],
  ["exWeights", "Exercise weights"],
  ["customEx", "Custom exercises"],
  ["dayNotes", "Notes"],
  ["exNotes", "Notes"],
]);

export type PutCheck = { readonly ok: true; readonly state: JsonObject } | { readonly ok: false; readonly error: string };

export type Commit =
  | { readonly ok: true; readonly next: JsonObject; readonly rev: number; readonly storedRev: number; readonly wid: string }
  | { readonly ok: false; readonly error: string };

export interface CommitOptions {
  readonly overRead: boolean;
  readonly stamped: boolean;
  readonly wid: string;
}

const isEntry = (value: JsonValue): value is JsonObject => isRecord(value);

const isListOrAbsent = (value: JsonValue | undefined): boolean => value === undefined || value === null || Array.isArray(value);

/** A stored document as a client gets it: without the server's own notes. */
export function forClient(state: JsonObject | null): JsonObject | null {
  if (state === null) return null;

  return Object.fromEntries(Object.entries(state).filter(([key]) => !SERVER_NOTES.has(key)));
}

/**
 * Upstream's checks on a pushed `state`: an object with something of the profile in it, whose
 * `workouts` and `routines` are lists (entries that are not objects are dropped, not refused).
 */
export function checkPutState(value: JsonValue | undefined): PutCheck {
  if (!isRecord(value)) return { ok: false, error: Array.isArray(value) ? "invalid state" : "state required" };

  if (!Object.keys(value).some((key) => key !== "_rev" && key !== "_ts")) return { ok: false, error: "state required" };

  if (!isListOrAbsent(value["workouts"]) || !isListOrAbsent(value["routines"])) return { ok: false, error: "invalid state" };

  const state: JsonObject = { ...value };

  for (const key of ["workouts", "routines"]) if (Array.isArray(state[key])) state[key] = listAt(state, key).filter(isEntry);

  return { ok: true, state };
}

/** Whether a PUT's `baseRev`/`baseWid` say the writer last read something other than the stored document. */
export function isConflict(body: JsonObject, rev: number, wid: string | null): boolean {
  const baseRev = body["baseRev"];
  const baseWid = body["baseWid"];

  if (baseRev === undefined || baseRev === null) return false;

  return baseRev !== rev || (isText(baseWid) && wid !== null && baseWid !== wid);
}

function stringsOf(value: JsonValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => isText(item)) : [];
}

/** upstream commitState: the document to store for a push of `state` over `cur`. `state` is changed in place. */
export function commitState(cur: JsonObject | null, state: JsonObject, options: CommitOptions): Commit {
  const curRev = isFiniteNumber(cur?.["_rev"]) ? Number(cur["_rev"]) : 0;

  // In-progress workouts stay device-local.
  delete state["active"];

  // "Reset everything" stamps the profile; the stamp only moves forward.
  if (cur !== null && Number(cur["resetAt"]) > (Number(state["resetAt"]) || 0)) {
    state["resetAt"] = cur["resetAt"] ?? null;

    if (isRecord(cur["resetIds"])) state["resetIds"] = cur["resetIds"];
    else delete state["resetIds"];
  }

  const report: StampReport = {};

  try {
    stampPut(cur, state, { overRead: options.overRead, stamped: options.stamped, report });
  } catch (error) {
    if (error instanceof RangeError) return { ok: false, error: "invalid state" };

    throw error;
  }

  // A writer that does not stamp, whose document the server changed back, takes one revision more.
  const storedRev = report.changed === true ? curRev + 2 : curRev + 1;

  state["_rev"] = storedRev;
  const wids = stringsOf(cur?.["_wids"]);
  const lastWid = cur?.["_wid"];

  if (isText(lastWid)) wids.push(lastWid);

  state["_wids"] = wids.slice(-WID_KEEP);
  state["_wid"] = options.wid;

  try {
    JSON.stringify(state);
  } catch (error) {
    if (error instanceof RangeError) return { ok: false, error: "invalid state" };

    throw error;
  }

  return { ok: true, next: state, rev: curRev + 1, storedRev, wid: options.wid };
}

/** What an empty profile already holds for any area: nothing set yet. */
const EMPTY_VALUES = new Set(["null", "false", "0", '""', "[]", "{}"]);

const isEmpty = (value: JsonValue | undefined): boolean => EMPTY_VALUES.has(content(value));

/**
 * The areas a staff write changed, as the Member reads them. A write that changes nothing has none.
 * With no stored document the write is compared with the empty default document, so a first write
 * names only the areas it actually fills, not every area the client sends as an empty default.
 */
export function changedAreas(before: JsonObject | null, after: JsonObject): string[] {
  const old = before ?? {};
  const keys = new Set([...Object.keys(old), ...Object.keys(after)]);
  const differs = (key: string): boolean => (before === null ? !isEmpty(after[key]) : content(old[key]) !== content(after[key]));

  const areas = [...keys].flatMap((key) => (NOT_A_CHANGE.has(key) || !differs(key) ? [] : [AREAS.get(key) ?? "Settings"]));

  return [...new Set(areas)];
}

/** The document's language, for push copy. */
export function langOf(state: JsonObject): string | null {
  const lang = state["lang"];

  return isText(lang) ? lang.slice(0, 16) : null;
}

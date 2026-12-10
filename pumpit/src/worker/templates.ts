// The Template library's JSON (Training v2): routine templates are the library profile's own
// routines; weekly plan templates are D1 rows that point at them per weekday.

import { isRecord, isText, listAt } from "./json.ts";
import type { JsonObject, JsonValue } from "./json.ts";
import type { Plan } from "./store.ts";

const PLAN_ID = /^[A-Za-z0-9_-]{1,64}$/;

const WEEKDAY = /^[0-6]$/;

export const isPlanId = (value: string): boolean => PLAN_ID.test(value);

export interface PlanFields {
  readonly name?: string;
  readonly note?: string;
  readonly week?: Readonly<Record<string, string>>;
}

export type PlanCheck = { readonly ok: true; readonly plan: PlanFields } | { readonly ok: false; readonly error: string };

function nameOf(body: JsonObject): string | null {
  const name = isText(body["name"]) ? body["name"].trim() : "";

  return name === "" || name.length > 80 ? null : name;
}

function weekOf(value: JsonValue | undefined, routineIds: ReadonlySet<string>): Record<string, string> | string {
  if (!isRecord(value)) return "week required";

  const entries = Object.entries(value);

  if (!entries.every(([day]) => WEEKDAY.test(day))) return "week keys are 0 to 6";

  if (!entries.every(([, id]) => isText(id) && routineIds.has(id))) return "week has an unknown routine";

  return Object.fromEntries(entries.filter((entry): entry is [string, string] => isText(entry[1])));
}

/**
 * Checks a plan body against the library's current routine ids. With `partial` (PUT) an absent field
 * stays out of the result; otherwise name and week are required.
 */
export function validatePlan(body: JsonValue | undefined, routineIds: ReadonlySet<string>, partial: boolean): PlanCheck {
  if (!isRecord(body)) return { ok: false, error: "bad plan" };

  let name: string | undefined;
  let note: string | undefined;
  let week: Record<string, string> | undefined;

  if (body["name"] !== undefined || !partial) {
    name = nameOf(body) ?? undefined;

    if (name === undefined) return { ok: false, error: "name must be 1-80 characters" };
  }

  const rawNote = body["note"];

  if (rawNote !== undefined && rawNote !== null) {
    if (!isText(rawNote) || rawNote.length > 500) return { ok: false, error: "note must be at most 500 characters" };

    note = rawNote.trim();
  } else if (!partial || rawNote === null) note = "";

  if (body["week"] !== undefined || !partial) {
    const checked = weekOf(body["week"], routineIds);

    if (isText(checked)) return { ok: false, error: checked };

    week = checked;
  }

  const plan: PlanFields = Object.fromEntries(Object.entries({ name, note, week }).filter(([, value]) => value !== undefined));

  return { ok: true, plan };
}

/** Routine ids in the library's state. */
export function routineIdsOf(state: JsonObject | null): Set<string> {
  return new Set(
    listAt(state ?? {}, "routines")
      .filter(isRecord)
      .map((routine) => routine["id"])
      .filter((id): id is string => isText(id)),
  );
}

export const publicPlan = (plan: Plan): JsonObject => ({ id: plan.id, name: plan.name, note: plan.note, week: { ...plan.week } });

/**
 * GET /api/pumpit/templates: the library's routines, the custom exercises they use, and the plans
 * (days whose routine has since been deleted are dropped as the plan is read).
 */
export function buildTemplates(state: JsonObject | null, plans: ReadonlyArray<Plan>): JsonObject {
  const source = state ?? {};

  const routines = listAt(source, "routines")
    .filter(isRecord)
    .filter((routine) => isText(routine["id"]) && routine["id"] !== "");

  const ids = new Set(routines.map((routine) => String(routine["id"])));
  const used = new Set(routines.flatMap((routine) => listAt(routine, "ex").map((exercise) => (isRecord(exercise) ? exercise["id"] : null))));
  const customEx = listAt(source, "customEx").filter((custom) => isRecord(custom) && used.has(custom["id"] ?? null));

  return {
    routines: routines.map((routine) => ({
      id: routine["id"] ?? "",
      name: isText(routine["name"]) ? routine["name"] : "",
      emoji: isText(routine["emoji"]) ? routine["emoji"] : "",
      exercises: listAt(routine, "ex").length,
      routine,
    })),
    customEx,
    plans: plans.map((plan) => ({
      ...publicPlan(plan),
      week: Object.fromEntries(Object.entries(plan.week).filter(([, id]) => ids.has(id))),
    })),
  };
}

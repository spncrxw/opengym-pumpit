// Server-sent reminders: upstream's 10-second tick over every user (api/server.js), turned around. A
// Member's save tells the scheduler when each of their reminders is next due (`remindersOf`, only
// when the settings changed); the scheduler keeps one row per Member and kind and one alarm at the
// earliest; when a row comes due, `decide` reads that Member's profile once and applies upstream's
// own rules (queue.js, nudge.js, checkin-reminder.js, wrapped.js) to say what to send, if anything.
//
// Kinds, as upstream:
// - day: "Workout planned today", at reminder.time, owed for 15 minutes, once per local date.
// - nudge: the missed-workout nudge, opt-in on top of the reminder, from 20:00 (or 2 h after the
//   reminder) until 21:30, once per local date, never while a workout is under way.
// - checkin: a measurement, weigh-in or photo due, at its own time, owed for 15 minutes.
// - wrapped: "Your year", once a year on 1 December from 18:00. Upstream uses the server's clock;
//   here it is the Member's reminder zone (UTC without one).

import { dayAfter, instantAt, localTime, minuteOf } from "./clock.ts";
import type { LocalTime } from "./clock.ts";
import { isRecord, isText, listAt, recordAt } from "./json.ts";
import type { JsonObject } from "./json.ts";
import type { VapidKeys } from "./env.ts";
import { sendPush } from "./push.ts";
import type { JobSql } from "./rest-timers.ts";
import type { Store } from "./store.ts";
import {
  checkinDueKeys,
  checkinDueKind,
  checkinPush,
  checkinReminderOf,
  dayReminderPush,
  effectiveRoutineId,
  excusedOn,
  nudgeFor,
  nudgeMinute,
  nudgePush,
  nudgeWindowOpen,
  toneOf,
  wrappedPush,
  wrappedPushOwed,
  wrappedSummary,
} from "./upstream.ts";
import type { PushCopy } from "./upstream.ts";

export type ReminderKind = "day" | "nudge" | "checkin" | "wrapped";

/** One reminder a Member has on: when it opens on their clock and for how long it stays owed. */
export interface ReminderPlan {
  readonly kind: ReminderKind;
  readonly tz: string;
  /** Minutes after local midnight it opens. */
  readonly minute: number;
  /** Minutes it stays owed after that. */
  readonly window: number;
}

/** What firing a reminder came to: a push to send, nothing owed (settled for that day), or "look again at". */
export type Decision = { readonly send: PushCopy } | { readonly settled: true } | { readonly retryAt: number };

const REMINDER_WINDOW_MIN = 15;

const NUDGE_LATEST = 21 * 60 + 30;

const WRAPPED_MINUTE = 18 * 60;

/** A save this recent means a workout is under way: upstream holds the nudge back for one on screen. */
const BUSY_MS = 10 * 60_000;

const MINUTE_MS = 60_000;

const zoneOf = (value: string | undefined): string => (value === undefined || value === "" ? "UTC" : value);

/** The reminders a profile has on, from its settings alone. Changes to this are what reschedule a Member. */
export function remindersOf(state: JsonObject): ReminderPlan[] {
  const reminder = recordAt(state, "reminder");
  const tz = zoneOf(isText(reminder["tz"]) ? reminder["tz"] : undefined);
  const time = isText(reminder["time"]) ? minuteOf(reminder["time"]) : null;
  const plans: ReminderPlan[] = [];

  if (reminder["on"] === true && time !== null) {
    plans.push({ kind: "day", tz, minute: time, window: REMINDER_WINDOW_MIN });

    const nudgeAt = reminder["nudge"] === true && isText(reminder["time"]) ? nudgeMinute(reminder["time"]) : null;

    if (nudgeAt !== null) plans.push({ kind: "nudge", tz, minute: nudgeAt, window: NUDGE_LATEST - nudgeAt });
  }

  const checkin = checkinReminderOf(state);
  const checkinAt = minuteOf(checkin.time);

  if (checkin.on && Object.keys(checkin.items).length > 0 && checkinAt !== null) {
    plans.push({ kind: "checkin", tz: zoneOf(checkin.tz ?? (isText(reminder["tz"]) ? reminder["tz"] : undefined)), minute: checkinAt, window: REMINDER_WINDOW_MIN });
  }

  if (wrappedSummary(state).notify) plans.push({ kind: "wrapped", tz, minute: WRAPPED_MINUTE, window: 24 * 60 - 1 - WRAPPED_MINUTE });

  return plans;
}

/** The key a reminder is sent once per: the local date, or the year for "wrapped". */
export function periodOf(kind: ReminderKind, local: LocalTime): string {
  return kind === "wrapped" ? local.date.slice(0, 4) : local.date;
}

function candidateDates(kind: ReminderKind, today: string): string[] {
  if (kind !== "wrapped") return [today, dayAfter(today)];

  const year = Number(today.slice(0, 4));

  return [`${year}-12-01`, `${year + 1}-12-01`];
}

/**
 * When the reminder next opens, from `nowMs`, skipping the period it was already sent or settled
 * for (`done`). A reminder whose window is open now is due now (its opening, in the past). Null for
 * a zone that does not exist.
 */
export function nextDue(plan: ReminderPlan, nowMs: number, done: string | null): number | null {
  const local = localTime(nowMs, plan.tz);

  if (local === null) return null;

  for (const date of candidateDates(plan.kind, local.date)) {
    const opens = instantAt(date, plan.minute, plan.tz);
    const period = plan.kind === "wrapped" ? date.slice(0, 4) : date;

    if (period !== done && nowMs <= opens + plan.window * MINUTE_MS) return opens;
  }

  // Not reached: the second candidate is a whole period later, so its window is never over yet.
  return null;
}

function routineById(state: JsonObject, id: string): JsonObject | undefined {
  return listAt(state, "routines")
    .filter(isRecord)
    .find((routine) => routine["id"] === id);
}

function dayReminder(state: JsonObject, local: LocalTime): Decision {
  if (recordAt(state, "reminder")["on"] !== true) return { settled: true };

  if (listAt(state, "workouts").some((workout) => isRecord(workout) && workout["d"] === local.date)) return { settled: true };

  if (excusedOn(state, local.date)) return { settled: true };

  const id = effectiveRoutineId(state, local.date);

  // A rest day: nothing planned.
  if (id === null) return { settled: true };

  return { send: dayReminderPush(state["lang"], routineById(state, id)) };
}

function nudgeReminder(state: JsonObject, local: LocalTime, context: FireContext): Decision {
  const reminder = recordAt(state, "reminder");
  const time = isText(reminder["time"]) ? reminder["time"] : "";

  if (reminder["on"] !== true || reminder["nudge"] !== true || !nudgeWindowOpen(time, local.hhmm)) return { settled: true };

  // A session under way: today's workout in the making. Look again in a while.
  if (context.lastWriteMs !== null && context.nowMs - context.lastWriteMs < BUSY_MS) return { retryAt: context.lastWriteMs + BUSY_MS };

  const id = nudgeFor(state, local.date);

  if (id === null) return { settled: true };

  return { send: nudgePush(state["lang"], toneOf(reminder), routineById(state, id), local.date) };
}

function checkinReminder(state: JsonObject, local: LocalTime): Decision {
  const kind = checkinDueKind(checkinDueKeys(state, local.date));

  return kind === null ? { settled: true } : { send: checkinPush(state["lang"], kind) };
}

function wrappedReminder(state: JsonObject, local: LocalTime): Decision {
  const year = Number(local.date.slice(0, 4));

  if (!local.date.endsWith("-12-01") || local.minute < WRAPPED_MINUTE) return { settled: true };

  const summary = wrappedSummary(state);

  return wrappedPushOwed({ wrappedPush: null }, summary, year) ? { send: wrappedPush(summary.lang, year) } : { settled: true };
}

export interface FireContext {
  readonly nowMs: number;
  /** When the profile was last written, for the nudge's "workout under way" check. */
  readonly lastWriteMs: number | null;
}

/** What the reminder owes now, by upstream's rules; outside its window, nothing (settled). */
export function decide(plan: ReminderPlan, state: JsonObject, local: LocalTime, context: FireContext): Decision {
  const late = local.minute - plan.minute;

  if (late < 0 || late > plan.window) return { settled: true };

  if (plan.kind === "day") return dayReminder(state, local);

  if (plan.kind === "nudge") return nudgeReminder(state, local, context);

  return plan.kind === "checkin" ? checkinReminder(state, local) : wrappedReminder(state, local);
}

/* ---------- the scheduler's book of reminders ---------- */

export interface DueReminder {
  readonly userId: string;
  readonly plan: ReminderPlan;
  readonly done: string | null;
}

const KINDS = new Set<string>(["day", "nudge", "checkin", "wrapped"]);

const isKind = (value: string): value is ReminderKind => KINDS.has(value);

/** Every Member's reminders, one row per Member and kind, in the scheduler Durable Object's SQLite. */
export class ReminderBook {
  readonly #sql: JobSql;

  constructor(sql: JobSql) {
    this.#sql = sql;
    this.#sql.exec(
      `CREATE TABLE IF NOT EXISTS reminders (
        user_id TEXT NOT NULL, kind TEXT NOT NULL, tz TEXT NOT NULL, minute INTEGER NOT NULL, window INTEGER NOT NULL,
        due INTEGER, done TEXT, PRIMARY KEY (user_id, kind)
      )`,
    );
    this.#sql.exec("CREATE INDEX IF NOT EXISTS reminders_due ON reminders(due)");
  }

  /**
   * Replaces a Member's reminders with `plans`, keeping what was already sent or settled for its
   * period. A reminder switched off keeps its `done` (inert, never due), so switching it back on the
   * same day cannot send it twice; one that never fired is deleted.
   */
  plan(userId: string, plans: ReadonlyArray<ReminderPlan>, nowMs: number): void {
    const kinds = plans.map((plan) => plan.kind);
    const others = `user_id = ? AND kind NOT IN (${kinds.map(() => "?").join(", ") || "''"})`;

    this.#sql.exec(`DELETE FROM reminders WHERE ${others} AND done IS NULL`, userId, ...kinds);
    this.#sql.exec(`UPDATE reminders SET due = NULL WHERE ${others}`, userId, ...kinds);

    for (const plan of plans) {
      const [row] = this.#sql.exec("SELECT done FROM reminders WHERE user_id = ? AND kind = ?", userId, plan.kind).toArray();
      const done = row?.["done"] === null || row?.["done"] === undefined ? null : String(row["done"]);

      this.#sql.exec(
        "INSERT OR REPLACE INTO reminders (user_id, kind, tz, minute, window, due, done) VALUES (?, ?, ?, ?, ?, ?, ?)",
        userId,
        plan.kind,
        plan.tz,
        plan.minute,
        plan.window,
        nextDue(plan, nowMs, done),
        done,
      );
    }
  }

  /** The `limit` earliest reminders due by `nowMs`. They stay booked until `settle`, `retry` or `park` moves them on. */
  due(nowMs: number, limit: number): DueReminder[] {
    return this.#sql
      .exec("SELECT * FROM reminders WHERE due IS NOT NULL AND due <= ? ORDER BY due LIMIT ?", nowMs, limit)
      .toArray()
      .flatMap((row) => {
        const kind = String(row["kind"]);

        if (!isKind(kind)) return [];

        const plan: ReminderPlan = { kind, tz: String(row["tz"]), minute: Number(row["minute"]), window: Number(row["window"]) };

        return [{ userId: String(row["user_id"]), plan, done: row["done"] === null ? null : String(row["done"]) }];
      });
  }

  /** Sent, or nothing owed, for `period`: next due in the period after. */
  settle(reminder: DueReminder, period: string, nowMs: number): void {
    this.#sql.exec(
      "UPDATE reminders SET done = ?, due = ? WHERE user_id = ? AND kind = ?",
      period,
      nextDue(reminder.plan, nowMs, period),
      reminder.userId,
      reminder.plan.kind,
    );
  }

  /** Looked at too early (a workout under way): due again at `atMs`. */
  retry(reminder: DueReminder, atMs: number): void {
    this.#sql.exec("UPDATE reminders SET due = ? WHERE user_id = ? AND kind = ?", atMs, reminder.userId, reminder.plan.kind);
  }

  /** Not due until the Member's settings or subscriptions change (`plan` sets it again): nothing to fire now, and not sent. */
  park(reminder: DueReminder): void {
    this.#sql.exec("UPDATE reminders SET due = NULL WHERE user_id = ? AND kind = ?", reminder.userId, reminder.plan.kind);
  }

  /** The earliest due reminder, or null. */
  nextDue(): number | null {
    const [row] = this.#sql.exec("SELECT MIN(due) AS due FROM reminders").toArray();
    const due = row?.["due"];

    return due === null || due === undefined ? null : Number(due);
  }
}

/* ---------- firing one ---------- */

export interface FireDeps {
  readonly store: Store;
  readonly vapid: VapidKeys | null;
  readonly book: ReminderBook;
  readonly nowMs: number;
}

/** How long a reminder waits after a transient failure. Its own window ends the retries: outside it, `decide` settles. */
export const RETRY_BACKOFF_MS = 2 * MINUTE_MS;

async function fireOnce(deps: FireDeps, reminder: DueReminder, local: LocalTime, period: string): Promise<void> {
  const user = await deps.store.userById(reminder.userId);

  // A Member who is gone has nothing to remind.
  if (user === null) return deps.book.park(reminder);

  // No push subscription, no reminder: nothing else is read (upstream's tick skips them the same way).
  // Not settled: a subscription made later in the window re-plans it (api.ts subscribe, R215).
  if ((await deps.store.subsOf(user.id)).length === 0) return deps.book.park(reminder);

  const state = (await deps.store.readDocument(user.id))?.state ?? null;

  if (state === null) return deps.book.settle(reminder, period, deps.nowMs);

  const decision = decide(reminder.plan, state, local, { nowMs: deps.nowMs, lastWriteMs: user.wrote });

  if ("retryAt" in decision) return deps.book.retry(reminder, decision.retryAt);

  if ("send" in decision && (await sendPush(deps.store, deps.vapid, { userId: user.id, deviceId: null }, decision.send)) === "failed") {
    return deps.book.retry(reminder, deps.nowMs + RETRY_BACKOFF_MS);
  }

  // Booked as done only now that the decision is made and any send went out (or had nowhere to go).
  deps.book.settle(reminder, period, deps.nowMs);
}

/** One reminder come due: upstream's rules on the Member's profile, then booked for its next period. */
export async function fireReminder(deps: FireDeps, reminder: DueReminder): Promise<void> {
  const local = localTime(deps.nowMs, reminder.plan.tz);

  // A zone that no longer exists: the row is parked until the Member's settings change.
  if (local === null) return deps.book.park(reminder);

  try {
    await fireOnce(deps, reminder, local, periodOf(reminder.plan.kind, local));
  } catch (error) {
    // A D1 or push hiccup is not the Member's reminder done: it stays owed, tried again shortly.
    console.error("reminder failed, retrying", reminder.userId, reminder.plan.kind, error);
    deps.book.retry(reminder, deps.nowMs + RETRY_BACKOFF_MS);
  }
}

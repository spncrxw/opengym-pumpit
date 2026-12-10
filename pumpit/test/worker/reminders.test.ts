// Server-sent reminders on the push scheduler: what a profile has on, when each is next due on the
// Member's own clock, upstream's rules for whether it is owed, and the book the Durable Object keeps.

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue, SQLOutputValue } from "node:sqlite";
import { test } from "node:test";

import { instantAt, localTime } from "../../src/worker/clock.ts";
import type { LocalTime } from "../../src/worker/clock.ts";
import type { JsonObject } from "../../src/worker/json.ts";
import { ReminderBook, decide, fireReminder, nextDue, remindersOf } from "../../src/worker/reminders.ts";
import type { ReminderPlan } from "../../src/worker/reminders.ts";
import type { JobSql } from "../../src/worker/rest-timers.ts";
import { Store } from "../../src/worker/store.ts";
import { call, harness, signIn } from "./fakes.ts";

const TZ = "America/Toronto";

const cell = (value: SQLOutputValue): string | null => (value === null || value instanceof Uint8Array ? null : String(value));

function sqlOf(db: DatabaseSync): JobSql {
  return {
    exec: (query: string, ...bindings: ReadonlyArray<SQLInputValue>) => {
      const statement = db.prepare(query);

      if (statement.columns().length === 0) {
        statement.run(...bindings);

        return { toArray: () => [] };
      }

      const rows = statement.all(...bindings);

      return { toArray: () => rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, cell(value)]))) };
    },
  };
}

/** A Wednesday (getDay 3) in Toronto with a push routine planned for it. */
const WEDNESDAY = "2026-07-15";

const profile = (extra: JsonObject = {}): JsonObject => ({
  lang: "en",
  reminder: { on: true, time: "07:00", tz: TZ, nudge: true },
  routines: [{ id: "r1", name: "Push", ex: [] }],
  week: { 3: "r1" },
  workouts: [],
  ...extra,
});

const at = (date: string, hhmm: string): number => instantAt(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), TZ);

function local(ms: number): LocalTime {
  const time = localTime(ms, TZ);

  if (time === null) throw new Error("no such zone");

  return time;
}

const plan = (kind: ReminderPlan["kind"], plans: ReminderPlan[]): ReminderPlan => {
  const found = plans.find((candidate) => candidate.kind === kind);

  if (found === undefined) throw new Error(`no ${kind} plan`);

  return found;
};

test("remindersOf: the day reminder, the nudge after it, check-in on its own, wrapped unless switched off", () => {
  const plans = remindersOf(profile({ checkinReminder: { on: true, time: "08:15", items: { weight: { every: 7 } } } }));

  assert.deepEqual(
    plans.map((candidate) => candidate.kind),
    ["day", "nudge", "checkin", "wrapped"],
  );
  assert.deepEqual(plan("day", plans), { kind: "day", tz: TZ, minute: 420, window: 15 });
  assert.deepEqual(plan("nudge", plans), { kind: "nudge", tz: TZ, minute: 20 * 60, window: 90 });
  assert.equal(plan("checkin", plans).minute, 8 * 60 + 15);
  assert.deepEqual(
    remindersOf({ reminder: { on: false }, wrappedNotify: false }).map((candidate) => candidate.kind),
    [],
  );
  assert.equal(plan("nudge", remindersOf(profile({ reminder: { on: true, time: "19:00", tz: TZ, nudge: true } }))).minute, 21 * 60);
});

test("nextDue: today's opening while its window is open, tomorrow's once it closed or was done", () => {
  const day = plan("day", remindersOf(profile()));

  assert.equal(nextDue(day, at(WEDNESDAY, "06:00"), null), at(WEDNESDAY, "07:00"));
  assert.equal(nextDue(day, at(WEDNESDAY, "07:10"), null), at(WEDNESDAY, "07:00"));
  assert.equal(nextDue(day, at(WEDNESDAY, "07:20"), null), at("2026-07-16", "07:00"));
  assert.equal(nextDue(day, at(WEDNESDAY, "07:05"), WEDNESDAY), at("2026-07-16", "07:00"));

  const wrapped = plan("wrapped", remindersOf(profile()));

  assert.equal(nextDue(wrapped, at(WEDNESDAY, "07:00"), null), at("2026-12-01", "18:00"));
  assert.equal(nextDue(wrapped, at("2026-12-01", "19:00"), "2026"), at("2027-12-01", "18:00"));
});

test("decide, day reminder: sent on a planned day; not after a workout, on a rest day or outside its window", () => {
  const day = plan("day", remindersOf(profile()));
  const context = { nowMs: at(WEDNESDAY, "07:01"), lastWriteMs: null };
  const sent = decide(day, profile(), local(context.nowMs), context);

  assert.ok("send" in sent);
  assert.equal(sent.send.tag, "day-reminder");
  assert.match(sent.send.title, /Push/);
  assert.deepEqual(decide(day, profile({ workouts: [{ d: WEDNESDAY }] }), local(context.nowMs), context), { settled: true });
  assert.deepEqual(decide(day, profile({ week: {} }), local(context.nowMs), context), { settled: true });
  assert.deepEqual(decide(day, profile(), local(at(WEDNESDAY, "07:30")), context), { settled: true });
});

test("decide, nudge: held back while a workout is being saved, then sent for the missed day", () => {
  const nudge = plan("nudge", remindersOf(profile()));
  const nowMs = at(WEDNESDAY, "20:05");
  const busy = decide(nudge, profile(), local(nowMs), { nowMs, lastWriteMs: nowMs - 60_000 });

  assert.deepEqual(busy, { retryAt: nowMs - 60_000 + 10 * 60_000 });

  const free = decide(nudge, profile(), local(nowMs), { nowMs, lastWriteMs: nowMs - 3_600_000 });

  assert.ok("send" in free);
  assert.deepEqual(decide(nudge, profile({ workouts: [{ d: WEDNESDAY }] }), local(nowMs), { nowMs, lastWriteMs: null }), { settled: true });
});

test("the book: one row per Member and kind, the earliest due for the alarm, done kept across a re-plan", () => {
  const book = new ReminderBook(sqlOf(new DatabaseSync(":memory:")));
  const plans = remindersOf(profile());
  const nowMs = at(WEDNESDAY, "06:00");

  book.plan("u1", plans, nowMs);

  assert.equal(book.nextDue(), at(WEDNESDAY, "07:00"));

  const [due] = book.due(at(WEDNESDAY, "07:00"));

  assert.equal(due?.plan.kind, "day");

  if (due === undefined) return;

  book.settle(due, WEDNESDAY, at(WEDNESDAY, "07:00"));
  book.plan("u1", plans, at(WEDNESDAY, "07:05"));

  assert.deepEqual(book.due(at(WEDNESDAY, "07:10")), []);

  book.plan("u1", [], nowMs);

  assert.equal(book.nextDue(), null);
});

test("fireReminder: no push subscription, nothing read and the day settled; with one, settled and moved on", async () => {
  const h = harness();
  const cookie = await signIn(h);

  await call(h, "PUT", "/api/data", cookie, { state: profile() });

  const store = new Store(h.env.DB);
  const book = new ReminderBook(sqlOf(new DatabaseSync(":memory:")));
  const [user] = h.db.rows("SELECT id FROM users");
  const userId = String(user?.["id"]);
  const nowMs = at(WEDNESDAY, "07:01");

  book.plan(userId, remindersOf(profile()), at(WEDNESDAY, "06:00"));

  const [due] = book.due(nowMs);

  assert.ok(due !== undefined);
  await fireReminder({ store, vapid: null, book, nowMs }, due);

  assert.equal(book.nextDue(), at(WEDNESDAY, "20:00"));
});

test("a save tells the scheduler only when the reminder settings changed", async () => {
  const h = harness();
  const cookie = await signIn(h);
  const plans = () => h.restCalls.filter((entry) => entry.kind === "plan");

  await call(h, "PUT", "/api/data", cookie, { state: profile() });
  await call(h, "PUT", "/api/data", cookie, { state: profile({ workouts: [{ d: WEDNESDAY }] }) });

  assert.equal(plans().length, 1);

  await call(h, "PUT", "/api/data", cookie, { state: profile({ reminder: { on: true, time: "08:00", tz: TZ } }) });

  assert.equal(plans().length, 2);
  assert.deepEqual(
    plans()[1]?.plans?.map((entry) => entry.kind),
    ["day", "wrapped"],
  );
});

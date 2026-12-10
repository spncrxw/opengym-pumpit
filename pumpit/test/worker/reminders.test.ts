// Server-sent reminders on the push scheduler: what a profile has on, when each is next due on the
// Member's own clock, upstream's rules for whether it is owed, and the book the Durable Object keeps.

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue, SQLOutputValue } from "node:sqlite";
import { createECDH, randomBytes } from "node:crypto";
import { test } from "node:test";

import { ALARM_BATCH, ALARM_CONCURRENCY, runAlarm } from "../../src/worker/alarm.ts";
import { instantAt, localTime } from "../../src/worker/clock.ts";
import type { LocalTime } from "../../src/worker/clock.ts";
import type { JsonObject } from "../../src/worker/json.ts";
import { RETRY_BACKOFF_MS, ReminderBook, decide, fireReminder, nextDue, remindersOf } from "../../src/worker/reminders.ts";
import type { ReminderPlan } from "../../src/worker/reminders.ts";
import { RestTimerBook } from "../../src/worker/rest-timers.ts";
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

  const [due] = book.due(at(WEDNESDAY, "07:00"), 100);

  assert.equal(due?.plan.kind, "day");

  if (due === undefined) return;

  book.settle(due, WEDNESDAY, at(WEDNESDAY, "07:00"));
  book.plan("u1", plans, at(WEDNESDAY, "07:05"));

  assert.deepEqual(book.due(at(WEDNESDAY, "07:10"), 100), []);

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

  const [due] = book.due(nowMs, 100);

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

/* ---------- F7: a reminder is not settled for want of a subscription, nor lost by switching it off ---------- */

test("f7: a reminder switched off and on again the same day is not sent twice", () => {
  const db = new DatabaseSync(":memory:");
  const book = new ReminderBook(sqlOf(db));
  const plans = remindersOf(profile());

  book.plan("u1", plans, at(WEDNESDAY, "06:00"));

  const [due] = book.due(at(WEDNESDAY, "07:00"), 100);

  assert.ok(due !== undefined);
  book.settle(due, WEDNESDAY, at(WEDNESDAY, "07:00"));
  // Off (a settled row is kept, inert), then on again.
  book.plan("u1", [], at(WEDNESDAY, "07:02"));

  assert.equal(book.nextDue(), null);

  book.plan("u1", plans, at(WEDNESDAY, "07:05"));

  assert.deepEqual(book.due(at(WEDNESDAY, "07:06"), 100), []);
  // The next day it is due again.
  assert.equal(db.prepare("SELECT due FROM reminders WHERE kind = 'day'").get()?.["due"], at("2026-07-16", "07:00"));
});

/** A browser's own push subscription keys. */
function subscriptionKeys() {
  const ecdh = createECDH("prime256v1");

  ecdh.generateKeys();

  return { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
}

async function subscribed(h: ReturnType<typeof harness>, cookie: string): Promise<void> {
  const answer = await call(h, "POST", "/api/push/subscribe", cookie, { subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: subscriptionKeys() } });

  assert.equal(answer.status, 200);
}

test("f7: no subscription parks the reminder undone; subscribing re-plans it, due at once while its window is open", async () => {
  const h = harness();
  const cookie = await signIn(h);

  await call(h, "PUT", "/api/data", cookie, { state: profile() });

  const store = new Store(h.env.DB);
  const db = new DatabaseSync(":memory:");
  const book = new ReminderBook(sqlOf(db));
  const [user] = h.db.rows("SELECT id FROM users");
  const userId = String(user?.["id"]);
  const nowMs = at(WEDNESDAY, "07:01");

  book.plan(userId, remindersOf(profile()), at(WEDNESDAY, "06:00"));

  const [due] = book.due(nowMs, 100);

  assert.ok(due !== undefined && due.plan.kind === "day");
  await fireReminder({ store, vapid: null, book, nowMs }, due);

  const row = db.prepare("SELECT due, done FROM reminders WHERE kind = 'day'").get();

  assert.equal(row?.["due"], null);
  assert.equal(row?.["done"], null);

  // The Member turns push on: the Worker tells the scheduler again (here, the fake one records it).
  const before = h.restCalls.filter((entry) => entry.kind === "plan").length;

  await subscribed(h, cookie);

  const plans = h.restCalls.filter((entry) => entry.kind === "plan");

  assert.equal(plans.length, before + 1);
  assert.deepEqual(
    plans.at(-1)?.plans?.map((entry) => entry.kind),
    ["day", "nudge", "wrapped"],
  );

  // And the real book, planned again at 07:02, has it due now.
  book.plan(userId, plans.at(-1)?.plans ?? [], at(WEDNESDAY, "07:02"));

  assert.equal(book.due(at(WEDNESDAY, "07:02"), 100)[0]?.plan.kind, "day");
});

/* ---------- F3: a failure is retried, never settled; one alarm does a bounded batch ---------- */

class BrokenStore extends Store {
  override async userById(): Promise<never> {
    throw new Error("D1 is busy");
  }
}

test("f3: a transient error leaves the reminder owed and retried after the backoff", async () => {
  const h = harness();
  const db = new DatabaseSync(":memory:");
  const book = new ReminderBook(sqlOf(db));
  const nowMs = at(WEDNESDAY, "07:01");
  const quiet = console.error;

  book.plan("u1", remindersOf(profile()), at(WEDNESDAY, "06:00"));

  const [due] = book.due(nowMs, 100);

  assert.ok(due !== undefined);
  console.error = () => undefined;

  try {
    await fireReminder({ store: new BrokenStore(h.env.DB), vapid: null, book, nowMs }, due);
  } finally {
    console.error = quiet;
  }

  const row = db.prepare("SELECT due, done FROM reminders WHERE kind = 'day'").get();

  assert.equal(row?.["done"], null);
  assert.equal(row?.["due"], nowMs + RETRY_BACKOFF_MS);
});

test("f3: a push service that is down is retried; one delivery settles the day", async () => {
  const h = harness();
  const cookie = await signIn(h);

  await call(h, "PUT", "/api/data", cookie, { state: profile() });
  await subscribed(h, cookie);

  const ecdh = createECDH("prime256v1");

  ecdh.generateKeys();

  const vapid = { subject: "mailto:ops@example.com", publicKey: ecdh.getPublicKey().toString("base64url"), privateKey: ecdh.getPrivateKey().toString("base64url") };
  const db = new DatabaseSync(":memory:");
  const book = new ReminderBook(sqlOf(db));
  const store = new Store(h.env.DB);
  const [user] = h.db.rows("SELECT id FROM users");
  const userId = String(user?.["id"]);
  const nowMs = at(WEDNESDAY, "07:01");
  const realFetch = globalThis.fetch;
  const status = { value: 503 };
  const sent: string[] = [];

  globalThis.fetch = async (input) => {
    sent.push(String(input instanceof Request ? input.url : input));

    return new Response(null, { status: status.value });
  };

  try {
    book.plan(userId, remindersOf(profile()), at(WEDNESDAY, "06:00"));

    const [due] = book.due(nowMs, 100);

    assert.ok(due !== undefined && due.plan.kind === "day");
    await fireReminder({ store, vapid, book, nowMs }, due);

    const afterFailure = db.prepare("SELECT due, done FROM reminders WHERE kind = 'day'").get();

    assert.equal(afterFailure?.["done"], null);
    assert.equal(afterFailure?.["due"], nowMs + RETRY_BACKOFF_MS);

    status.value = 201;
    await fireReminder({ store, vapid, book, nowMs: nowMs + RETRY_BACKOFF_MS }, due);

    const afterSend = db.prepare("SELECT due, done FROM reminders WHERE kind = 'day'").get();

    assert.equal(afterSend?.["done"], WEDNESDAY);
    assert.equal(afterSend?.["due"], at("2026-07-16", "07:00"));
    assert.deepEqual(sent, ["https://fcm.googleapis.com/fcm/send/abc", "https://fcm.googleapis.com/fcm/send/abc"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

class CountingStore extends Store {
  running = 0;
  peak = 0;
  seen = 0;

  override async userById(): Promise<null> {
    this.running += 1;
    this.seen += 1;
    this.peak = Math.max(this.peak, this.running);
    await new Promise((resolve) => setTimeout(resolve, 1));
    this.running -= 1;

    return null;
  }
}

test("f3: one alarm takes a bounded batch, a few at a time, and leaves the rest due for the next", async () => {
  const h = harness();
  const reminders = new ReminderBook(sqlOf(new DatabaseSync(":memory:")));
  const rests = new RestTimerBook(sqlOf(new DatabaseSync(":memory:")));
  const store = new CountingStore(h.env.DB);
  const total = ALARM_BATCH * 2 + 7;
  const nowMs = at(WEDNESDAY, "07:01");

  for (let index = 0; index < total; index += 1) reminders.plan(`u${index}`, remindersOf(profile()).slice(0, 1), at(WEDNESDAY, "06:00"));

  const ran = async (): Promise<number> => {
    store.seen = 0;
    await runAlarm({ rests, reminders, store, vapid: null, nowMs });

    return store.seen;
  };

  assert.equal(await ran(), ALARM_BATCH);
  assert.ok(store.peak <= ALARM_CONCURRENCY, `${store.peak} at once`);
  // What is left is still due, so the scheduler's re-arm wakes it straight away.
  assert.equal(reminders.due(nowMs, 1000).length, total - ALARM_BATCH);
  assert.ok((reminders.nextDue() ?? Infinity) <= nowMs);
  assert.equal(await ran(), ALARM_BATCH);
  assert.equal(await ran(), 7);
  assert.equal(reminders.due(nowMs, 1000).length, 0);
});

test("f3: rest alerts are taken, then reminders fill the rest of the batch", async () => {
  const h = harness();
  const reminders = new ReminderBook(sqlOf(new DatabaseSync(":memory:")));
  const rests = new RestTimerBook(sqlOf(new DatabaseSync(":memory:")));
  const store = new CountingStore(h.env.DB);
  const nowMs = at(WEDNESDAY, "07:01");

  for (let index = 0; index < 10; index += 1) rests.schedule({ userId: `r${index}`, deviceId: null, due: nowMs - 1000, lang: "en", next: null });

  for (let index = 0; index < ALARM_BATCH; index += 1) reminders.plan(`u${index}`, remindersOf(profile()).slice(0, 1), at(WEDNESDAY, "06:00"));

  await runAlarm({ rests, reminders, store, vapid: null, nowMs });

  assert.equal(rests.nextDue(), null);
  assert.equal(store.seen, ALARM_BATCH - 10);
});

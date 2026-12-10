// What the scheduler's alarm does (R215): a bounded batch of what is due, in small concurrent chunks,
// the rest left booked for the next alarm. Kept out of scheduler.ts, which `cloudflare:workers` makes
// unloadable under node:test.

import type { VapidKeys } from "./env.ts";
import { sendPush } from "./push.ts";
import { fireReminder } from "./reminders.ts";
import type { ReminderBook } from "./reminders.ts";
import type { RestTimerBook } from "./rest-timers.ts";
import { restTimerPush } from "./upstream.ts";
import type { Store } from "./store.ts";

/** Most rest alerts and reminders one alarm handles: each costs a few D1 calls and a fetch per subscription, and an invocation's subrequests are capped. */
export const ALARM_BATCH = 25;

/** How many of them run at once. */
export const ALARM_CONCURRENCY = 5;

export interface AlarmDeps {
  readonly rests: RestTimerBook;
  readonly reminders: ReminderBook;
  readonly store: Store;
  readonly vapid: VapidKeys | null;
  readonly nowMs: number;
}

async function inChunks(tasks: ReadonlyArray<() => Promise<void>>): Promise<void> {
  if (tasks.length === 0) return;

  await Promise.all(tasks.slice(0, ALARM_CONCURRENCY).map((task) => task()));

  return inChunks(tasks.slice(ALARM_CONCURRENCY));
}

/**
 * Handles up to ALARM_BATCH due items, rest alerts first. What is left stays due, so the scheduler's
 * re-arm (the earliest due time, already past) wakes it again at once.
 */
export async function runAlarm(deps: AlarmDeps): Promise<void> {
  const { rests, reminders, store, vapid, nowMs } = deps;
  // Taken before sending: an alarm that throws is retried, and a rest alert is worthless by then.
  const jobs = rests.takeDue(nowMs, ALARM_BATCH);
  const owed = reminders.due(nowMs, ALARM_BATCH - jobs.length);
  const send = { store, vapid, book: reminders, nowMs };

  await inChunks([
    ...jobs.map((job) => async () => {
      await sendPush(store, vapid, { userId: job.userId, deviceId: job.deviceId }, restTimerPush(job.lang, job.next)).catch((error: Error) => {
        console.error("rest alert failed", job.userId, error.message);
      });
    }),
    ...owed.map((reminder) => () => fireReminder(send, reminder)),
  ]);
}

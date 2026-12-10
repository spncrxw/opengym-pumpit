// The one push scheduler Durable Object (idFromName("push-scheduler")): every user's pending rest
// timers (rest-timers.ts) and every Member's server-sent reminders (reminders.ts) in its SQLite, and a
// single alarm at the earliest due time across all of them. Nothing runs on a timer otherwise: no
// cron, no per-user object. Loaded only by entry.ts: `cloudflare:workers` is not loadable under
// node:test, so the logic it drives lives in those two modules and in fireReminder (reminders.ts).

import { DurableObject } from "cloudflare:workers";
import { settingsOf } from "./env.ts";
import type { TrainingEnv } from "./env.ts";
import { sendPush } from "./push.ts";
import { ReminderBook, fireReminder } from "./reminders.ts";
import type { ReminderPlan } from "./reminders.ts";
import { RestTimerBook } from "./rest-timers.ts";
import type { RestJob } from "./rest-timers.ts";
import { Store } from "./store.ts";
import { restTimerPush } from "./upstream.ts";

export class PushScheduler extends DurableObject<TrainingEnv> {
  readonly #rests: RestTimerBook;
  readonly #reminders: ReminderBook;

  constructor(ctx: DurableObjectState, env: TrainingEnv) {
    super(ctx, env);
    this.#rests = new RestTimerBook(ctx.storage.sql);
    this.#reminders = new ReminderBook(ctx.storage.sql);
  }

  async schedule(job: RestJob): Promise<void> {
    this.#rests.schedule(job);
    await this.#rearm();
  }

  async cancel(userId: string, deviceId: string | null): Promise<void> {
    this.#rests.cancel(userId, deviceId);
    await this.#rearm();
  }

  /** A Member's reminder settings changed: their reminders from now on. */
  async plan(userId: string, plans: ReminderPlan[]): Promise<void> {
    this.#reminders.plan(userId, plans, Date.now());
    await this.#rearm();
  }

  override async alarm(): Promise<void> {
    const nowMs = Date.now();
    // Taken before sending: an alarm that throws is retried, and a rest alert is worthless by then.
    const rests = this.#rests.takeDue(nowMs);
    const reminders = this.#reminders.due(nowMs);
    const vapid = settingsOf(this.env).vapid;
    const store = new Store(this.env.DB);
    const send = { store, vapid, book: this.#reminders, nowMs };

    await Promise.all([
      ...rests.map((job) => sendPush(store, vapid, { userId: job.userId, deviceId: job.deviceId }, restTimerPush(job.lang, job.next))),
      ...reminders.map((reminder) => fireReminder(send, reminder)),
    ]);
    await this.#rearm();
  }

  async #rearm(): Promise<void> {
    const next = [this.#rests.nextDue(), this.#reminders.nextDue()].filter((due): due is number => due !== null);

    if (next.length === 0) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.min(...next));
  }
}

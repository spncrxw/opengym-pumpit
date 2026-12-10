// The one scheduler Durable Object (idFromName("rest-timers")): the rest-timer jobs of every user in
// its SQLite (rest-timers.ts) and a single alarm at the next due time. Nothing runs on a timer when
// nobody is resting. Loaded only by entry.ts: `cloudflare:workers` is not loadable under node:test.

import { DurableObject } from "cloudflare:workers";
import { restTimerPush } from "./upstream.ts";
import { settingsOf } from "./env.ts";
import type { TrainingEnv } from "./env.ts";
import { sendPush } from "./push.ts";
import { RestTimerBook } from "./rest-timers.ts";
import type { RestJob } from "./rest-timers.ts";
import { Store } from "./store.ts";

export class RestTimers extends DurableObject<TrainingEnv> {
  readonly #book: RestTimerBook;

  constructor(ctx: DurableObjectState, env: TrainingEnv) {
    super(ctx, env);
    this.#book = new RestTimerBook(ctx.storage.sql);
  }

  async schedule(job: RestJob): Promise<void> {
    this.#book.schedule(job);
    await this.#rearm();
  }

  async cancel(userId: string, deviceId: string | null): Promise<void> {
    this.#book.cancel(userId, deviceId);
    await this.#rearm();
  }

  override async alarm(): Promise<void> {
    // Taken before sending: an alarm that throws is retried, and a rest alert is worthless by then.
    const due = this.#book.takeDue(Date.now());

    await this.#rearm();

    const settings = settingsOf(this.env);
    const store = new Store(this.env.DB);

    await Promise.all(
      due.map((job) => sendPush(store, settings.vapid, { userId: job.userId, deviceId: job.deviceId }, restTimerPush(job.lang, job.next))),
    );
  }

  async #rearm(): Promise<void> {
    const next = this.#book.nextDue();

    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
  }
}

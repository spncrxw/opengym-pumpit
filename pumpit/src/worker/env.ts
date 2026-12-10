// The Worker's bindings and the settings derived from them. Every var has a working default; the two
// secrets have none (no SESSION_SECRET: the Worker refuses to answer; no TRAINING_HANDOFF_SECRET:
// every handoff is refused).

import type { PushSchedulerNamespace, SqlDatabase } from "./bindings.ts";

export interface TrainingEnv {
  readonly DB: SqlDatabase;
  readonly ASSETS: Fetcher;
  /** The one push scheduler: rest timers and reminders (scheduler.ts). */
  readonly SCHEDULER: PushSchedulerNamespace;
  readonly SESSION_SECRET?: string;
  readonly TRAINING_HANDOFF_SECRET?: string;
  readonly BASE_PATH?: string;
  readonly MEDIA?: string;
  readonly ORIGINS?: string;
  readonly SESSION_DAYS?: string;
  readonly VAPID_PUBLIC_KEY?: string;
  readonly VAPID_PRIVATE_KEY?: string;
  readonly VAPID_SUBJECT?: string;
}

export interface Settings {
  /** "/opengym": the app answers only under it. */
  readonly basePath: string;
  /** MEDIA=on|off: the exercise stills and clips are served and shown. */
  readonly media: boolean;
  /** Origins a state-changing request may come from when the browser sends no Sec-Fetch-Site. */
  readonly origins: ReadonlyArray<string>;
  readonly sessionSecret: string;
  readonly handoffSecret: string;
  readonly memberSessionMs: number;
  /** Pump It Staff's Clerk session cap: a staff session never outlives it (R211). */
  readonly staffSessionMs: number;
  readonly vapid: VapidKeys | null;
}

export interface VapidKeys {
  readonly publicKey: string;
  readonly privateKey: string;
  readonly subject: string;
}

const DAY_MS = 86_400_000;

const STAFF_SESSION_MS = 4 * 3_600_000;

const OFF = /^(0|false|no|off)$/i;

function normalisedBase(raw: string | undefined): string {
  const trimmed = (raw ?? "/opengym").trim().replace(/\/+$/, "");

  if (trimmed === "") return "";

  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function vapidOf(env: TrainingEnv): VapidKeys | null {
  const publicKey = env.VAPID_PUBLIC_KEY ?? "";
  const privateKey = env.VAPID_PRIVATE_KEY ?? "";

  if (publicKey === "" || privateKey === "") return null;

  return { publicKey, privateKey, subject: env.VAPID_SUBJECT ?? "mailto:support@pumpit.ca" };
}

export function settingsOf(env: TrainingEnv): Settings {
  const days = Number(env.SESSION_DAYS ?? "90");

  return {
    basePath: normalisedBase(env.BASE_PATH),
    media: !OFF.test(env.MEDIA ?? "on"),
    origins: (env.ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim().replace(/\/+$/, ""))
      .filter((origin) => origin !== ""),
    sessionSecret: env.SESSION_SECRET ?? "",
    handoffSecret: env.TRAINING_HANDOFF_SECRET ?? "",
    memberSessionMs: (Number.isFinite(days) && days >= 1 ? days : 90) * DAY_MS,
    staffSessionMs: STAFF_SESSION_MS,
    vapid: vapidOf(env),
  };
}

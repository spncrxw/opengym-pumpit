// The upstream server modules the Worker runs unchanged (upstream/api), with the types their plain
// JavaScript cannot say. Each one is pure: no file system, no network, no clock it does not take.

import * as checkinReminder from "../../../upstream/api/checkin-reminder.js";
import * as nudge from "../../../upstream/api/nudge.js";
import * as pushMessages from "../../../upstream/api/push-messages.js";
import * as queue from "../../../upstream/api/queue.js";
import * as syncStamps from "../../../upstream/api/sync-stamps.js";
import * as wrapped from "../../../upstream/api/wrapped.js";
import type { JsonObject, JsonValue } from "./json.ts";

/** What stampPut says back: whether the stored document differs from what was sent, beyond stamps. */
export interface StampReport {
  changed?: boolean;
}

export interface StampOptions {
  readonly overRead: boolean;
  readonly stamped: boolean;
  /** stampPut sets `changed` on it; upstream declares it with a null default. */
  readonly report: StampReport | null;
}

export interface PushCopy {
  readonly title: string;
  readonly body: string;
  readonly tag: string;
}

type StampPut = (cur: JsonObject | null, next: JsonObject, options: StampOptions) => void;

type RestTimerPush = (lang: string | null, next: string | null) => PushCopy;

type TestPush = (lang: string | null) => PushCopy;

type CleanNext = (value: string) => string;

// SAFETY: upstream sync-stamps.js stampPut(cur, next, { overRead, stamped, now, report }) reads two
// documents and writes `report.changed`; its JavaScript defaults make TypeScript infer `null` for report.
export const stampPut = syncStamps.stampPut as StampPut;

// SAFETY: upstream push-messages.js restTimerPush(lang, next = null) takes the next set's line or null.
export const restTimerPush = pushMessages.restTimerPush as RestTimerPush;

// SAFETY: upstream push-messages.js testPush(lang) returns { title, body, tag }.
export const testPush = pushMessages.testPush as TestPush;

// SAFETY: upstream push-messages.js cleanNext(v) returns one line of plain text, at most 120 characters.
export const cleanNext = pushMessages.cleanNext as CleanNext;

/* ---------- reminders (upstream's 10-second tick, run here by the scheduler's alarm) ---------- */

/** What wrapped.js reads off a profile for the December push. */
export interface WrappedSummary {
  readonly notify: boolean;
  readonly phone: number | null;
  readonly lang: string;
  readonly years: number[];
}

type RoutineOf = (state: JsonObject, iso: string) => string | null;

type DayReminderPush = (lang: JsonValue | undefined, routine: JsonObject | undefined) => PushCopy;

type NudgePush = (lang: JsonValue | undefined, tone: string, routine: JsonObject | undefined, iso: string) => PushCopy;

// SAFETY: upstream queue.js effectiveRoutineId(S, iso) returns the routine id planned for that date, or null.
export const effectiveRoutineId = queue.effectiveRoutineId as RoutineOf;

// SAFETY: upstream nudge.js excusedOn(S, iso) is true for a day with a note on it (sick, away...).
export const excusedOn = nudge.excusedOn as (state: JsonObject, iso: string) => boolean;

// SAFETY: upstream nudge.js nudgeFor(state, iso) returns the missed routine's id to nudge about, or null.
export const nudgeFor = nudge.nudgeFor as RoutineOf;

// SAFETY: upstream nudge.js nudgeMinute(time) is minutes after midnight, or null past 21:30.
export const nudgeMinute = nudge.nudgeMinute as (reminderTime: string) => number | null;

// SAFETY: upstream nudge.js nudgeWindowOpen(time, hhmm) is a boolean.
export const nudgeWindowOpen = nudge.nudgeWindowOpen as (reminderTime: string, hhmm: string) => boolean;

// SAFETY: upstream nudge.js toneOf(reminder) is one of its NUDGE_TONES.
export const toneOf = nudge.toneOf as (reminder: JsonValue | undefined) => string;

// SAFETY: upstream push-messages.js dayReminderPush(lang, routine) returns { title, body, tag }.
export const dayReminderPush = pushMessages.dayReminderPush as DayReminderPush;

// SAFETY: upstream push-messages.js nudgePush(lang, tone, routine, iso) returns { title, body, tag }.
export const nudgePush = pushMessages.nudgePush as NudgePush;

// SAFETY: upstream checkin-reminder.js reminderOf(S) returns { on, time, tz?, items }.
export const checkinReminderOf = checkinReminder.reminderOf as (state: JsonObject) => { on: boolean; time: string; tz?: string; items: Record<string, JsonObject> };

// SAFETY: upstream checkin-reminder.js dueKeys(S, iso) returns the item keys due that day.
export const checkinDueKeys = checkinReminder.dueKeys as (state: JsonObject, iso: string) => string[];

// SAFETY: upstream checkin-reminder.js dueKind(keys) returns 'photos' | 'measure' | 'both' | null.
export const checkinDueKind = checkinReminder.dueKind as (keys: string[]) => string | null;

// SAFETY: upstream checkin-reminder.js checkinPush(lang, kind) returns { title, body, tag }.
export const checkinPush = checkinReminder.checkinPush as (lang: JsonValue | undefined, kind: string) => PushCopy;

// SAFETY: upstream wrapped.js wrappedSummary(S) returns { notify, phone, lang, years }.
export const wrappedSummary = wrapped.wrappedSummary as (state: JsonObject) => WrappedSummary;

// SAFETY: upstream wrapped.js wrappedPushOwed(user, sum, year) reads only user.disabled and user.wrappedPush.
export const wrappedPushOwed = wrapped.wrappedPushOwed as (user: { wrappedPush: number | null }, sum: WrappedSummary, year: number) => boolean;

// SAFETY: upstream wrapped.js wrappedPush(lang, year) returns { title, body, tag }.
export const wrappedPush = wrapped.wrappedPush as (lang: string, year: number) => PushCopy;

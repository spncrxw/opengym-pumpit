// The upstream server modules the Worker runs unchanged (upstream/api), with the types their plain
// JavaScript cannot say. Each one is pure: no file system, no network, no clock it does not take.

import * as pushMessages from "../../../upstream/api/push-messages.js";
import * as syncStamps from "../../../upstream/api/sync-stamps.js";
import type { JsonObject } from "./json.ts";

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

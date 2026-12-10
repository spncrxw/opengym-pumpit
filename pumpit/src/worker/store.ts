// The D1 layer (migrations/). Every value is a bound parameter (R183).

import type { SqlDatabase } from "./bindings.ts";
import { isRecord, parseJson } from "./json.ts";
import type { JsonObject } from "./json.ts";

/** D1 caps a row at 2 MB; 64 KB of text (at most 192 KB of UTF-8) stays well clear of it. */
const CHUNK = 64 * 1024;

const MAX_SUBS_PER_USER = 20;

export interface UserRow {
  readonly id: string;
  readonly memberId: string;
  readonly name: string;
  readonly rev: number;
  readonly wid: string | null;
  readonly lang: string | null;
  /** The reminder settings the scheduler was last told of (reminders.ts), as JSON. */
  readonly remind: string | null;
  /** When the profile was last written, ms. */
  readonly wrote: number | null;
}

export interface StoredDocument {
  readonly state: JsonObject | null;
  readonly rev: number;
  readonly wid: string | null;
}

export interface AuditEntry {
  readonly ts: number;
  readonly staffId: string;
  readonly staffName: string;
  readonly area: string;
  readonly method: string;
  readonly path: string;
}

/** One profile write: the document as it will be stored, and what it is conditional on. */
export interface DocumentWrite {
  readonly userId: string;
  readonly fromRev: number;
  readonly fromWid: string | null;
  readonly next: JsonObject;
  readonly rev: number;
  readonly wid: string;
  readonly lang: string | null;
  readonly nowMs: number;
  readonly audit: ReadonlyArray<AuditEntry>;
}

export interface Plan {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly week: Readonly<Record<string, string>>;
}

export interface PushSub {
  readonly endpoint: string;
  readonly userId: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly deviceId: string | null;
}

export interface StaffChange {
  readonly ts: number;
  readonly staff: string;
  readonly area: string;
}

interface UserRecord {
  readonly id: string;
  readonly pumpit_member_id: string;
  readonly name: string;
  readonly rev: number;
  readonly wid: string | null;
  readonly lang: string | null;
  readonly remind: string | null;
  readonly wrote: number | null;
}

interface PlanRecord {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly week: string;
}

interface SubRecord {
  readonly endpoint: string;
  readonly user_id: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly device_id: string | null;
}

function userOf(row: UserRecord | null): UserRow | null {
  if (row === null) return null;

  return { id: row.id, memberId: row.pumpit_member_id, name: row.name, rev: row.rev, wid: row.wid, lang: row.lang, remind: row.remind, wrote: row.wrote };
}

function weekOf(text: string): Record<string, string> {
  const value = parseJson(text);

  if (!isRecord(value)) return {};

  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => String(entry[1]) === entry[1]));
}

function planOf(row: PlanRecord): Plan {
  return { id: row.id, name: row.name, note: row.note, week: weekOf(row.week) };
}

function subOf(row: SubRecord): PushSub {
  return { endpoint: row.endpoint, userId: row.user_id, p256dh: row.p256dh, auth: row.auth, deviceId: row.device_id };
}

/** Where the first piece of `text` ends: CHUNK units in, one earlier when that would split a surrogate pair. */
function cutOf(text: string): number {
  const last = text.charCodeAt(CHUNK - 1);

  return last >= 0xd800 && last <= 0xdbff ? CHUNK - 1 : CHUNK;
}

/** The text in pieces of at most CHUNK code units, never cutting a surrogate pair (a lone half would be stored as U+FFFD). */
export function chunksOf(text: string): string[] {
  if (text.length <= CHUNK) return [text];

  const cut = cutOf(text);

  return [text.slice(0, cut), ...chunksOf(text.slice(cut))];
}

export class Store {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  /* ---------- users ---------- */

  async userById(id: string): Promise<UserRow | null> {
    return userOf(await this.#db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<UserRecord>());
  }

  async userByMember(memberId: string): Promise<UserRow | null> {
    return userOf(await this.#db.prepare("SELECT * FROM users WHERE pumpit_member_id = ?").bind(memberId).first<UserRecord>());
  }

  /** Find-or-create by Member ID; the unique index makes two racing first handoffs harmless. The name is refreshed every time. */
  async upsertMemberUser(memberId: string, name: string, newId: string, nowMs: number): Promise<UserRow | null> {
    await this.#db.batch([
      this.#db.prepare("INSERT OR IGNORE INTO users (id, pumpit_member_id, name, created) VALUES (?, ?, ?, ?)").bind(newId, memberId, name, nowMs),
      this.#db.prepare("UPDATE users SET name = ? WHERE pumpit_member_id = ?").bind(name, memberId),
    ]);

    return this.userByMember(memberId);
  }

  /** True when this call is the first to see the jti. `keepUntil` is ms since the epoch. */
  async burnJti(jti: string, keepUntil: number, nowMs: number): Promise<boolean> {
    const [, inserted] = await this.#db.batch([
      this.#db.prepare("DELETE FROM handoff_jti WHERE exp < ?").bind(nowMs),
      this.#db.prepare("INSERT OR IGNORE INTO handoff_jti (jti, exp) VALUES (?, ?)").bind(jti, keepUntil),
    ]);

    return (inserted?.meta.changes ?? 0) > 0;
  }

  /* ---------- the profile document ---------- */

  async revOf(userId: string): Promise<{ readonly rev: number; readonly wid: string | null } | null> {
    return this.#db.prepare("SELECT rev, wid FROM users WHERE id = ?").bind(userId).first<{ rev: number; wid: string | null }>();
  }

  /** The stored document with the revision it was read at, both from one consistent batch. */
  async readDocument(userId: string): Promise<StoredDocument | null> {
    const [head, chunks] = await this.#db.batch<{ rev?: number; wid?: string | null; body?: string }>([
      this.#db.prepare("SELECT rev, wid FROM users WHERE id = ?").bind(userId),
      this.#db.prepare("SELECT body FROM state_chunks WHERE user_id = ? ORDER BY seq").bind(userId),
    ]);

    const row = head?.results[0];

    if (row === undefined) return null;

    const bodies = (chunks?.results ?? []).map((chunk) => chunk.body ?? "");
    const value = bodies.length === 0 ? undefined : parseJson(bodies.join(""));

    return { state: isRecord(value) ? value : null, rev: row.rev ?? 0, wid: row.wid ?? null };
  }

  /**
   * Writes the document only if the profile is still at `fromRev`/`fromWid` (a compare-and-swap in
   * one transaction): the revision moves first, and the chunks and staff audit rows land only when
   * that update was this write's. False when another write got there first.
   */
  async writeDocument(write: DocumentWrite): Promise<boolean> {
    const won = "EXISTS (SELECT 1 FROM users WHERE id = ? AND wid = ?)";

    const statements = [
      this.#db
        .prepare("UPDATE users SET rev = ?, wid = ?, lang = ?, wrote = ? WHERE id = ? AND rev = ? AND wid IS ?")
        .bind(write.rev, write.wid, write.lang, write.nowMs, write.userId, write.fromRev, write.fromWid),
      this.#db.prepare(`DELETE FROM state_chunks WHERE user_id = ? AND ${won}`).bind(write.userId, write.userId, write.wid),
      ...chunksOf(JSON.stringify(write.next)).map((body, seq) =>
        this.#db
          .prepare(`INSERT INTO state_chunks (user_id, seq, body) SELECT ?, ?, ? WHERE ${won}`)
          .bind(write.userId, seq, body, write.userId, write.wid),
      ),
      ...write.audit.map((entry) =>
        this.#db
          .prepare(
            `INSERT INTO staff_audit (ts, user_id, staff_id, staff_name, area, method, path) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${won}`,
          )
          .bind(entry.ts, write.userId, entry.staffId, entry.staffName, entry.area, entry.method, entry.path, write.userId, write.wid),
      ),
    ];

    const [moved] = await this.#db.batch(statements);

    return (moved?.meta.changes ?? 0) === 1;
  }

  /** Records the reminder settings the scheduler now holds for the user. */
  async setRemind(userId: string, remind: string): Promise<void> {
    await this.#db.prepare("UPDATE users SET remind = ? WHERE id = ?").bind(remind, userId).run();
  }

  /* ---------- staff audit ---------- */

  async addStaffAudit(userId: string, entry: AuditEntry): Promise<void> {
    await this.#db
      .prepare("INSERT INTO staff_audit (ts, user_id, staff_id, staff_name, area, method, path) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(entry.ts, userId, entry.staffId, entry.staffName, entry.area, entry.method, entry.path)
      .run();
  }

  async staffChanges(userId: string, limit = 50): Promise<StaffChange[]> {
    const { results } = await this.#db
      .prepare("SELECT ts, staff_name, area FROM staff_audit WHERE user_id = ? ORDER BY id DESC LIMIT ?")
      .bind(userId, limit)
      .all<{ ts: number; staff_name: string; area: string }>();

    return results.map((row) => ({ ts: row.ts, staff: row.staff_name, area: row.area }));
  }

  /* ---------- weekly plan templates ---------- */

  async listPlans(): Promise<Plan[]> {
    const { results } = await this.#db.prepare("SELECT id, name, note, week FROM training_plans ORDER BY created, id").all<PlanRecord>();

    return results.map(planOf);
  }

  async getPlan(id: string): Promise<Plan | null> {
    const row = await this.#db.prepare("SELECT id, name, note, week FROM training_plans WHERE id = ?").bind(id).first<PlanRecord>();

    return row === null ? null : planOf(row);
  }

  async savePlan(plan: Plan, nowMs: number): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO training_plans (id, name, note, week, created, updated) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, note = excluded.note, week = excluded.week, updated = excluded.updated`,
      )
      .bind(plan.id, plan.name, plan.note, JSON.stringify(plan.week), nowMs)
      .run();
  }

  async deletePlan(id: string): Promise<void> {
    await this.#db.prepare("DELETE FROM training_plans WHERE id = ?").bind(id).run();
  }

  /* ---------- push subscriptions ---------- */

  async subByEndpoint(endpoint: string): Promise<PushSub | null> {
    const row = await this.#db.prepare("SELECT * FROM push_subs WHERE endpoint = ?").bind(endpoint).first<SubRecord>();

    return row === null ? null : subOf(row);
  }

  async subsOf(userId: string): Promise<PushSub[]> {
    const { results } = await this.#db.prepare("SELECT * FROM push_subs WHERE user_id = ? ORDER BY created").bind(userId).all<SubRecord>();

    return results.map(subOf);
  }

  /** Upsert, keeping the first `created`, then trims the user back under the cap (oldest first). */
  async putSub(sub: PushSub, nowMs: number): Promise<void> {
    await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO push_subs (endpoint, user_id, p256dh, auth, device_id, created) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
             device_id = COALESCE(excluded.device_id, push_subs.device_id)`,
        )
        .bind(sub.endpoint, sub.userId, sub.p256dh, sub.auth, sub.deviceId, nowMs),
      this.#db
        .prepare(
          `DELETE FROM push_subs WHERE user_id = ?1 AND endpoint NOT IN
             (SELECT endpoint FROM push_subs WHERE user_id = ?1 ORDER BY created DESC LIMIT ?2)`,
        )
        .bind(sub.userId, MAX_SUBS_PER_USER),
    ]);
  }

  async removeSub(userId: string, endpoint: string): Promise<void> {
    await this.#db.prepare("DELETE FROM push_subs WHERE user_id = ? AND endpoint = ?").bind(userId, endpoint).run();
  }

  /** A push endpoint that answered 404 or 410 is gone for good. */
  async dropSubs(endpoints: ReadonlyArray<string>): Promise<void> {
    if (endpoints.length === 0) return;

    await this.#db.batch(endpoints.map((endpoint) => this.#db.prepare("DELETE FROM push_subs WHERE endpoint = ?").bind(endpoint)));
  }
}

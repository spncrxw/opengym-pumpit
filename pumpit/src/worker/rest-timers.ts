// The rest-timer alert (upstream's in-process setTimeout of up to an hour): one job per user and
// device, kept in the scheduler Durable Object's own SQLite, with ONE alarm set to the earliest due
// job. The app schedules on a rest's start and cancels on skip or when the rest ends on screen, so a
// job only fires for a tab that was backgrounded and never got to cancel it.

/** The part of a Durable Object's SqlStorage this uses; node:sqlite stands in for it in tests. */
export interface JobSql {
  exec(query: string, ...bindings: ReadonlyArray<string | number | null>): { toArray(): ReadonlyArray<Record<string, string | number | null>> };
}

export interface RestJob {
  readonly userId: string;
  readonly deviceId: string | null;
  readonly due: number;
  readonly lang: string | null;
  readonly next: string | null;
}

/** Upstream's per-user cap on pending rest timers. */
const MAX_PER_USER = 8;

const keyOf = (userId: string, deviceId: string | null): string => `${userId}:${deviceId ?? ""}`;

const text = (value: string | number | null | undefined): string | null => (value === null || value === undefined ? null : String(value));

export class RestTimerBook {
  readonly #sql: JobSql;

  constructor(sql: JobSql) {
    this.#sql = sql;
    this.#sql.exec(
      `CREATE TABLE IF NOT EXISTS jobs (
        key TEXT PRIMARY KEY, user_id TEXT NOT NULL, device_id TEXT, due INTEGER NOT NULL, lang TEXT, next TEXT
      )`,
    );
  }

  /** Replaces the user's job for that device; the user's oldest are dropped past the cap. */
  schedule(job: RestJob): void {
    this.#sql.exec(
      "INSERT OR REPLACE INTO jobs (key, user_id, device_id, due, lang, next) VALUES (?, ?, ?, ?, ?, ?)",
      keyOf(job.userId, job.deviceId),
      job.userId,
      job.deviceId,
      job.due,
      job.lang,
      job.next,
    );
    this.#sql.exec(
      "DELETE FROM jobs WHERE user_id = ?1 AND key NOT IN (SELECT key FROM jobs WHERE user_id = ?1 ORDER BY due DESC LIMIT ?2)",
      job.userId,
      MAX_PER_USER,
    );
  }

  /** No device id (an older client): everything the user has pending, as upstream. */
  cancel(userId: string, deviceId: string | null): void {
    if (deviceId === null) this.#sql.exec("DELETE FROM jobs WHERE user_id = ?", userId);
    else this.#sql.exec("DELETE FROM jobs WHERE key = ?", keyOf(userId, deviceId));
  }

  /** Removes and returns the `limit` earliest jobs due by `nowMs`; any others stay due. */
  takeDue(nowMs: number, limit: number): RestJob[] {
    const rows = this.#sql.exec("SELECT * FROM jobs WHERE due <= ? ORDER BY due LIMIT ?", nowMs, limit).toArray();

    this.#sql.exec(`DELETE FROM jobs WHERE key IN (${rows.map(() => "?").join(", ") || "''"})`, ...rows.map((row) => String(row["key"])));

    return rows.map((row) => ({
      userId: String(row["user_id"]),
      deviceId: text(row["device_id"]),
      due: Number(row["due"]),
      lang: text(row["lang"]),
      next: text(row["next"]),
    }));
  }

  /** When the alarm should next go off, or null with nothing pending. */
  nextDue(): number | null {
    const [row] = this.#sql.exec("SELECT MIN(due) AS due FROM jobs").toArray();
    const due = row?.["due"];

    return due === null || due === undefined ? null : Number(due);
  }
}

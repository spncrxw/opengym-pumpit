// Wall-clock time in a Member's own zone (the reminder's `tz`, an IANA name), as upstream's userNow():
// a reminder fires by the clock where the Member is, not the server's.

export interface LocalTime {
  /** The local date, YYYY-MM-DD. */
  readonly date: string;
  /** Minutes after local midnight. */
  readonly minute: number;
  /** HH:MM, as upstream's modules take it. */
  readonly hhmm: string;
}

const MINUTE_MS = 60_000;

const DAY_MS = 86_400_000;

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

const formats = new Map<string, Intl.DateTimeFormat>();

function formatFor(tz: string): Intl.DateTimeFormat | null {
  const known = formats.get(tz);

  if (known !== undefined) return known;

  try {
    const format = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });

    formats.set(tz, format);

    return format;
  } catch (error) {
    // An unknown zone name: that reminder is skipped rather than guessed at, as upstream.
    if (error instanceof RangeError) return null;

    throw error;
  }
}

/** The local date and time at `ms` in `tz`, or null for a zone that does not exist. */
export function localTime(ms: number, tz: string): LocalTime | null {
  const format = formatFor(tz);

  if (format === null) return null;

  const parts = new Map(format.formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  const hour = parts.get("hour") ?? "00";
  const minute = parts.get("minute") ?? "00";

  return {
    date: `${parts.get("year") ?? ""}-${parts.get("month") ?? ""}-${parts.get("day") ?? ""}`,
    minute: Number(hour) * 60 + Number(minute),
    hhmm: `${hour}:${minute}`,
  };
}

/** Minutes after midnight of an "HH:MM" time, or null when it is not one. */
export function minuteOf(hhmm: string): number | null {
  const match = HHMM.exec(hhmm);

  return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
}

/** The calendar day after `date` (YYYY-MM-DD). */
export function dayAfter(date: string): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
}

/** How far `tz` is ahead of UTC at `ms`, in ms. */
function offsetAt(ms: number, tz: string): number {
  const local = localTime(ms, tz);

  if (local === null) return 0;

  return Date.parse(`${local.date}T00:00:00Z`) + local.minute * MINUTE_MS - Math.floor(ms / MINUTE_MS) * MINUTE_MS;
}

/**
 * The instant when the wall clock in `tz` reads `minute` on `date`. Across a DST change, a time
 * that does not exist that day is taken an hour later, and one that happens twice, the first time.
 */
export function instantAt(date: string, minute: number, tz: string): number {
  const wall = Date.parse(`${date}T00:00:00Z`) + minute * MINUTE_MS;
  const first = wall - offsetAt(wall, tz);
  const second = wall - offsetAt(first, tz);

  const exact = [first, second].filter((candidate) => {
    const local = localTime(candidate, tz);

    return local !== null && local.date === date && local.minute === minute;
  });

  return exact.length > 0 ? Math.min(...exact) : Math.max(first, second);
}

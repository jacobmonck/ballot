// Times are stored in UTC but chosen and shown in the chapter's own time zone.

function wallClock(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(at);
  const part = (type: string) => Number(parts.find((item) => item.type === type)!.value);
  return Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
}

// Reads a datetime-local value, such as 2027-01-20T23:59, as a time in the given zone.
export function fromZoned(local: string, timeZone: string): number {
  const target = Date.parse(`${local}Z`);
  let at = target;
  // The zone's offset depends on the answer, so a second pass settles times near a clock change.
  for (let pass = 0; pass < 2; pass++) at += target - wallClock(at, timeZone);
  return at;
}

// The datetime-local value for a time in the given zone.
export function toZoned(at: number, timeZone: string): string {
  return new Date(wallClock(Math.floor(at / 60_000) * 60_000, timeZone)).toISOString().slice(0, 16);
}

export function formatZoned(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, dateStyle: "medium", timeStyle: "short" }).format(at);
}

// With the weekday, which is how people remember an event.
export function formatEvent(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
}

export function formatTime(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, timeStyle: "short" }).format(at);
}

export function isTimeZone(value: string): boolean {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).format(0) !== "";
  } catch {
    return false;
  }
}

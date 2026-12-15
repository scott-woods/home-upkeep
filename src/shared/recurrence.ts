// Pure recurrence logic. No I/O, no clock: callers pass "today" (household-local YYYY-MM-DD).
// All arithmetic is on calendar dates via UTC day numbers, so DST never matters.

export type IntervalUnit = 'day' | 'week' | 'month' | 'year';
export type ScheduleType = 'floating' | 'fixed';

const DAY_MS = 86_400_000;

function parse(date: string): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`bad date: ${date}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function fmt(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function toDayNumber(date: string): number {
  const [y, m, d] = parse(date);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}

export function fromDayNumber(n: number): string {
  const dt = new Date(n * DAY_MS);
  return fmt(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function isValidDate(date: string): boolean {
  try {
    const [y, m, d] = parse(date);
    return fromDayNumber(toDayNumber(date)) === fmt(y, m, d);
  } catch {
    return false;
  }
}

/** Dates are stored as YYYY-MM-DD; anything past year 9999 would not round-trip. */
export function isSupportedDate(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date);
}

export function addDays(date: string, n: number): string {
  return fromDayNumber(toDayNumber(date) + n);
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Adds calendar months, clamping to month end (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(date: string, n: number): string {
  const [y, m, d] = parse(date);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return fmt(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

export function addInterval(date: string, n: number, unit: IntervalUnit): string {
  switch (unit) {
    case 'day':
      return addDays(date, n);
    case 'week':
      return addDays(date, 7 * n);
    case 'month':
      return addMonths(date, n);
    case 'year':
      return addMonths(date, 12 * n);
  }
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekdayOf(date: string): number {
  return (((toDayNumber(date) + 4) % 7) + 7) % 7; // 1970-01-01 was a Thursday
}

/** First date on or after `from` that falls on `weekday`. */
export function nextMatchingWeekday(from: string, weekday: number): string {
  return addDays(from, (weekday - weekdayOf(from) + 7) % 7);
}

/** Floating: next due is completion date + interval, whether early or late. */
export function nextDueFloating(completionDate: string, n: number, unit: IntervalUnit): string {
  return addInterval(completionDate, n, unit);
}

/**
 * Fixed weekday: step from the current due date in N-week increments, never from the
 * completion date. next = first (due + k*N weeks, k >= 1) strictly after max(today, due).
 */
export function nextDueFixed(currentDue: string, n: number, today: string): string {
  const due = toDayNumber(currentDue);
  const base = Math.max(toDayNumber(today), due);
  const step = 7 * n;
  const k = Math.floor((base - due) / step) + 1;
  return fromDayNumber(due + k * step);
}

export interface Schedule {
  schedule_type: ScheduleType;
  interval_n: number;
  interval_unit: IntervalUnit;
  weekday: number | null;
}

/** Due date after completing a chore on `today`. */
export function nextDue(s: Schedule, currentDue: string, today: string): string {
  return s.schedule_type === 'floating'
    ? nextDueFloating(today, s.interval_n, s.interval_unit)
    : nextDueFixed(currentDue, s.interval_n, today);
}

/** Default first due date on creation. */
export function firstDue(s: Schedule, today: string): string {
  if (s.schedule_type === 'fixed') {
    if (s.weekday === null) throw new Error('fixed schedule needs a weekday');
    return nextMatchingWeekday(today, s.weekday);
  }
  return addInterval(today, s.interval_n, s.interval_unit);
}

export interface Buckets<T> {
  overdue: T[];
  today: T[];
  upcoming: T[];
}

export function bucketChores<T extends { due_date: string }>(items: T[], today: string): Buckets<T> {
  const sorted = [...items].sort((a, b) => a.due_date.localeCompare(b.due_date));
  return {
    overdue: sorted.filter((c) => c.due_date < today),
    today: sorted.filter((c) => c.due_date === today),
    upcoming: sorted.filter((c) => c.due_date > today),
  };
}

import type { Chore } from '../shared/types';

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "Mon, Jan 5" for a YYYY-MM-DD date. Pure calendar math, no phone-timezone shifts. */
export function fmtDate(d: string): string {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

let householdTz: string | undefined;
/** Set once the server has told us the household time zone, so history dates match due dates. */
export function setHouseholdTz(tz: string) {
  householdTz = tz;
}

export function fmtWhen(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: householdTz,
  });
}

export function describeSchedule(c: Pick<Chore, 'schedule_type' | 'interval_n' | 'interval_unit' | 'weekday'>): string {
  const unit = c.interval_n === 1 ? c.interval_unit : `${c.interval_n} ${c.interval_unit}s`;
  if (c.schedule_type === 'fixed') {
    const day = WEEKDAYS[c.weekday ?? 0];
    return c.interval_n === 1 ? `Every ${day}` : `Every ${c.interval_n} weeks on ${day}`;
  }
  return `At least every ${unit}`;
}

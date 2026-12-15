import { describe, expect, it } from 'vitest';
import {
  addMonths,
  bucketChores,
  firstDue,
  isValidDate,
  nextDueFixed,
  nextDueFloating,
  nextMatchingWeekday,
  weekdayOf,
  type IntervalUnit,
} from '../../src/shared/recurrence';

describe('weekday helpers', () => {
  it('computes weekdays', () => {
    expect(weekdayOf('2026-01-05')).toBe(1); // Monday
    expect(weekdayOf('2026-01-04')).toBe(0);
    expect(weekdayOf('1970-01-01')).toBe(4);
  });
  it('finds next matching weekday on or after', () => {
    expect(nextMatchingWeekday('2026-01-05', 1)).toBe('2026-01-05');
    expect(nextMatchingWeekday('2026-01-06', 1)).toBe('2026-01-12');
    expect(nextMatchingWeekday('2026-01-04', 1)).toBe('2026-01-05');
  });
  it('validates dates', () => {
    expect(isValidDate('2026-02-29')).toBe(false);
    expect(isValidDate('2028-02-29')).toBe(true);
    expect(isValidDate('nope')).toBe(false);
  });
});

describe('floating', () => {
  const cases: [string, string, number, IntervalUnit, string][] = [
    ['vacuum done early (Sat)', '2026-01-10', 1, 'week', '2026-01-17'],
    ['3 months, done late', '2026-04-20', 3, 'month', '2026-07-20'],
    ['days', '2026-01-30', 3, 'day', '2026-02-02'],
    ['Jan 31 + 1mo clamps', '2026-01-31', 1, 'month', '2026-02-28'],
    ['Jan 31 + 1mo leap', '2028-01-31', 1, 'month', '2028-02-29'],
    ['Feb 29 + 1 year clamps', '2028-02-29', 1, 'year', '2029-02-28'],
    ['Feb 29 + 4 years', '2028-02-29', 4, 'year', '2032-02-29'],
    ['month rollover past December', '2026-11-30', 3, 'month', '2027-02-28'],
    ['across DST (US spring forward)', '2026-03-07', 2, 'day', '2026-03-09'],
    ['across DST (US fall back)', '2026-10-31', 1, 'week', '2026-11-07'],
  ];
  it.each(cases)('%s', (_n, done, n, unit, expected) => {
    expect(nextDueFloating(done, n, unit)).toBe(expected);
  });
  it('addMonths handles negatives', () => {
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28');
  });
});

describe('fixed weekday', () => {
  // due Mon Jan 5 2026
  const cases: [string, string, number, string, string][] = [
    ['early (Sun)', '2026-01-05', 1, '2026-01-04', '2026-01-12'],
    ['on the day', '2026-01-05', 1, '2026-01-05', '2026-01-12'],
    ['late (Wed)', '2026-01-05', 1, '2026-01-07', '2026-01-12'],
    ['late by exactly a week', '2026-01-05', 1, '2026-01-12', '2026-01-19'],
    ['missed for multiple weeks', '2026-01-05', 1, '2026-02-04', '2026-02-09'],
    ['N=2 on time', '2026-01-05', 2, '2026-01-05', '2026-01-19'],
    ['N=2 two days late', '2026-01-05', 2, '2026-01-07', '2026-01-19'],
    ['N=2 15 days late keeps rhythm', '2026-01-05', 2, '2026-01-20', '2026-02-02'],
    ['N=2 exactly on next step', '2026-01-05', 2, '2026-01-19', '2026-02-02'],
    ['N=2 early by a lot', '2026-01-05', 2, '2025-12-01', '2026-01-19'],
  ];
  it.each(cases)('%s', (_n, due, n, today, expected) => {
    expect(nextDueFixed(due, n, today)).toBe(expected);
    expect(weekdayOf(expected)).toBe(weekdayOf(due));
  });
});

describe('firstDue', () => {
  it('floating is today + interval', () => {
    expect(
      firstDue({ schedule_type: 'floating', interval_n: 1, interval_unit: 'month', weekday: null }, '2026-01-31'),
    ).toBe('2026-02-28');
  });
  it('fixed is next matching weekday', () => {
    expect(
      firstDue({ schedule_type: 'fixed', interval_n: 1, interval_unit: 'week', weekday: 6 }, '2026-01-05'),
    ).toBe('2026-01-10');
  });
  it('fixed without weekday throws', () => {
    expect(() =>
      firstDue({ schedule_type: 'fixed', interval_n: 1, interval_unit: 'week', weekday: null }, '2026-01-05'),
    ).toThrow();
  });
});

describe('bucketChores', () => {
  it('splits at the household date boundary and sorts', () => {
    const items = [
      { id: 1, due_date: '2026-01-07' },
      { id: 2, due_date: '2026-01-05' },
      { id: 3, due_date: '2026-01-06' },
      { id: 4, due_date: '2026-01-01' },
    ];
    const b = bucketChores(items, '2026-01-06');
    expect(b.overdue.map((c) => c.id)).toEqual([4, 2]);
    expect(b.today.map((c) => c.id)).toEqual([3]);
    expect(b.upcoming.map((c) => c.id)).toEqual([1]);
  });
});

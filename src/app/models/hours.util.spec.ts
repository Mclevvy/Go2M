import { describe, expect, it } from 'vitest';
import {
  describeOpeningHours, isOpenAt, normalizeOpeningHours, validateOpeningPeriod,
} from './hours.util';

describe('normalizeOpeningHours', () => {
  it('keeps and sorts valid day ranges', () => {
    expect(normalizeOpeningHours([
      { startDay: 5, endDay: 6, opensAt: '10:00', closesAt: '22:00' },
      { startDay: 0, endDay: 1, opensAt: '04:00', closesAt: '17:00' },
    ])).toEqual([
      { startDay: 0, endDay: 1, opensAt: '04:00', closesAt: '17:00' },
      { startDay: 5, endDay: 6, opensAt: '10:00', closesAt: '22:00' },
    ]);
  });

  it('drops malformed values and duplicates', () => {
    const period = { startDay: 0, endDay: 1, opensAt: '04:00', closesAt: '17:00' };
    expect(normalizeOpeningHours([period, { ...period }, { startDay: 9, endDay: 1, opensAt: '04:00', closesAt: '17:00' }]))
      .toEqual([period]);
    expect(normalizeOpeningHours('Sunday')).toEqual([]);
  });
});

describe('validateOpeningPeriod', () => {
  it('accepts the requested Sunday-to-Monday daytime shape', () => {
    expect(validateOpeningPeriod({ startDay: 0, endDay: 1, opensAt: '04:00', closesAt: '17:00' })).toBeNull();
  });

  it('rejects invalid days and times', () => {
    expect(validateOpeningPeriod({ startDay: 0, endDay: 7, opensAt: '04:00', closesAt: '17:00' }))
      .toContain('days');
    expect(validateOpeningPeriod({ startDay: 0, endDay: 1, opensAt: '4am', closesAt: '17:00' }))
      .toContain('04:00');
  });
});

describe('isOpenAt', () => {
  it('treats Sunday-to-Monday daytime hours as open on both days', () => {
    const hours = [{ startDay: 0, endDay: 1, opensAt: '04:00', closesAt: '17:00' }];
    expect(isOpenAt(hours, new Date(2026, 9, 4, 12, 0))).toBe(true); // Sunday noon
    expect(isOpenAt(hours, new Date(2026, 9, 5, 12, 0))).toBe(true); // Monday noon
    expect(isOpenAt(hours, new Date(2026, 9, 5, 18, 0))).toBe(false); // Monday evening
  });

  it('handles overnight and week-wrapping ranges', () => {
    expect(isOpenAt(
      [{ startDay: 5, endDay: 5, opensAt: '17:00', closesAt: '02:00' }],
      new Date(2026, 9, 3, 1, 0), // Saturday morning belongs to Friday night
    )).toBe(true);
    expect(isOpenAt(
      [{ startDay: 6, endDay: 0, opensAt: '09:00', closesAt: '21:00' }],
      new Date(2026, 9, 4, 12, 0), // Sunday noon
    )).toBe(true);
  });

  it('opens exactly at opening time and closes exactly at closing time', () => {
    const hours = [{ startDay: 1, endDay: 1, opensAt: '09:00', closesAt: '18:00' }];
    expect(isOpenAt(hours, new Date(2026, 9, 5, 9, 0))).toBe(true);
    expect(isOpenAt(hours, new Date(2026, 9, 5, 8, 59))).toBe(false);
    expect(isOpenAt(hours, new Date(2026, 9, 5, 17, 59))).toBe(true);
    expect(isOpenAt(hours, new Date(2026, 9, 5, 18, 0))).toBe(false);
  });

  it('keeps weekday daytime hours closed on weekends', () => {
    const hours = [{ startDay: 1, endDay: 5, opensAt: '09:00', closesAt: '18:00' }];
    expect(isOpenAt(hours, new Date(2026, 9, 7, 10, 0))).toBe(true); // Wednesday
    expect(isOpenAt(hours, new Date(2026, 9, 10, 10, 0))).toBe(false); // Saturday
    expect(isOpenAt(hours, new Date(2026, 9, 4, 10, 0))).toBe(false); // Sunday
  });

  it('covers overnight sessions on both sides of midnight', () => {
    const hours = [{ startDay: 5, endDay: 5, opensAt: '20:00', closesAt: '02:00' }];
    expect(isOpenAt(hours, new Date(2026, 9, 2, 21, 0))).toBe(true); // Friday night
    expect(isOpenAt(hours, new Date(2026, 9, 3, 1, 0))).toBe(true); // Saturday early morning
    expect(isOpenAt(hours, new Date(2026, 9, 3, 3, 0))).toBe(false); // Saturday 3am
    expect(isOpenAt(hours, new Date(2026, 9, 2, 19, 0))).toBe(false); // Friday evening
  });
});

describe('describeOpeningHours', () => {
  it('formats the Sunday-to-Monday example for customers', () => {
    expect(describeOpeningHours([{ startDay: 0, endDay: 1, opensAt: '04:00', closesAt: '17:00' }]))
      .toBe('Sun–Mon · 4:00 AM–5:00 PM');
  });
});

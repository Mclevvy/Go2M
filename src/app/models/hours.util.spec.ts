import { describe, expect, it } from 'vitest';
import {
  describeOpeningHours, isManualCloseActive, isOpenAt, nextFreshOpeningAt, nextOpeningAt,
  normalizeOpeningHours, periodEndAt, validateOpeningPeriod,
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

describe('isManualCloseActive', () => {
  const now = new Date(2026, 9, 4, 12, 0);
  const future = new Date(now.getTime() + 60 * 60 * 1000);
  const past = new Date(now.getTime() - 60 * 60 * 1000);

  it('is active while a Firestore Timestamp still points at the future', () => {
    expect(isManualCloseActive({ toDate: () => future }, now)).toBe(true);
    expect(isManualCloseActive({ toDate: () => past }, now)).toBe(false);
  });

  it('accepts a Date, epoch milliseconds and an ISO string', () => {
    expect(isManualCloseActive(future, now)).toBe(true);
    expect(isManualCloseActive(future.getTime(), now)).toBe(true);
    expect(isManualCloseActive(future.toISOString(), now)).toBe(true);
    expect(isManualCloseActive(past.getTime(), now)).toBe(false);
    expect(isManualCloseActive(past.toISOString(), now)).toBe(false);
  });

  it('ignores an absent or unusable value', () => {
    for (const value of [null, undefined, '', 'tomorrow', {}, 0, NaN, true]) {
      expect(isManualCloseActive(value, now)).toBe(false);
    }
  });

  // Security: rules allow any map here; a non-callable toDate used to throw
  // inside mapper loops and break Discover/admin list reads for everyone.
  it('does not throw on a map whose toDate is not callable', () => {
    expect(isManualCloseActive({ toDate: 'x' }, now)).toBe(false);
    expect(isManualCloseActive({ toDate: 0 }, now)).toBe(false);
  });
});

describe('nextOpeningAt', () => {
  it('finds the opening that starts a period running past midnight', () => {
    const hours = [{ startDay: 5, endDay: 5, opensAt: '17:00', closesAt: '02:00' }];
    expect(nextOpeningAt(hours, new Date(2026, 9, 2, 12, 0))) // Friday noon
      .toEqual(new Date(2026, 9, 2, 17, 0));
  });

  it('walks into the following days to find the next opening', () => {
    const hours = [{ startDay: 6, endDay: 6, opensAt: '10:00', closesAt: '15:00' }];
    expect(nextOpeningAt(hours, new Date(2026, 9, 2, 12, 0))) // Friday noon
      .toEqual(new Date(2026, 9, 3, 10, 0));
  });

  it('returns the search start itself when it is already open', () => {
    const hours = [{ startDay: 5, endDay: 5, opensAt: '17:00', closesAt: '02:00' }];
    const inside = new Date(2026, 9, 2, 21, 0);
    expect(nextOpeningAt(hours, inside)).toEqual(inside);
  });

  it('returns null when no hours are set', () => {
    expect(nextOpeningAt([], new Date(2026, 9, 2, 12, 0))).toBeNull();
  });
});

describe('nextFreshOpeningAt', () => {
  const split = [
    { startDay: 5, endDay: 5, opensAt: '09:00', closesAt: '12:00' },
    { startDay: 5, endDay: 5, opensAt: '17:00', closesAt: '22:00' },
  ];

  it('finds the later shift instead of resuming the current one', () => {
    expect(nextFreshOpeningAt(split, new Date(2026, 9, 2, 13, 0))) // Friday 1pm, between shifts
      .toEqual(new Date(2026, 9, 2, 17, 0));
  });

  it('skips a continuing shift and lands on the next fresh one', () => {
    expect(nextFreshOpeningAt(split, new Date(2026, 9, 2, 10, 0))) // Friday 10am, inside 9-12
      .toEqual(new Date(2026, 9, 2, 17, 0));
  });

  it('skips an overnight run still going after midnight', () => {
    const hours = [{ startDay: 5, endDay: 5, opensAt: '17:00', closesAt: '02:00' }];
    expect(nextFreshOpeningAt(hours, new Date(2026, 9, 3, 0, 0))) // Saturday midnight, still Friday's run
      .toEqual(new Date(2026, 9, 9, 17, 0)); // next Friday
  });

  it('takes the following day own opening after an overnight run', () => {
    const hours = [
      { startDay: 5, endDay: 5, opensAt: '17:00', closesAt: '02:00' },
      { startDay: 6, endDay: 6, opensAt: '18:00', closesAt: '23:00' },
    ];
    expect(nextFreshOpeningAt(hours, new Date(2026, 9, 3, 0, 0))) // Saturday midnight
      .toEqual(new Date(2026, 9, 3, 18, 0));
  });

  it('returns null when no hours are set', () => {
    expect(nextFreshOpeningAt([], new Date(2026, 9, 2, 12, 0))).toBeNull();
  });

  it('matches nextOpeningAt when the scan base is already closed', () => {
    const hours = [{ startDay: 5, endDay: 5, opensAt: '10:00', closesAt: '15:00' }];
    const closed = new Date(2026, 9, 2, 16, 0); // Friday 4pm
    expect(nextFreshOpeningAt(hours, closed)).toEqual(nextOpeningAt(hours, closed));
    // Inside the shift the fresh opening is the next week's one.
    expect(nextFreshOpeningAt(hours, new Date(2026, 9, 2, 13, 0)))
      .toEqual(new Date(2026, 9, 9, 10, 0));
  });
});

describe('periodEndAt', () => {
  it('returns the closing time of a same-day period', () => {
    const hours = [{ startDay: 5, endDay: 5, opensAt: '17:00', closesAt: '22:00' }];
    expect(periodEndAt(hours, new Date(2026, 9, 2, 17, 0))) // Friday 5pm
      .toEqual(new Date(2026, 9, 2, 22, 0));
  });

  it('closes an overnight period on the following day', () => {
    const hours = [{ startDay: 5, endDay: 5, opensAt: '17:00', closesAt: '02:00' }];
    expect(periodEndAt(hours, new Date(2026, 9, 2, 18, 0))) // Friday 6pm
      .toEqual(new Date(2026, 9, 3, 2, 0));
  });

  it('keeps the wrapped tail of a Saturday night run on the next day', () => {
    const hours = [{ startDay: 6, endDay: 6, opensAt: '22:00', closesAt: '02:00' }];
    expect(periodEndAt(hours, new Date(2026, 9, 3, 23, 0))) // Saturday 11pm
      .toEqual(new Date(2026, 9, 4, 2, 0));
    expect(periodEndAt(hours, new Date(2026, 9, 4, 1, 0))) // Sunday 1am, folded tail
      .toEqual(new Date(2026, 9, 4, 2, 0));
  });

  it('returns null when no period covers the moment', () => {
    const hours = [{ startDay: 5, endDay: 5, opensAt: '17:00', closesAt: '22:00' }];
    expect(periodEndAt(hours, new Date(2026, 9, 2, 12, 0))).toBeNull(); // Friday noon
  });

  it('treats a midnight close as the end of the overnight run', () => {
    const hours = [{ startDay: 5, endDay: 5, opensAt: '17:00', closesAt: '00:00' }];
    expect(periodEndAt(hours, new Date(2026, 9, 2, 17, 0))) // Friday 5pm
      .toEqual(new Date(2026, 9, 3, 0, 0));
  });
});

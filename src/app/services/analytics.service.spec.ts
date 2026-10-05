import { describe, expect, it } from 'vitest';
import { MenuItem, Place } from '../models/place.model';
import { completeness, dayKey, dayViewsDoc, fillDays, savesDoc } from './analytics.service';

function item(n = 1): MenuItem {
  return { id: `m${n}`, name: `Dish ${n}`, description: '', price: 100, category: 'Mains' };
}

const place = (over: Partial<Place> = {}): Place => ({
  id: 'p1', name: 'Adobo House', address: '', description: '',
  tags: [], priceLevel: 1, openNow: false, lat: 0, lng: 0, distanceM: 0, ...over,
});

describe('completeness', () => {
  it('counts only what is actually filled in', () => {
    const result = completeness(
      place({
        name: 'Adobo House',
        hours: [{ startDay: 0, endDay: 1, opensAt: '04:00', closesAt: '17:00' }],
      }),
      [item()],
    );
    expect(result.done).toBe(2); // name + opening hours
    expect(result.done).toBeLessThan(result.total);
  });

  it('treats whitespace as missing', () => {
    const blank = completeness(place({ name: '   ', address: '  ' }), []);
    expect(blank.items.find(i => i.label === 'Restaurant name')?.done).toBe(false);
    expect(blank.items.find(i => i.label === 'Address')?.done).toBe(false);
  });

  it('needs three menu items, a promo and verification to reach full strength', () => {
    const full = completeness(
      place({
        name: 'A', address: 'B', description: 'C', promo: '20% OFF', verified: true,
        hours: [{ startDay: 0, endDay: 6, opensAt: '09:00', closesAt: '21:00' }],
      }),
      [item(1), item(2), item(3)],
    );
    expect(full.done).toBe(full.total);
  });

  it('does not credit a promo that was cleared', () => {
    const result = completeness(place({ promo: '' }), []);
    expect(result.items.find(i => i.label === 'A promotion running')?.done).toBe(false);
  });

  it('survives a missing restaurant', () => {
    const result = completeness(null, []);
    expect(result.total).toBeGreaterThan(0);
    expect(result.done).toBe(0);
  });
});

describe('dayKey', () => {
  it('is an ISO date so Firestore document IDs sort chronologically', () => {
    expect(dayKey(new Date('2026-03-04T10:00:00Z'))).toBe('2026-03-04');
  });
});

describe('counter document paths', () => {
  // doc() rejects an odd number of segments, so stats/days/{day} (five) made every
  // view write fail with "Invalid document reference" and the counts never moved.
  it('gives both counters an even number of path segments', () => {
    expect(dayViewsDoc('r1', '2026-10-05').path.split('/')).toHaveLength(4);
    expect(savesDoc('r1').path.split('/')).toHaveLength(4);
  });

  it('keeps the day in the document id, since the day is never a field', () => {
    expect(dayViewsDoc('r1', '2026-10-05').path).toBe('restaurants/r1/statsDays/2026-10-05');
  });

  it('keeps the two counters in separate collections', () => {
    expect(dayViewsDoc('r1', '2026-10-05').path).not.toBe(savesDoc('r1').path);
  });
});

describe('fillDays', () => {
  it('returns seven days, oldest first, with gaps as zero', () => {
    const days = fillDays([{ day: dayKey(), count: 4 }]);
    expect(days).toHaveLength(7);
    expect(days[6].count).toBe(4);
    expect(days[0].count).toBe(0);
    expect(days[0].day < days[6].day).toBe(true);
  });

  it('ignores records outside the window', () => {
    const days = fillDays([{ day: '2000-01-01', count: 99 }]);
    expect(days.reduce((a, d) => a + d.count, 0)).toBe(0);
  });
});

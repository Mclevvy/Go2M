import { describe, expect, it } from 'vitest';
import { MenuItem, Place, UserPreferences } from '../models/place.model';
import { formatKm, rankPlaces } from './decide.util';

function place(over: Partial<Place> = {}): Place {
  return {
    id: 'p1', name: 'Adobo House', address: '', description: '',
    tags: ['Filipino'], priceLevel: 1, openNow: true, lat: 0, lng: 0, distanceM: 500,
    ...over,
  };
}

function item(over: Partial<MenuItem> = {}): MenuItem {
  return { id: 'm1', name: 'Pancit Bihon', description: '', price: 120, category: 'Noodles', ...over };
}

const base: UserPreferences = { cravings: [], maxPrice: 0, maxDistance: 0, openOnly: false };

describe('rankPlaces', () => {
  it('ranks a craving match above a non-match', () => {
    const ranked = rankPlaces(
      [place({ id: 'a', tags: ['Pizza'] }), place({ id: 'b', tags: ['Filipino'] })],
      {},
      { ...base, cravings: ['Filipino'] },
    );
    expect(ranked[0].place.id).toBe('b');
    expect(ranked[0].reasons.join(' ')).toContain('Filipino');
  });

  it('matches a craving against the menu, not just the tags', () => {
    const ranked = rankPlaces([place({ id: 'a', tags: [] })], { a: [item()] }, { ...base, cravings: ['Noodles'] });
    expect(ranked[0].place.id).toBe('a');
    expect(ranked[0].reasons.join(' ')).toContain('Serves Noodles');
  });

  it('ignores unavailable menu items when matching', () => {
    const ranked = rankPlaces(
      [place({ id: 'a', tags: [] })],
      { a: [item({ available: false })] },
      { ...base, cravings: ['Noodles'] },
    );
    expect(ranked[0].score).toBe(0);
  });

  it('hides restaurants above the stated budget instead of ranking them', () => {
    const ranked = rankPlaces(
      [place({ id: 'cheap', priceLevel: 1 }), place({ id: 'pricey', priceLevel: 3 })],
      {},
      { ...base, maxPrice: 1 },
    );
    expect(ranked.map(m => m.place.id)).toEqual(['cheap']);
  });

  it('honours open-now and radius as hard filters', () => {
    const ranked = rankPlaces(
      [place({ id: 'shut', openNow: false, distanceM: 100 }),
       place({ id: 'far', openNow: true, distanceM: 9000 })],
      {},
      { ...base, openOnly: true, maxDistance: 3 },
    );
    expect(ranked).toHaveLength(0);
  });

  it('rewards rating, promotion and verification', () => {
    const [rich] = rankPlaces(
      [place({ id: 'rich', rating: 4.8, ratingCount: 120, promo: '20% OFF', verified: true })],
      {},
      base,
    );
    const [plain] = rankPlaces([place({ id: 'plain' })], {}, base);
    expect(rich.score).toBeGreaterThan(plain.score);
    // 4.8 rating (19) + promo (8) + verified (6) = 33
    expect(rich.score).toBe(33);
    expect(rich.label).toBe('Good match');
  });

  it('prefers the closer place on an equal score', () => {
    const ranked = rankPlaces(
      [place({ id: 'far', distanceM: 4000 }), place({ id: 'near', distanceM: 200 })],
      {},
      base,
    );
    expect(ranked[0].place.id).toBe('near');
  });

  it('returns an empty list when nothing qualifies', () => {
    expect(rankPlaces([place()], {}, { ...base, maxPrice: 1, openOnly: true, maxDistance: 0 })).toHaveLength(1);
    expect(rankPlaces([place({ openNow: false })], {}, { ...base, openOnly: true })).toHaveLength(0);
  });
});

describe('formatKm', () => {
  it('uses meters below a kilometre and km above it', () => {
    expect(formatKm(420)).toBe('420 m');
    expect(formatKm(1500)).toBe('1.5 km');
  });
});

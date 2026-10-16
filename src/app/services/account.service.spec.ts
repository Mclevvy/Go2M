import { describe, expect, it } from 'vitest';
import { MyReservationRef } from '../models/place.model';
import {
  chunk, reservationDeletePaths, RESTAURANT_SUBS, reviewDeletePaths, USER_SUBS,
} from './account.service';

describe('USER_SUBS', () => {
  it('covers every personal collection the app writes, including the review pointers', () => {
    expect([...USER_SUBS]).toEqual([
      'favorites', 'dishFavorites', 'history', 'searches', 'myReviews', 'myReservations', 'notifications',
    ]);
  });

  it('clears myReviews, or a deleted account leaves stale rows in My Reviews', () => {
    expect(USER_SUBS).toContain('myReviews');
  });
});

describe('RESTAURANT_SUBS', () => {
  it('clears both counters', () => {
    expect(RESTAURANT_SUBS).toContain('statsDays');
    expect(RESTAURANT_SUBS).toContain('stats/saves');
  });

  it('no longer names the removed per-dish review tree', () => {
    expect(RESTAURANT_SUBS).not.toContain('dishReviews');
  });

  it('no longer names the nested stats path doc() could not address', () => {
    expect([...RESTAURANT_SUBS]).not.toContain('stats/days');
  });

  it('clears the owner content, the bookings and both counters', () => {
    expect([...RESTAURANT_SUBS].sort()).toEqual(
      ['menu', 'promotions', 'reservations', 'reviews', 'stats/saves', 'statsDays'],
    );
  });
});

describe('reviewDeletePaths', () => {
  // The load-bearing order for a deleted customer's own review. Firestore has no
  // cascade, so a review removed first leaves its revisions archive behind as orphans
  // that only an admin can read, on a restaurant that anyone can read.
  it('removes the revisions archive before the review it belongs to', () => {
    const [revisions, review] = reviewDeletePaths('r1', 'u1');
    expect(review).toBe('restaurants/r1/reviews/u1');
    expect(revisions).toBe(`${review}/revisions`);
  });

  it('addresses the review under the restaurant, never under the customer', () => {
    expect(reviewDeletePaths('r1', 'u1')[1].startsWith('restaurants/r1/')).toBe(true);
  });
});

describe('reservationDeletePaths', () => {
  const ref = (restaurantId: string, over: Partial<MyReservationRef> = {}): MyReservationRef => ({
    id: `u1_1`, restaurantId, restaurantName: restaurantId, partySize: 2, slotStart: 1, slotEnd: 2,
    status: 'pending', createdAt: 1, updatedAt: 1, ...over,
  });

  it('points at each restaurant copy before the caller pointer', () => {
    expect(reservationDeletePaths('u1', [ref('r1'), ref('r2')])).toEqual([
      ['restaurants/r1/reservations/u1_1', 'users/u1/myReservations/u1_1'],
      ['restaurants/r2/reservations/u1_1', 'users/u1/myReservations/u1_1'],
    ]);
  });

  it('deletes the real id, not one rebuilt from the pointer slotStart', () => {
    // Rebuilding the id from slotStart targets a document that does not exist when
    // the two ever disagree, and the contact details then survive the account.
    const [reservation, pointer] = reservationDeletePaths('u1', [ref('r1', { id: 'u1_777', slotStart: 1 })])[0];
    expect(reservation).toBe('restaurants/r1/reservations/u1_777');
    expect(pointer).toBe('users/u1/myReservations/u1_777');
  });

  it('returns nothing when the customer booked nowhere', () => {
    expect(reservationDeletePaths('u1', [])).toEqual([]);
  });

  it('is listed in both purge lists, or one side of the dual write survives', () => {
    expect(USER_SUBS).toContain('myReservations');
    expect(RESTAURANT_SUBS).toContain('reservations');
  });
});

describe('chunk', () => {
  it('returns nothing for an empty list', () => {
    expect(chunk([])).toEqual([]);
  });

  it('keeps every item in order', () => {
    const items = Array.from({ length: 1001 }, (_, i) => i);
    const flat = chunk(items, 400).flat();
    expect(flat).toHaveLength(1001);
    expect(flat[0]).toBe(0);
    expect(flat[1000]).toBe(1000);
  });

  it('never exceeds the Firestore 500-write batch limit', () => {
    const groups = chunk(Array.from({ length: 1200 }, (_, i) => i));
    expect(groups.map(g => g.length)).toEqual([400, 400, 400]);
  });

  it('does not add an empty trailing group', () => {
    expect(chunk([1, 2, 3, 4], 2)).toEqual([[1, 2], [3, 4]]);
  });
});

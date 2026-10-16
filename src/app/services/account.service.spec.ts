import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { MyReservationRef } from '../models/place.model';

// A flat Firestore double that also enforces the belt clause the rules carry on a
// pointer delete (firestore.rules:214-215): a myReservations pointer may not go while
// its restaurant copy is still there. Without it this spec would pass on the old,
// broken order.
const fs = vi.hoisted(() => {
  const store = new Map<string, any>();
  const erase = (path: string) => {
    const id = path.slice(path.lastIndexOf('/') + 1);
    const restaurantId = store.get(path)?.restaurantId;
    if (path.includes('/myReservations/') && store.has(`restaurants/${restaurantId}/reservations/${id}`)) {
      throw new Error(`permission-denied: ${path}`);
    }
    store.delete(path);
  };
  return { store, erase };
});

vi.mock('firebase/firestore', async importOriginal => {
  // Real SDK underneath so ../firebase keeps a real db in the shared registry:
  // a getFirestore stub here would cache a fake db and break specs that use the
  // real doc() (order-dependent FirebaseError), and omitting it breaks every
  // file that evaluates firebase.ts (missing export). Only the string-path
  // call shapes this suite asserts on are replaced.
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    collection: (_db: unknown, ...p: string[]) => p.join('/'),
  doc: (_db: unknown, ...p: string[]) => p.join('/'),
  query: (c: string) => c,
  where: () => ({}),
  getDocs: async (path: string) => ({
    docs: [...fs.store.entries()]
      .filter(([k]) => k.startsWith(`${path}/`))
      .map(([k, v]) => ({ id: k.slice(path.length + 1), ref: k, data: () => v })),
  }),
  deleteDoc: async (path: string) => fs.erase(path),
  writeBatch: () => {
    const refs: string[] = [];
    return { delete: (r: string) => void refs.push(r), commit: async () => refs.forEach(fs.erase) };
  }
}});

// The pure path builders and sublists below never touch Firestore, so one
// import in beforeAll serves every sync test, and keeping the service module
// out of the static imports keeps the async mock above from tripping a
// circular-init TDZ while the module graph loads.
type Svc = typeof import('./account.service');
let chunk!: Svc['chunk'];
let reservationDeletePaths!: Svc['reservationDeletePaths'];
let reviewDeletePaths!: Svc['reviewDeletePaths'];
let USER_SUBS!: Svc['USER_SUBS'];
let RESTAURANT_SUBS!: Svc['RESTAURANT_SUBS'];

beforeAll(async () => {
  ({ chunk, reservationDeletePaths, reviewDeletePaths, USER_SUBS, RESTAURANT_SUBS } =
    await import('./account.service'));
});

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

describe('AccountService.clearUserData', () => {
  beforeEach(() => {
    vi.resetModules();
    fs.store.clear();
  });

  // `ng test` runs specs non-isolated, so a spec loaded before this one owns the
  // cached firebase modules; reset the registry and import the service per test, and
  // take AuthService from that same fresh graph or the provider token is a stranger.
  async function newAccountService() {
    const [{ AccountService }, { AuthService }] = await Promise.all([
      import('./account.service'),
      import('./auth.service'),
    ]);
    TestBed.configureTestingModule({
      providers: [{ provide: AuthService, useValue: { user: () => ({ uid: 'u1' }) } }],
    });
    return TestBed.inject(AccountService);
  }

  it('withdraws a live reservation, so the pointer batch is not refused and nothing is stranded', async () => {
    fs.store.set('users/u1/myReservations/u1_10', {
      restaurantId: 'r1', restaurantName: 'Adobo House', partySize: 2,
      slotStart: 10, slotEnd: 100, status: 'pending',
    });
    fs.store.set('restaurants/r1/reservations/u1_10', { customerUid: 'u1', status: 'pending' });
    fs.store.set('users/u1/notifications/n1', { to: 'u1' });

    await (await newAccountService()).clearUserData();

    // Both halves of the dual write are gone, so the reservation cannot outlive the
    // contact details it holds.
    expect(fs.store.has('restaurants/r1/reservations/u1_10')).toBe(false);
    expect(fs.store.has('users/u1/myReservations/u1_10')).toBe(false);
    // The refused batch used to strand everything after myReservations.
    expect(fs.store.size).toBe(0);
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

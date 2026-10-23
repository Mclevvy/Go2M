import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { DEFAULT_SLOT_MINUTES, reservationDocId } from '../models/place.model';
import type { ReservationInput } from './reservation.service';

// In-memory Firestore for listMine, in the account.service.spec.ts style: paths
// are strings, reads filter by collection prefix, and failReads refuses them.
// `reservation` is the doc getDoc answers with (null = does not exist) and
// `batchFail` makes the next writeBatch.commit throw, for the duplicate path.
const fs = vi.hoisted(() => ({
  store: new Map<string, any>(),
  failReads: false,
  reservation: null as Record<string, any> | null,
  batchFail: null as { code: string } | null,
}));

vi.mock('firebase/firestore', async importOriginal => {
  // Real SDK underneath so ../firebase keeps a real db in the shared registry
  // (see account.service.spec.ts). Only the string-path call shapes asserted
  // below are replaced.
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    collection: (_db: unknown, ...p: string[]) => p.join('/'),
  doc: (_db: unknown, ...p: string[]) => p.join('/'),
  getDoc: async () => ({ exists: () => fs.reservation !== null, data: () => fs.reservation }),
  getDocs: async (path: string) => {
    if (fs.failReads) throw { code: 'permission-denied' };
    return {
      docs: [...fs.store.entries()]
        .filter(([k]) => k.startsWith(`${path}/`))
        .map(([k, v]) => ({ id: k.slice(path.length + 1), data: () => v })),
    };
  },
  serverTimestamp: () => 1,
  updateDoc: async () => {},
  writeBatch: () => ({ set: () => {}, update: () => {}, delete: () => {}, commit: async () => { if (fs.batchFail) throw fs.batchFail; } }),
  };
});

// Pure payload builders asserted without any Firestore call: one import in
// beforeAll serves every sync test, and keeping the service module out of the
// static imports keeps the async mock above from tripping a circular-init TDZ.
type Svc = typeof import('./reservation.service');
let reservationPayload!: Svc['reservationPayload'];
let reservationPointerPayload!: Svc['reservationPointerPayload'];
let reservationTransitionError!: Svc['reservationTransitionError'];

beforeAll(async () => {
  ({ reservationPayload, reservationPointerPayload, reservationTransitionError } =
    await import('./reservation.service'));
});

describe('reservationPayload', () => {
  const now = 1_000_000;
  const input = (over: Partial<ReservationInput> = {}): ReservationInput => ({
    restaurantId: 'r1', customerUid: 'u1', customerName: 'Ana', contact: '09171234567',
    partySize: 2, slotStart: now + 3_600_000, ...over,
  });

  it('starts a request pending with zero edits, no updatedAt and a 90-minute window', () => {
    const p = reservationPayload(input(), now);
    expect(p['status']).toBe('pending');
    expect(p['editCount']).toBe(0);
    expect(p['updatedAt']).toBeUndefined();
    expect(p['slotEnd']).toBe(input().slotStart + DEFAULT_SLOT_MINUTES * 60_000);
    expect(p['customerUid']).toBe('u1');
  });

  it('clamps the party size into the rules range', () => {
    expect(reservationPayload(input({ partySize: 25 }), now)['partySize']).toBe(20);
    expect(reservationPayload(input({ partySize: 0 }), now)['partySize']).toBe(1);
  });

  it('refuses a slot that already started', () => {
    expect(() => reservationPayload(input({ slotStart: now - 60_000 }), now)).toThrow('PAST_SLOT');
  });

  it('refuses an owner booking their own listing', () => {
    expect(() => reservationPayload(input({ customerUid: 'r1', restaurantId: 'r1' }), now))
      .toThrow('OWN_BOOKING');
  });

  it('trims the note to 500 characters and the contact to 120', () => {
    const p = reservationPayload(input({ note: 'n'.repeat(600), contact: 'c'.repeat(200) }), now);
    expect((p['note'] as string).length).toBe(500);
    expect((p['contact'] as string).length).toBe(120);
  });

  it('carries no restaurantId, which the rules would refuse as an unknown key', () => {
    expect('restaurantId' in reservationPayload(input(), now)).toBe(false);
  });

  it('survives a missing name or note instead of storing undefined', () => {
    const p = reservationPayload(input({ customerName: undefined, note: undefined }), now);
    expect(p['customerName']).toBe('');
    expect(p['note']).toBe('');
  });
});

// The create rule recomputes the id from the stored fields
// (resId == customerUid + '_' + slotStart.toString()), so an id this client does
// not produce is refused there. Proving the refusal needs the Playground row in
// the ship gate; what is testable here is that our own writes stay conforming.
describe('reservationDocId', () => {
  const now = 1_000_000;
  const slotStart = now + 3_600_000;
  const input = (): ReservationInput => ({
    restaurantId: 'r1', customerUid: 'u1', customerName: 'Ana', contact: '09171234567',
    partySize: 2, slotStart,
  });

  it('is exactly customerUid + "_" + slotStart', () => {
    expect(reservationDocId('u1', slotStart)).toBe(`u1_${slotStart}`);
  });

  it('is the id built from the slotStart the document stores, never from another one', () => {
    const stored = reservationPayload(input(), now)['slotStart'] as number;
    expect(reservationDocId('u1', stored)).toBe(reservationDocId('u1', slotStart));
  });

  it('gives one slot exactly one id, so a second request for it collides instead of hiding', () => {
    expect(reservationDocId('u1', slotStart)).toBe(reservationDocId('u1', slotStart));
    expect(reservationDocId('u1', slotStart)).not.toBe(reservationDocId('u1', slotStart + 1));
  });
});

describe('reservationTransitionError', () => {
  it('lets the customer cancel a pending request', () => {
    expect(reservationTransitionError('pending', 'cancelled', 'customer')).toBe('');
  });

  it('lets the customer cancel an approved request', () => {
    expect(reservationTransitionError('approved', 'cancelled', 'customer')).toBe('');
  });

  it('refuses a customer approving their own request', () => {
    expect(reservationTransitionError('pending', 'approved', 'customer')).toContain('owner');
  });

  it('lets the owner approve or decline a pending request', () => {
    expect(reservationTransitionError('pending', 'approved', 'owner')).toBe('');
    expect(reservationTransitionError('pending', 'declined', 'owner')).toBe('');
  });

  it('lets the owner complete an approved request', () => {
    expect(reservationTransitionError('approved', 'completed', 'owner')).toBe('');
  });

  it('refuses a backwards transition', () => {
    expect(reservationTransitionError('cancelled', 'approved', 'owner')).not.toBe('');
    expect(reservationTransitionError('declined', 'approved', 'owner')).not.toBe('');
    expect(reservationTransitionError('cancelled', 'pending', 'customer')).not.toBe('');
  });

  it('refuses a second approval or a second decline', () => {
    expect(reservationTransitionError('approved', 'approved', 'owner')).not.toBe('');
    expect(reservationTransitionError('declined', 'declined', 'owner')).not.toBe('');
  });

  it('refuses an owner cancelling a declined or completed request', () => {
    expect(reservationTransitionError('declined', 'cancelled', 'owner')).not.toBe('');
    expect(reservationTransitionError('completed', 'cancelled', 'owner')).not.toBe('');
  });

  it('refuses an owner cancelling a pending request the customer has to do', () => {
    // Same target, other actor: the machine is per-actor, so the customer rule wins
    // and the owner is refused rather than silently overriding it.
    expect(reservationTransitionError('pending', 'cancelled', 'owner')).not.toBe('');
  });
});

describe('reservationPointerPayload', () => {
  it('points at the restaurant without copying contact details into the caller list', () => {
    const res = {
      id: 'u1_1000', restaurantId: 'r1', customerUid: 'u1', customerName: 'Ana',
      contact: '09171234567', partySize: 2, slotStart: 1_000, slotEnd: 541_000,
      status: 'pending' as const, note: 'window seat', createdAt: 500, editCount: 0,
    };
    const pointer = reservationPointerPayload(res, "Juan's Burger");
    expect(pointer).toEqual({
      restaurantId: 'r1', restaurantName: "Juan's Burger", partySize: 2,
      slotStart: 1_000, slotEnd: 541_000, status: 'pending', createdAt: 500, updatedAt: 500,
    });
    expect('contact' in pointer).toBe(false);
  });
});

describe('ReservationService.listMine', () => {
  beforeEach(() => {
    vi.resetModules();
    fs.store.clear();
    fs.failReads = false;
  });

  // `ng test` runs specs non-isolated, so a spec loaded before this one owns the
  // cached firebase modules; reset the registry and import the service per test,
  // and take the injected services from that same fresh graph (account.spec pattern).
  async function newReservationService() {
    const [
      { ReservationService }, { AuthService }, { NotificationService }, { RestaurantService },
    ] = await Promise.all([
      import('./reservation.service'),
      import('./auth.service'),
      import('./notification.service'),
      import('./restaurant.service'),
    ]);
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthService, useValue: {} },
        { provide: NotificationService, useValue: {} },
        { provide: RestaurantService, useValue: {} },
      ],
    });
    return TestBed.inject(ReservationService);
  }

  const pointer = (over: any = {}) => ({
    restaurantId: 'r1', restaurantName: 'A', partySize: 2,
    slotStart: 10, slotEnd: 100, status: 'pending', createdAt: 1, updatedAt: 1, ...over,
  });

  it('returns the caller pointers earliest slot first, and nobody elses', async () => {
    fs.store.set('users/u1/myReservations/u1_30', pointer({ slotStart: 30, slotEnd: 130 }));
    fs.store.set('users/u1/myReservations/u1_10', pointer({ slotStart: 10, slotEnd: 110 }));
    fs.store.set('users/u2/myReservations/u2_10', pointer({ slotStart: 10, slotEnd: 110 }));

    const list = await (await newReservationService()).listMine('u1');

    expect(list.map(r => r.slotStart)).toEqual([10, 30]);
    expect(list[0].restaurantId).toBe('r1');
  });

  it('returns [] when the read is refused, so a new request is never blocked', async () => {
    fs.failReads = true;
    expect(await (await newReservationService()).listMine('u1')).toEqual([]);
  });
});

describe('ReservationService.create', () => {
  beforeEach(() => {
    vi.resetModules();
    fs.store.clear();
    fs.failReads = false;
    fs.reservation = null;
    fs.batchFail = null;
  });

  async function newCreateService() {
    const [
      { ReservationService }, { AuthService }, { NotificationService }, { RestaurantService }, { MessageService },
    ] = await Promise.all([
      import('./reservation.service'),
      import('./auth.service'),
      import('./notification.service'),
      import('./restaurant.service'),
      import('./message.service'),
    ]);
    const messages = { ackReservation: vi.fn(async () => {}) };
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthService, useValue: {} },
        { provide: NotificationService, useValue: { notify: vi.fn(async () => {}) } },
        { provide: RestaurantService, useValue: { getById: vi.fn(async () => ({ name: 'A' })) } },
        { provide: MessageService, useValue: messages },
      ],
    });
    return { svc: TestBed.inject(ReservationService), messages };
  }

  const input = (over: Partial<ReservationInput> = {}): ReservationInput => ({
    restaurantId: 'r1', customerUid: 'u1', customerName: 'Ana', contact: '09171234567',
    partySize: 2, slotStart: Date.now() + 3_600_000, ...over,
  });

  it('greets the restaurant once, with the stored id, right after a stored request', async () => {
    const { svc, messages } = await newCreateService();
    const req = input();

    const res = await svc.create(req);

    expect(messages.ackReservation).toHaveBeenCalledTimes(1);
    expect(messages.ackReservation).toHaveBeenCalledWith('r1', reservationDocId('u1', req.slotStart));
    expect(res.id).toBe(reservationDocId('u1', req.slotStart));
  });

  it('does not greet the duplicate path: that booking was already greeted', async () => {
    const { svc, messages } = await newCreateService();
    const req = input();
    fs.batchFail = { code: 'permission-denied' };
    fs.reservation = { ...reservationPayload(req, Date.now()), createdAt: 1 };

    const res = await svc.create(req);

    expect(res.slotStart).toBe(req.slotStart); // the rules refused the duplicate, the stored one is the outcome
    expect(messages.ackReservation).not.toHaveBeenCalled();
  });
});
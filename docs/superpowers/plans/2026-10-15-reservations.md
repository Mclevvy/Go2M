# Reservations v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A customer requests a table (date + time + party 1-20 + contact) on a restaurant page, and the owner approves or declines it from the dashboard, with a notification on every transition.

**Architecture:** Three vertical slices, no new dependencies. Slice 1 is the whole data path: reservation types and mappers in `place.model.ts`, a `ReservationService` that dual-writes `restaurants/{rid}/reservations/{id}` and `users/{uid}/myReservations/{id}`, plus the Firestore rules that guard it. Slice 2 is the customer UI (reserve sheet on the place page, list + cancel in Saved). Slice 3 is the owner panel. Rules are deployed and Playground-verified in Slice 1 before any client code writes to the new collection.

**Tech Stack:** Angular 22 standalone components, Ionic 9 (`ion-modal` bottom sheet, `ion-datetime`, `ion-alert`, `ion-toggle`), Firebase 12 modular SDK (`writeBatch`, `setDoc`, `updateDoc`), Vitest via `@angular/build:unit-test`, `firestore.rules`.

**Spec:** `docs/superpowers/specs/2026-10-15-reservations-design.md` — the plan argues from the spec, so the spec travels with it; executors read both.

## Global Constraints

- No new npm dependencies. Reuse `dish-detail-overlay` bottom sheet, `app-empty`, `app-loader`, `ion-alert` declarative buttons, `.star-filters .chip` styling, `toast`/`.ok`/`.error` copy conventions.
- `npx.ps1` is blocked on this machine. Every CLI command is `node ./node_modules/@angular/cli/bin/ng.js <args>` from `D:\go2m`.
- Forbidden Firestore field names (`firestore.rules:31-46`): `type`, `count`, `state`, `service`, `value`, `match`, `allow`, `read`, `write`, `create`, `update`, `delete`, `list`, `get`, `request`, `resource`, `path`, `uid`, `size`, `keys`, `values`, `rules_version`, `int`, `float`, `string`, `bool`, `number`, `timestamp`, `duration`, `latlng`. Status is stored as `status`, never `type`/`state`.
- Party size is an integer 1-20, clamped client-side and re-checked in rules (`partySize is int && >= 1 && <= 20`).
- Default service window is `slotStart + 90min` (`DEFAULT_SLOT_MINUTES`); `slotEnd` must stay `<= slotStart + 240min` (`MAX_SLOT_MINUTES`).
- Bookable dates are today through `now + 90 days` (`RESERVATION_WINDOW_DAYS`); `slotStart >= now` is enforced in the client **and** in rules (`request.resource.data.slotStart >= request.time`).
- Status machine: `pending → approved | declined` (owner), `pending → cancelled` (customer), `approved → completed | cancelled` (owner or customer). No other transition is legal; no transition is silent.
- New documents carry `editCount: 0` and no `updatedAt`; a customer cancel sends `editCount: resource + 1` and `updatedAt: request.time`.
- Notifications are in-app only, written to `users/{uid}/notifications` through `NotificationService.notify()` (fire-and-forget: a failed notification never fails the action that triggered it).
- A listing has no `reservationEnabled` field until the owner opts in: absent means **off**, so no existing listing shows a Reserve button.
- Touch targets stay at 44px minimum and any rendered text stays at 12px or larger.
- `users/{uid}/myReservations/{id}` is a pointer only. It is never the source of truth; `restaurants/{rid}/reservations/{id}` is.
- Account deletion must remove both copies: `myReservations` under the user, `reservations` under the owner's restaurant, and the customer's own reservation documents in every restaurant they booked.

## Review Focus

The spec is a vision document; these five inputs are the ones it does not spell out and that no happy-path test would catch. Each one is pinned by a test in the task that owns the code.

1. **A slot picked on a day the shop is shut, or outside opening hours** — a customer picks Sunday for a Monday-only restaurant and gets a request the owner can never honour. `reservationProblem` must reject it, and the sheet's submit must stay disabled (Task 2, "blocks a closed day").
2. **Two taps on Request, or two devices** — double-submit creates two pending reservations for one slot. The deterministic doc id (`{uid}_{slotStart}`) makes the second write an update the rules refuse (Task 1, Playground row 6b), the service reads that refusal as "already requested" rather than an error, and the button is disabled while the first promise is in flight (Task 2, "keeps a second submit from posting twice").
3. **The clock moves between picking and submitting** (device clock skew, slow connection) — a slot that started 30 seconds ago must not be stored. `reservationPayload` throws `PAST_SLOT` and rules independently require `slotStart >= request.time` (Task 1, "refuses a slot that already started").
4. **A transition arriving late or out of order** (owner approves after the customer cancelled; owner declines twice) — must be refused, never silently overwrite the newer status (Task 1, "refuses a backwards transition" / "refuses a second approval").
5. **An account is deleted** — contact details and notes must not outlive the person who gave them, on both sides of the dual write (Task 1, "clears the reservation paths of a withdrawn customer" / "lists the reservation subcollections an owner purge must wipe").

---

### Task 1: Model, rules, and service

**Files:**
- Modify: `src/app/models/place.model.ts` (Reservation types, slot helpers, mappers, `Place.reservationEnabled`)
- Modify: `src/app/models/notification.model.ts` (`'reservation'` kind + icon + colour)
- Create: `src/app/services/reservation.service.ts`
- Create: `src/app/services/reservation.service.spec.ts`
- Modify: `src/app/models/place.model.spec.ts` (mappers + pure slot helpers)
- Modify: `src/app/services/restaurant.service.ts` (`setReservationEnabled`)
- Modify: `src/app/services/account.service.ts` (`USER_SUBS`, `RESTAURANT_SUBS`, `reservationDeletePaths`, `withdrawCustomerReservations`)
- Modify: `src/app/services/account.service.spec.ts` (purge paths)
- Modify: `firestore.rules` (reservations block, `myReservations` block, notification allowlist, `reservationEnabled` in restaurants `hasOnly`)

**Interfaces:**
- Consumes: existing `OpeningPeriod`, `isOpenAt`, `toMillis` (`place.model.ts:432`, module-private), `reviewAuthorName`, `NotificationService.notify(recipientId, kind, title, body, link)`, `RestaurantService.getById(restaurantId): Promise<Place | null>`, `UserDataService` untouched in this task.
- Produces — `src/app/models/place.model.ts`:
  ```ts
  export type ReservationStatus = 'pending' | 'approved' | 'declined' | 'cancelled' | 'completed';
  export const MIN_PARTY_SIZE = 1;
  export const MAX_PARTY_SIZE = 20;
  export const DEFAULT_SLOT_MINUTES = 90;
  export const MAX_SLOT_MINUTES = 240;
  export const RESERVATION_WINDOW_DAYS = 90;

  export interface Reservation {
    id: string; customerUid: string; customerName: string; contact: string;
    partySize: number; slotStart: number; slotEnd: number;
    status: ReservationStatus; note: string;
    createdAt: number; updatedAt?: number; editCount: number;
  }

  export interface MyReservationRef {
    restaurantId: string; restaurantName: string; partySize: number;
    slotStart: number; slotEnd: number; status: ReservationStatus;
    createdAt: number; updatedAt: number;
  }

  export function clampPartySize(value: unknown): number
  export function reservationDocId(uid: string, slotStart: number): string
  export function reservationSlotStart(date: string, time: string): number | null
  export function reservationSlotEnd(slotStart: number): number
  export function reservationProblem(input: ReservationProblemInput): string | null
  export function docToReservation(id: string, d: any): Reservation
  export function docToMyReservationRef(id: string, d: any): MyReservationRef
  // Place gains: reservationEnabled?: boolean  (docToPlace maps `d.reservationEnabled === true`)
  ```
  `export interface ReservationProblemInput { date: string; time: string; partySize: number; contact: string; hours: OpeningPeriod[]; now: number }`
- Produces — `src/app/services/reservation.service.ts`:
  ```ts
  export interface ReservationInput {
    restaurantId: string; customerUid: string; customerName: string; contact: string;
    partySize: number; slotStart: number; note?: string;
  }
  export type ReservationActor = 'customer' | 'owner';
  export function reservationPayload(input: ReservationInput, now: number): Record<string, unknown>
  export function reservationTransitionError(from: ReservationStatus, to: ReservationStatus, actor: ReservationActor): string
  export function reservationPointerPayload(res: Reservation, restaurantName: string): Record<string, unknown>

  @Injectable({ providedIn: 'root' })
  export class ReservationService {
    async create(input: ReservationInput): Promise<Reservation>
    async cancel(restaurantId: string, resId: string): Promise<void>
    async approve(restaurantId: string, resId: string): Promise<void>
    async decline(restaurantId: string, resId: string): Promise<void>
    async complete(restaurantId: string, resId: string): Promise<void>
    async getForRestaurant(restaurantId: string): Promise<Reservation[]>
  }
  ```
- Produces — `src/app/services/restaurant.service.ts`:
  ```ts
  async setReservationEnabled(uid: string, enabled: boolean): Promise<void>  // updateDoc on restaurants/{uid}
  ```
- Produces — `src/app/services/account.service.ts`:
  ```ts
  // The pointer id is reservationDocId(uid, ref.slotStart): the same id the
  // customer wrote it under, so the purge needs no extra field on the pointer.
  export function reservationDeletePaths(uid: string, refs: MyReservationRef[]): [string, string][]
  ```
  plus `'myReservations'` in `USER_SUBS`, `'reservations'` in `RESTAURANT_SUBS`, and a private `withdrawCustomerReservations(uid: string): Promise<void>` called from the customer branch of `deleteAccount`.

- [ ] **Step 1: Write the failing mapper and slot-helper tests** in `src/app/models/place.model.spec.ts`

```ts
describe('docToReservation', () => {
  it('maps a stored reservation field for field', () => {
    const r = docToReservation('res1', {
      customerUid: 'u1', customerName: 'Ana', contact: '09171234567', partySize: 4,
      slotStart: { toMillis: () => 1_000 }, slotEnd: { toMillis: () => 541_000 },
      note: 'window seat', createdAt: { toMillis: () => 500 }, editCount: 0,
    });
    expect(r).toMatchObject({
      id: 'res1', customerUid: 'u1', customerName: 'Ana', contact: '09171234567',
      partySize: 4, slotStart: 1_000, slotEnd: 541_000, status: 'pending',
      note: 'window seat', createdAt: 500, editCount: 0,
    });
    expect(r.updatedAt).toBeUndefined();
  });

  it('reads plain numbers as well as Firestore timestamps', () => {
    const r = docToReservation('res1', { createdAt: 5, updatedAt: 7, partySize: 2 });
    expect([r.createdAt, r.updatedAt]).toEqual([5, 7]);
  });

  it('clamps a party size the rules would refuse', () => {
    expect(docToReservation('r', { partySize: 99 }).partySize).toBe(20);
    expect(docToReservation('r', { partySize: 0 }).partySize).toBe(1);
    expect(docToReservation('r', { partySize: '4' }).partySize).toBe(4);
  });

  it('treats an absent status as pending instead of inventing one', () => {
    expect(docToReservation('r', {}).status).toBe('pending');
  });
});

describe('docToMyReservationRef', () => {
  it('mirrors docToMyReviewRef and falls back updatedAt to createdAt', () => {
    const ref = docToMyReservationRef('res1', {
      restaurantName: "Juan's Burger", partySize: 2, slotStart: 1_000, slotEnd: 541_000,
      status: 'approved', createdAt: 500,
    });
    expect(ref).toEqual({
      restaurantId: 'res1', restaurantName: "Juan's Burger", partySize: 2,
      slotStart: 1_000, slotEnd: 541_000, status: 'approved', createdAt: 500, updatedAt: 500,
    });
  });
});

describe('clampPartySize', () => {
  it('holds the rules range of 1 to 20', () => {
    expect([clampPartySize(0), clampPartySize(1), clampPartySize(20), clampPartySize(21)])
      .toEqual([1, 1, 20, 20]);
  });

  it('rounds and refuses nonsense instead of storing NaN', () => {
    expect(clampPartySize(4.6)).toBe(5);
    expect(clampPartySize('abc')).toBe(1);
    expect(clampPartySize(null)).toBe(1);
  });
});

describe('reservationDocId', () => {
  it('scopes a booking to the customer and the slot, so one tap cannot book twice', () => {
    expect(reservationDocId('u1', 1_000)).toBe('u1_1000');
    expect(reservationDocId('u1', 1_000)).not.toBe(reservationDocId('u1', 2_000));
    expect(reservationDocId('u1', 1_000)).not.toBe(reservationDocId('u2', 1_000));
  });
});

describe('reservation slot bounds', () => {
  it('reads a local date and time into epoch ms and rejects a bad time', () => {
    expect(reservationSlotStart('2026-10-16', '18:30')).toBe(new Date(2026, 9, 16, 18, 30).getTime());
    expect(reservationSlotStart('2026-10-16', '25:99')).toBeNull();
    expect(reservationSlotStart('16/10/2026', '18:30')).toBeNull();
  });

  it('defaults the window to 90 minutes and keeps it inside the 4-hour cap', () => {
    expect(reservationSlotEnd(1_000) - 1_000).toBe(DEFAULT_SLOT_MINUTES * 60_000);
    expect(reservationSlotEnd(1_000) - 1_000).toBeLessThanOrEqual(MAX_SLOT_MINUTES * 60_000);
  });
});

describe('reservationProblem', () => {
  const hours = [{ startDay: 1, endDay: 1, opensAt: '09:00', closesAt: '17:00' }]; // Monday
  const now = new Date(2026, 9, 14, 12, 0).getTime();                            // Wednesday
  const ok = (over: Partial<ReservationProblemInput> = {}) => reservationProblem({
    date: '2026-10-19', time: '12:00', partySize: 2, contact: '09171234567',
    hours, now, ...over,
  });

  it('accepts a slot inside the hours and inside the window', () => {
    expect(ok()).toBeNull();
  });

  it('refuses a slot that has already started', () => {
    expect(ok({ date: '2026-10-14', time: '10:00' })).toContain('past');
  });

  it('refuses a day more than 90 days out', () => {
    expect(ok({ date: '2027-01-15' })).toContain('90');
  });

  it('refuses a closed day', () => {
    // 2026-10-18 is a Sunday and the listing opens Mondays only.
    expect(ok({ date: '2026-10-18', time: '12:00' })).toContain('closed');
  });

  it('refuses a time outside opening hours', () => {
    expect(ok({ time: '20:00' })).toContain('hours');
  });

  it('refuses a missing contact, because the owner has no other way to reach them', () => {
    expect(ok({ contact: '' })).toContain('contact');
  });
});
```

- [ ] **Step 2: Run the mapper tests and watch them fail**

Run: `node ./node_modules/@angular/cli/bin/ng.js test --watch=false --include "src/app/models/place.model.spec.ts"`
Expected: FAIL — `docToReservation`, `clampPartySize`, `reservationProblem`, `reservationSlotStart`, `reservationDocId`, `reservationSlotEnd`, `DEFAULT_SLOT_MINUTES`, `MAX_SLOT_MINUTES`, `RESERVATION_WINDOW_DAYS` are not exported from `./place.model`.

- [ ] **Step 3: Implement the model additions** in `src/app/models/place.model.ts`

Signatures are the block above. Decisions the signatures leave open:
- `clampPartySize` — `Math.round(Number(value))`, `Number.isFinite` guard, then clamp into `[1, 20]`; anything non-numeric becomes `1`.
- `reservationSlotStart` — strict `^\d{4}-\d{2}-\d{2}$` and `^\d{2}:\d{2}$`, month 0-11, day 1-31, hour 0-23, minute 0-59, then `new Date(y, m - 1, d, hh, mm).getTime()`. Local time, because opening hours are local (`minutesSinceMidnight` in `hours.util.ts`).
- `reservationProblem` — check in this order and return the first problem: bad format → `'Pick a date and a time.'`; `slotStart < now` → a message containing "past"; `slotStart > now + RESERVATION_WINDOW_DAYS` days → a message containing "90"; `hours.length > 0 && !isOpenAt(hours, new Date(slotStart))` → a message containing "closed"; `slotEnd - slotStart > MAX_SLOT_MINUTES` → "That slot is too long."; contact trimmed empty → a message containing "contact". Return `null` when all pass.
- `docToReservation` — field order and fallbacks copied from `docToReview` (`place.model.ts:376-406`): `customerName: d.customerName ?? 'Customer'`, `contact: d.contact ?? ''`, `note: d.note ?? ''`, `partySize: clampPartySize(d.partySize)`, `slotStart: toMillis(d.slotStart)`, `slotEnd: toMillis(d.slotEnd)`, `status: (d.status ?? 'pending') as ReservationStatus`, `createdAt: toMillis(d.createdAt)`, `updatedAt: toMillis(d.updatedAt) || undefined`, `editCount: Math.max(0, Math.floor(Number(d.editCount) || 0))`.
- `docToPlace` gains one line: `reservationEnabled: d.reservationEnabled === true`.
- `reservationDocId` — `` `${uid}_${slotStart}` ``.

- [ ] **Step 4: Run the mapper tests and watch them pass**

Run: `node ./node_modules/@angular/cli/bin/ng.js test --watch=false --include "src/app/models/place.model.spec.ts"`
Expected: PASS — all pre-existing `place.model.spec.ts` tests plus the new ones.

- [ ] **Step 5: Write the failing service tests** in `src/app/services/reservation.service.spec.ts`

```ts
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

  it('trims the note to 500 characters and the contact to 120', () => {
    const p = reservationPayload(input({ note: 'n'.repeat(600), contact: 'c'.repeat(200) }), now);
    expect((p['note'] as string).length).toBe(500);
    expect((p['contact'] as string).length).toBe(120);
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
});
```

- [ ] **Step 6: Run the service tests and watch them fail**

Run: `node ./node_modules/@angular/cli/bin/ng.js test --watch=false --include "src/app/services/reservation.service.spec.ts"`
Expected: FAIL — `reservationPayload` and `reservationTransitionError` do not exist.

- [ ] **Step 7: Implement the pure guards** in `src/app/services/reservation.service.ts`

- `reservationPayload(input, now)` — clamp `partySize` with `clampPartySize`; `if (input.slotStart < now) throw new Error('PAST_SLOT')`; `if (input.customerUid === input.restaurantId) throw new Error('OWN_BOOKING')`; return `{ customerUid, customerName: input.customerName.slice(0, 80), contact: input.contact.trim().slice(0, 120), partySize, slotStart, slotEnd: reservationSlotEnd(slotStart), status: 'pending', note: input.note?.trim().slice(0, 500) ?? '', editCount: 0 }`. `createdAt` is added by the caller as `serverTimestamp()`, never here, so the pure function stays testable.
- `reservationTransitionError(from, to, actor)` — one table, consulted in order: owner-only targets (`approved`, `declined`, `completed`) with `actor !== 'owner'` → `'Only the owner can do that.'`; `from === to` → `'Already ' + to + '.'`; legal pairs are exactly `pending→approved`, `pending→declined`, `pending→cancelled`, `approved→completed`, `approved→cancelled`; anything else → `` `A ${from} reservation cannot become ${to}.` ``. Return `''` for a legal pair.
- `reservationPointerPayload(res, restaurantName)` — `{ restaurantId, restaurantName, partySize, slotStart, slotEnd, status, createdAt, updatedAt }`, the field list from spec §2, trimmed the same way `touchMyReviewRef` does (`restaurant.service.ts:551-573`).

- [ ] **Step 8: Implement the injectable class** in `src/app/services/reservation.service.ts`

Follow the existing service shape: `import { db } from '../firebase'`, `inject(AuthService)`, `inject(NotificationService)`, the `console.warn('[reservation] ...')` failure style, `serverTimestamp()` for every timestamp.

- `create(input)` — id = `reservationDocId(input.customerUid, input.slotStart)`; one `writeBatch`: `setDoc(restaurants/{rid}/reservations/{id}, { ...reservationPayload(input, Date.now()), createdAt: serverTimestamp() })` and `setDoc(users/{uid}/myReservations/{id}, { ...reservationPointerPayload(...), restaurantName, createdAt: serverTimestamp() })`, where `restaurantName` comes from `RestaurantService.getById(input.restaurantId)` exactly as `touchMyReviewRef` does. Commit. Then `notifications.notify(input.restaurantId, 'reservation', 'New reservation request', `${input.customerName} requested a table for ${input.partySize}`, '/tabs/place/' + input.restaurantId)` fire-and-forget.
  On a `permission-denied` commit: `getDoc` the reservation id first. If it exists and its `slotStart` matches, return it as the existing reservation (a second tap is not an error). Otherwise rethrow. This is the double-submit guard from Review Focus #2.
- `cancel/approve/decline/complete(restaurantId, resId)` — read the document, call `reservationTransitionError(current.status, next, actor)` with `actor = 'customer'` for `cancel` and `'owner'` for the rest, and `throw new Error('NOT_ALLOWED')` on a non-empty message. `approve`, `decline` and `complete` additionally `throw new Error('NOT_OWNER')` when `auth.user()?.uid !== restaurantId` (a restaurant id *is* the owner's uid, `place.model.ts:74-80`). Write `updateDoc` with `{ status, updatedAt: serverTimestamp() }` plus `editCount: (current.editCount ?? 0) + 1` for `cancel` only. Then mirror the new status onto `users/{customerUid}/myReservations/{resId}` (`{ status, slotStart, slotEnd, updatedAt: serverTimestamp() }`) and notify:
  - `approve` → customer, `'Reservation approved'`, body `` `${input.restaurantName}: your table for ${partySize} on ${slotLabel} is confirmed.` ``
  - `decline` → customer, `'Reservation declined'`
  - `complete` → customer, `'Thanks for visiting'`
  - `cancel` → owner, `'Reservation cancelled'`, body `${customerName} cancelled the ${slotLabel} booking.`
  Link is `/tabs/place/${restaurantId}` in all four. Notification failures are swallowed with a `console.warn`, never rethrown.
- `getForRestaurant(restaurantId)` — `getDocs(collection(db, 'restaurants', restaurantId, 'reservations'))`, `docToReservation` per doc, sorted by `slotStart` ascending, empty array on refusal (the dashboard renders its own empty state).

- [ ] **Step 9: Run the service tests and watch them pass**

Run: `node ./node_modules/@angular/cli/bin/ng.js test --watch=false --include "src/app/services/reservation.service.spec.ts"`
Expected: PASS.

- [ ] **Step 10: Add the `'reservation'` notification kind** in `src/app/models/notification.model.ts`

Add `'reservation'` to the `NotificationKind` union, `'calendar-outline'` to `KIND_ICONS`, `'tertiary'` to `KIND_COLORS`. Both are `Record<NotificationKind, string>`, so the build fails until all three are updated.

- [ ] **Step 11: Add `setReservationEnabled`** in `src/app/services/restaurant.service.ts`

```ts
async setReservationEnabled(uid: string, enabled: boolean) {
  await updateDoc(doc(db, 'restaurants', uid), { reservationEnabled: enabled });
}
```
Placed beside `setItemAvailable` (`:405`). `PlaceInput` is deliberately untouched: the toggle is its own write, not a field of the listing form.

- [ ] **Step 12: Add the purge paths** in `src/app/services/account.service.ts` and the test in `account.service.spec.ts`

Add the failing test first:

```ts
describe('reservationDeletePaths', () => {
  it('points at each restaurant copy before the caller pointer', () => {
    expect(reservationDeletePaths('u1', [
      { restaurantId: 'r1', restaurantName: 'A', partySize: 2, slotStart: 1, slotEnd: 2, status: 'pending', createdAt: 1, updatedAt: 1 },
      { restaurantId: 'r2', restaurantName: 'B', partySize: 2, slotStart: 1, slotEnd: 2, status: 'approved', createdAt: 1, updatedAt: 1 },
    ])).toEqual([
      ['restaurants/r1/reservations/u1_1', 'users/u1/myReservations/u1_1'],
      ['restaurants/r2/reservations/u1_1', 'users/u1/myReservations/u1_1'],
    ]);
  });

  it('returns nothing when the customer booked nowhere', () => {
    expect(reservationDeletePaths('u1', [])).toEqual([]);
  });

  it('is listed in both purge lists, or one side of the dual write survives', () => {
    expect(USER_SUBS).toContain('myReservations');
    expect(RESTAURANT_SUBS).toContain('reservations');
  });
});
```

Then implement: `'myReservations'` in `USER_SUBS` (`:13`), `'reservations'` in `RESTAURANT_SUBS` (`:20`), and

```ts
export function reservationDeletePaths(refs: MyReservationRef[]): [string, string][]
```

returning `[restaurant copy, caller pointer]` pairs — the restaurant document first, so a half-finished purge never leaves a live reservation whose owner copy is gone. `withdrawCustomerReservations(uid)` reads `users/{uid}/myReservations`, maps through it, and `deleteDoc`s both paths with the same per-document `try/catch` isolation as `withdrawCustomerReviews` (`:161-189`); one refused document must not strand the rest. Call it from the customer branch of `deleteAccount`, before `clearUserData()`.

Run: `node ./node_modules/@angular/cli/bin/ng.js test --watch=false --include "src/app/services/account.service.spec.ts"`
Expected: PASS after the implementation, FAIL before it.

- [ ] **Step 13: Write the Firestore rules**

Four edits in `firestore.rules`:
1. New block `match /restaurants/{rid}/reservations/{resId}` inserted inside `match /restaurants/{rid}` after the reviews block closes (`~:449`), following the reviews block's shape and style notes 1-2 (inline field checks, no helper functions):
   - `allow read: if isEnabled() && (resource.data.customerUid == request.auth.uid || isRestaurantOwner(rid) || isAdmin());`
   - `allow create: if isEnabled() && request.auth.uid == request.resource.data.customerUid && request.auth.uid != rid && request.resource.data.status == 'pending' && request.resource.data.editCount == 0 && !('updatedAt' in request.resource.data) && request.resource.data.keys().hasOnly(['customerUid','customerName','contact','partySize','slotStart','slotEnd','status','note','editCount','createdAt']) && request.resource.data.partySize is int && request.resource.data.partySize >= 1 && request.resource.data.partySize <= 20 && request.resource.data.slotStart is int && request.resource.data.slotEnd is int && request.resource.data.slotEnd > request.resource.data.slotStart && request.resource.data.slotEnd <= request.resource.data.slotStart + 240 * 60 * 1000 && request.resource.data.slotStart >= request.time && request.resource.data.customerName is string && request.resource.data.customerName.size() <= 80 && request.resource.data.contact is string && request.resource.data.contact.size() <= 120 && request.resource.data.note is string && request.resource.data.note.size() <= 500 && request.resource.data.createdAt == request.time;`
   - customer update: `request.auth.uid == resource.data.customerUid && resource.data.status == 'pending' && request.resource.data.status == 'cancelled' && request.resource.data.editCount is int && request.resource.data.editCount == resource.data.editCount + 1 && request.resource.data.updatedAt == request.time && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['status','editCount','updatedAt']);`
   - owner update: `isRestaurantOwner(rid) && request.resource.data.updatedAt == request.time && ((resource.data.status == 'pending' && request.resource.data.status in ['approved','declined']) || (resource.data.status == 'approved' && request.resource.data.status in ['completed','cancelled'])) && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['status','updatedAt']);`
   - `allow delete: if isAdmin() || request.auth.uid == resource.data.customerUid || isRestaurantOwner(rid);` — the customer withdraws their own request with the account, and an owner wiping their listing on account deletion is a legitimate client write, not an admin one.
2. `match /myReservations/{resId}` inside `match /users/{uid}` beside `myReviews` (`:188-197`): `allow read, delete: if isOwner(uid);` and `allow create, update: if isOwner(uid) && isEnabled() && request.resource.data.restaurantId is string && request.resource.data.restaurantId.size() <= 128 && request.resource.data.restaurantName is string && request.resource.data.restaurantName.size() <= 120 && request.resource.data.partySize is int && request.resource.data.partySize >= 1 && request.resource.data.partySize <= 20 && request.resource.data.slotStart is int && request.resource.data.slotEnd is int;`
3. Notification allowlist (`:212`): add `'reservation'` to the `in [...]` list.
4. Restaurants owner `hasOnly` (`:258-262`): add `'reservationEnabled'`.

Leave `match /{document=**}` (`:504-507`) denying.

- [ ] **Step 14: Deploy the rules and verify them in the Rules Playground**

Publish `firestore.rules` in the Firebase console, then run every case below and record ALLOW/DENY. This is a manual step; there is no rules test harness in this repo.

| # | Auth | Path | Operation | Expected |
|---|---|---|---|---|
| 1 | customer `u1` | `restaurants/r9/reservations/u1_100` | create, `partySize: 2`, `slotStart: now+1h`, `status: 'pending'`, `editCount: 0` | ALLOW |
| 2 | customer `u1` | same | create with `partySize: 25` | DENY |
| 3 | customer `u1` | same | create with `partySize: 0` | DENY |
| 4 | customer `u1` | same | create with `slotStart: now-1` | DENY |
| 5 | customer `u1` | same | create with `status: 'approved'` | DENY |
| 6 | customer `u1` | same | create with an `updatedAt` field | DENY |
| 6b | customer `u1` | same | update the existing id with `{ status: 'pending', createdAt: now }` (the second tap of a double submit — the id already exists, so the batch is an update) | DENY |
| 7 | owner `r9` | `restaurants/r9/reservations/u1_100` | create (`customerUid: 'r9'`) | DENY (self-booking) |
| 8 | customer `u1` | same | update `pending → cancelled`, `editCount +1`, `updatedAt: request.time` | ALLOW |
| 9 | customer `u1` | same | update `pending → approved` | DENY |
| 10 | customer `u1` | same | update `pending → cancelled` changing `contact` too | DENY |
| 11 | owner `r9` | same | update `pending → approved`, `updatedAt: request.time` | ALLOW |
| 12 | owner `r9` | same | update `approved → pending` | DENY |
| 13 | stranger `u2` | same | read | DENY |
| 14 | stranger `u2` | `restaurants/r9/reservations/u1_100` | delete | DENY |
| 15 | customer `u1` | `users/u1/myReservations/u1_100` | create pointer | ALLOW |
| 16 | customer `u2` | `users/u1/myReservations/u1_100` | read | DENY |
| 17 | owner `r9` | `restaurants/r9` | update `reservationEnabled: true` | ALLOW |
| 18 | customer `u1` | `users/u9/notifications/n1` | create `kind: 'reservation'`, `to: 'u9'` | ALLOW |
| 19 | customer `u1` | `users/u9/notifications/n1` | create `kind: 'nonsense'`, `to: 'u9'` | DENY |

A DENY where ALLOW is expected means the client write is broken and no UI can rescue it; fix the rules before touching Task 2.

- [ ] **Step 15: Run the whole suite and build**

Run: `node ./node_modules/@angular/cli/bin/ng.js test --watch=false`
Expected: all specs pass.

Run: `node ./node_modules/@angular/cli/bin/ng.js build`
Expected: build succeeds, no budget error.

- [ ] **Step 16: Commit**

```bash
git add src/app/models/place.model.ts src/app/models/place.model.spec.ts src/app/models/notification.model.ts src/app/services/reservation.service.ts src/app/services/reservation.service.spec.ts src/app/services/restaurant.service.ts src/app/services/account.service.ts src/app/services/account.service.spec.ts firestore.rules docs/superpowers/plans/2026-10-15-reservations.md
git commit -m "feat(reservations): model, rules and dual-write service"
```

---

### Task 2: Customer reserve sheet, My reservations list, cancel

**Files:**
- Modify: `src/app/pages/place/place.page.ts`, `place.page.html`, `place.page.scss`, `place.page.spec.ts`
- Modify: `src/app/pages/saved/saved.page.ts`, `saved.page.html`, `saved.page.spec.ts`
- Modify: `src/app/pages/account/account.page.html` (one row linking to the new list)
- Modify: `src/app/services/user-data.service.ts` (`myReservations` signal + load)

**Interfaces:**
- Consumes (Task 1): `Reservation`, `MyReservationRef`, `ReservationStatus`, `clampPartySize`, `reservationProblem`, `reservationSlotStart`, `DEFAULT_SLOT_MINUTES`, `docToMyReservationRef`, `ReservationService.create/cancel`, `Place.reservationEnabled`. `canReviewListing(restaurantId, uid)` from `place.model.ts` decides whether the customer is not the owner.
- Produces — `src/app/pages/place/place.page.ts`:
  ```ts
  export interface ReservationDraft { date: string; time: string; partySize: number; contact: string; note: string; }
  export function initialReservationDraft(contact: string): ReservationDraft

  // PlacePage additions
  readonly reserveOpen = signal(false);
  readonly reserve = signal<ReservationDraft>(initialReservationDraft(''));
  readonly reserveErr = signal('');
  readonly reserveOk = signal('');
  readonly reserving = signal(false);
  readonly reserveProblem = computed(() => string);   // reservationProblem({...reserve(), hours, now: Date.now()})
  openReserve(): void
  closeReserve(): void
  patchReserve(patch: Partial<ReservationDraft>): void
  bumpParty(delta: 1 | -1): void
  submitReserve(): Promise<void>
  ```
- Produces — `src/app/services/user-data.service.ts`: `readonly myReservations = signal<MyReservationRef[]>([]);` plus one `getDocs(collection(db, 'users', uid, 'myReservations'))` in the existing `Promise.allSettled` list, sorted by `slotStart` ascending exactly as `myReviews` is sorted by `updatedAt`, and a matching reset in `reset()`.
- Produces — `src/app/pages/saved/saved.page.ts`:
  ```ts
  readonly reservations = computed(() => this.userData.myReservations());
  readonly cancelTarget = signal<MyReservationRef | null>(null);
  readonly cancelMsg = signal('');
  readonly cancelErr = signal('');
  readonly cancelButtons: { text: string; role?: string; handler?: () => boolean }[];
  canCancel(r: MyReservationRef): boolean
  statusLabel(status: ReservationStatus): string
  slotLabel(r: MyReservationRef): string
  openCancel(r: MyReservationRef): void
  async cancelReservation(r: MyReservationRef): Promise<void>
  ```
  plus `ViewKey` gaining `'reservations'` and the page reading `?view=` in `ngOnInit` so the Account row can deep-link into the segment.

- [ ] **Step 1: Write the failing sheet tests** in `src/app/pages/place/place.page.spec.ts`

Extend the existing `configure()` helper with the two new stubs (`ReservationService.create`, `RestaurantService.setReservationEnabled`) — the existing RestaurantService stub already spreads `...serviceOverrides`, so pass `create` through `serviceOverrides`.

```ts
describe('PlacePage reservation sheet', () => {
  beforeEach(async () => { await configure({ create: () => Promise.resolve({} as any) }); });

  const page = () => TestBed.createComponent(PlacePage).componentInstance;

  it('starts on a bookable default: tomorrow, 18:00, two people, contact prefilled', () => {
    const d = initialReservationDraft('ana@example.com');
    expect(d.time).toBe('18:00');
    expect(d.partySize).toBe(2);
    expect(d.contact).toBe('ana@example.com');
    expect(reservationProblem({ ...d, hours: [], now: new Date(2026, 9, 14, 12).getTime() })).toBeNull();
  });

  it('keeps submit blocked for a slot that already started', () => {
    const p = page();
    p.reserve.set({ date: '2026-10-14', time: '10:00', partySize: 2, contact: '09', note: '' });
    expect(p.reserveProblem()).toContain('past');
  });

  it('blocks a day more than 90 days out', () => {
    const p = page();
    p.reserve.set({ date: '2027-01-15', time: '18:00', partySize: 2, contact: '09', note: '' });
    expect(p.reserveProblem()).toContain('90');
  });

  it('blocks a day the restaurant is closed', () => {
    const p = page();
    p.place.set({ id: 'r1', name: 'A', hours: [{ startDay: 1, endDay: 1, opensAt: '09:00', closesAt: '17:00' }] } as any);
    p.reserve.set({ date: '2026-10-18', time: '12:00', partySize: 2, contact: '09', note: '' });
    expect(p.reserveProblem()).toContain('closed');
  });

  it('clamps the party stepper at 1 and 20', () => {
    const p = page();
    p.patchReserve({ partySize: 25 });
    expect(p.reserve().partySize).toBe(20);
    p.patchReserve({ partySize: 0 });
    expect(p.reserve().partySize).toBe(1);
  });

  it('hides the Reserve button unless the owner turned reservations on', () => {
    const p = page();
    p.place.set({ id: 'r1', name: 'A' } as any);
    expect(p.canReserve()).toBe(false);
    p.place.set({ id: 'r1', name: 'A', reservationEnabled: true } as any);
    expect(p.canReserve()).toBe(true);
  });

  it('never offers a reservation on your own listing', () => {
    const p = page();
    p.place.set({ id: 'u1', name: 'Mine', reservationEnabled: true } as any);
    expect(p.canReserve()).toBe(false);
  });

  it('keeps a second submit from posting twice', async () => {
    let calls = 0;
    await configure({ create: () => { calls++; return new Promise(() => {}); } });
    const p = TestBed.createComponent(PlacePage).componentInstance;
    p.place.set({ id: 'r1', name: 'A', reservationEnabled: true } as any);
    p.reserve.set({ date: '2026-10-19', time: '18:00', partySize: 2, contact: '09', note: '' });
    void p.submitReserve();
    await p.submitReserve();
    expect(calls).toBe(1);
  });

  it('confirms with one line and reports a refusal instead of a success', async () => {
    await configure({ create: () => Promise.reject({ code: 'permission-denied' }) });
    const p = TestBed.createComponent(PlacePage).componentInstance;
    p.place.set({ id: 'r1', name: 'A', reservationEnabled: true } as any);
    p.reserve.set({ date: '2026-10-19', time: '18:00', partySize: 2, contact: '09', note: '' });
    await p.submitReserve();
    expect(p.reserveOk()).toBe('');
    expect(p.reserveErr()).not.toBe('');
  });
});
```

Add `canReserve(): boolean` to the produced `PlacePage` list in the Interfaces block above (it is `place()?.reservationEnabled === true && canReviewListing(place()?.id, auth.user()?.uid)`), plus `canReserve` in the `submitReserve` guard.

- [ ] **Step 2: Run the sheet tests and watch them fail**

Run: `node ./node_modules/@angular/cli/bin/ng.js test --watch=false --include "src/app/pages/place/place.page.spec.ts"`
Expected: FAIL — `initialReservationDraft`, `reserve`, `reserveProblem`, `canReserve`, `submitReserve` are not exported members of `PlacePage`.

- [ ] **Step 3: Implement the sheet logic** in `src/app/pages/place/place.page.ts`

- `initialReservationDraft(contact)` — `date` = tomorrow as `YYYY-MM-DD` in local time, `time` `'18:00'`, `partySize` `2` (a two-top is the common case; the spec does not pin a default), `note` `''`.
- Inject `ReservationService`.
- `reserveProblem` — `reservationProblem({ ...this.reserve(), hours: this.place()?.hours ?? [], now: Date.now() })`, memoised by a `computed`. Empty hours means the owner never set hours: skip the closed-day check rather than blocking every booking (the same fallback `docToPlace` uses for `openNow`).
- `openReserve()` — returns early unless `canReserve()`; seeds the draft with `initialReservationDraft(this.auth.user()?.email ?? '')` and clears `reserveErr`/`reserveOk`.
- `bumpParty(delta)` — `patchReserve({ partySize: clampPartySize(this.reserve().partySize + delta) })`.
- `submitReserve()` — returns early if `reserving()` is true, if `!canReserve()`, or if `reserveProblem()` is non-empty (setting `reserveErr` to that message). Otherwise sets `reserving(true)`, calls `this.reservations.create({ restaurantId: place.id, customerUid: auth.user()!.uid, customerName: auth.displayName(), contact, partySize, slotStart: reservationSlotStart(date, time)!, note })`, then on success `reserveOk.set('Request sent. The restaurant will confirm.')`, `reserveErr.set('')`, `closeReserve()`; on failure `reserveErr.set(...)` naming a `permission-denied` as a rules problem, `unavailable` as a connection problem, re-using the wording style of `reviewPostError`. `finally { this.reserving.set(false); }`.

- [ ] **Step 4: Run the sheet tests and watch them pass**

Run: `node ./node_modules/@angular/cli/bin/ng.js test --watch=false --include "src/app/pages/place/place.page.spec.ts"`
Expected: PASS.

- [ ] **Step 5: Build the sheet markup** in `src/app/pages/place/place.page.html` / `.scss`

- In `.vendor-actions` (`place.page.html:69-74`) add a second `ion-button.reserve-btn` with `shape="round"`, `color="secondary"`, wrapped in `@if (canReserve())`, `(click)="openReserve()"`, icon `calendar-outline` (add it to the `addIcons` map), label `Reserve`.
- Bottom sheet: `@if (reserveOpen())` + `<div class="reserve-overlay">` / `<div class="reserve-content">`, copied structurally from `.dish-detail-overlay` / `.dish-detail-content` (`place.page.scss:295-307`): backdrop click calls `closeReserve()`, the inner div calls `$event.stopPropagation()`, and the close button is the same `fill="clear" color="dark"` icon button. The SCSS block mirrors the dish sheet's `position: fixed; inset: 0; z-index: 100; padding-bottom: var(--tab-bottom-space); align-items: flex-end;` and its `prefers-reduced-motion` override (`place.page.scss:1029-1035`). Any text inside stays ≥ 12px; the `−`/`+` stepper buttons are 44×44px (`min-height: 44px; min-width: 44px;`).
- Fields: `ion-datetime` `presentation="date"` with `[min]` = today and `[max]` = today + 90 days; `ion-input type="time"`; a party stepper with `aria-label="Fewer guests"` / `"More guests"`; `ion-input` `maxlength="120"` `label="Phone or email"` `labelPlacement="floating"`; `ion-textarea` `maxlength="500"` `label="Note (optional)"`. All bound with `[ngModel]` / `(ngModelChange)` → `patchReserve`, matching the reply input at `place.page.html:466-468`.
- `@if (reserveErr()) { <p class="error">{{ reserveErr() }}</p> }` and `@if (reserveOk()) { <p class="ok">{{ reserveOk() }}</p> }` — the `.error` / `.ok` siblings already used at `place.page.html:338-339`.
- Submit: `<ion-button expand="block" [disabled]="!!reserveProblem() || reserving()" (click)="submitReserve()">`, text `Request to book`, plus the `prefers-reduced-motion` rule for the overlay animation.

- [ ] **Step 6: Write the failing list and cancel tests** in `src/app/pages/saved/saved.page.spec.ts`

Extend the existing `stub()` factory with `myReservations: signal<MyReservationRef[]>([])` and a `ReservationService` provider `{ create, cancel }`.

```ts
describe('SavedPage reservations', () => {
  const ref = (over: Partial<MyReservationRef> = {}): MyReservationRef => ({
    id: 'r1_100', restaurantId: 'r1', restaurantName: "Juan's Burger", partySize: 2,
    slotStart: 1_000, slotEnd: 541_000, status: 'pending', createdAt: 1, updatedAt: 1, ...over,
  });

  it('offers cancel only for pending and approved bookings', () => {
    const p = page();
    expect(p.canCancel(ref({ status: 'pending' }))).toBe(true);
    expect(p.canCancel(ref({ status: 'approved' }))).toBe(true);
    expect(p.canCancel(ref({ status: 'declined' }))).toBe(false);
    expect(p.canCancel(ref({ status: 'cancelled' }))).toBe(false);
    expect(p.canCancel(ref({ status: 'completed' }))).toBe(false);
  });

  it('cancels through the alert and reports it', async () => {
    const cancel = vi.fn(() => Promise.resolve());
    const p = await setup({ ...stub(), }, cancel);
    const r = ref();
    p.cancelTarget.set(r);
    const destructive = p.cancelButtons.find(b => b.text === 'Cancel reservation') as { handler: () => boolean };
    expect(destructive.handler()).toBe(true);
    expect(cancel).toHaveBeenCalledWith('r1', 'r1_100');
    expect(p.cancelMsg()).toContain('cancelled');
  });

  it('keeps the booking when the cancellation is refused', async () => {
    const cancel = vi.fn(() => Promise.reject({ code: 'permission-denied' }));
    const p = await setup(stub(), cancel);
    await p.cancelReservation(ref());
    expect(p.cancelMsg()).toBe('');
    expect(p.cancelErr()).not.toBe('');
  });

  it('shows the empty state when there are none', async () => {
    const fixture = await setup(stub());
    const p = fixture.componentInstance;
    p.view.set('reservations');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No reservations yet.');
  });
});
```

Adjust the local `setup` helper to take the cancel spy as a second argument and to add the `ReservationService` provider; the existing `SavedPage` imports stay valid.

- [ ] **Step 7: Run the list tests and watch them fail**

Run: `node ./node_modules/@angular/cli/bin/ng.js test --watch=false --include "src/app/pages/saved/saved.page.spec.ts"`
Expected: FAIL — `canCancel`, `cancelButtons`, `cancelReservation`, `myReservations` do not exist.

- [ ] **Step 8: Load `myReservations` in `src/app/services/user-data.service.ts`

Add the signal beside `myReviews` (`:25`), one `getDocs(collection(db, 'users', uid, 'myReservations'))` entry in the `Promise.allSettled` array (`:52-60`) with its own `console.warn('[user-data] myReservations load failed', ...)` branch and `anyError = true` on refusal, sorting by `slotStart` ascending, and a `this.myReservations.set([])` in `reset()`.

Run: `node ./node_modules/@angular/cli/bin/ng.js test --watch=false --include "src/app/services/user-data.service.spec.ts"`
Expected: PASS.

- [ ] **Step 9: Implement the Saved list** in `src/app/pages/saved/saved.page.ts`

- `ViewKey` gains `'reservations'`; `ionViewWillEnter` and a new `ngOnInit` read `route.snapshot.queryParamMap.get('view')` and set the segment when it is one of the keys.
- `statusLabel` — `'pending' → 'Awaiting confirmation'`, `'approved' → 'Confirmed'`, `'declined' → 'Declined'`, `'cancelled' → 'Cancelled'`, `'completed' → 'Completed'`.
- `slotLabel(r)` — `new Date(r.slotStart).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })` plus ` · ${r.partySize} guests`.
- `openCancel(r)` — sets `cancelTarget` only when `canCancel(r)`.
- `cancelButtons` — `[{ text: 'Keep reservation', role: 'cancel' }, { text: 'Cancel reservation', role: 'destructive', handler: () => { const t = this.cancelTarget(); if (t) void this.cancelReservation(t); return true; } }]`, the `role: 'cancel'` handler pattern from `place.page.ts:229-243`. Declare `cancelButtons` after `cancelTarget` so the initializer can read it.
- `cancelReservation(r)` — `cancelErr.set(''); cancelMsg.set('')`; `await this.reservations.cancel(r.restaurantId, r.id)` then `cancelMsg.set('Reservation cancelled.')` and `await this.userData.load()`; on failure `cancelErr.set('Could not cancel that reservation. It may already have been closed by the restaurant.')`. `permission-denied` and `unavailable` both land here; the copy stays generic because the server owns the state machine.

- [ ] **Step 10: Build the list markup** in `src/app/pages/saved/saved.page.html`

- A fifth `ion-segment-button value="reservations"` with `calendar-outline` and label `Reservations`, inside the existing `ion-segment.scrollable`.
- A new `@else if (view() === 'reservations')` branch before the generic `items()` branch: `<app-empty message="No reservations yet." detail="Open a restaurant and tap Reserve to request a table." />` when empty, otherwise an `ion-list` of rows with `{{ statusLabel(r.status) }}` badge, `{{ slotLabel(r) }}`, `{{ r.restaurantName }}`, and — only `@if (canCancel(r))` — a `size="small" fill="outline" color="danger"` `ion-button` labelled `Cancel` calling `openCancel(r)`.
- One declarative `<ion-alert [isOpen]="!!cancelTarget()" header="Cancel this reservation?" message="..." [buttons]="cancelButtons" (didDismiss)="cancelTarget.set(null)">` with the buttons array, matching the report alert at `place.page.html:369-377`.
- `@if (cancelErr()) { <p class="error">{{ cancelErr() }}</p> }` and `@if (cancelMsg()) { <p class="ok">{{ cancelMsg() }}</p> }`.
- Add the `calendar-outline` icon to the `addIcons` map in `saved.page.ts`.

- [ ] **Step 11: Link the list from Account**

In `account.page.html`, add one `ion-item button detail` beside the existing `My Reviews` row (`:106-112`) with `calendar-outline`, label `My Reservations`, and `go('/tabs/saved')` extended with `queryParams: { view: 'reservations' }`. Extend the existing `go()` helper rather than adding a second navigation method, and add the icon to `account.page.ts`'s `addIcons` map.

- [ ] **Step 12: Run the suite and build**

Run: `node ./node_modules/@angular/cli/bin/ng.js test --watch=false`
Expected: all specs pass.

Run: `node ./node_modules/@angular/cli/bin/ng.js build`
Expected: build succeeds.

- [ ] **Step 13: Commit**

```bash
git add src/app/pages/place/place.page.ts src/app/pages/place/place.page.html src/app/pages/place/place.page.scss src/app/pages/place/place.page.spec.ts src/app/pages/saved/saved.page.ts src/app/pages/saved/saved.page.html src/app/pages/saved/saved.page.spec.ts src/app/pages/account/account.page.html src/app/services/user-data.service.ts
git commit -m "feat(reservations): customer reserve sheet and my reservations list"
```

---

### Task 3: Owner bookings panel, toggle, deep link

**Files:**
- Modify: `src/app/pages/dashboard/dashboard.page.ts`, `dashboard.page.html`, `dashboard.page.scss`
- Create: `src/app/pages/dashboard/dashboard.page.spec.ts`

**Interfaces:**
- Consumes (Task 1): `Reservation`, `ReservationStatus`, `ReservationService.getForRestaurant/approve/decline`, `RestaurantService.setReservationEnabled(uid, enabled)`, `Place.reservationEnabled`. Consumes (Task 2): nothing — the dashboard never shows the customer's sheet.
- Produces — `DashboardPage`:
  ```ts
  readonly reservations = signal<Reservation[]>([]);
  readonly reservationEnabled = signal(false);
  readonly reservationFilter = signal<'all' | 'pending' | 'upcoming'>('all');
  readonly visibleReservations = computed(() => Reservation[]);
  readonly reservationBusy = signal<string | null>(null);
  readonly reservationErr = signal('');
  readonly reservationMsg = signal('');
  setReservationFilter(filter: 'all' | 'pending' | 'upcoming'): void
  countForFilter(filter: 'all' | 'pending' | 'upcoming'): number
  async approveReservation(r: Reservation): Promise<void>
  async declineReservation(r: Reservation): Promise<void>
  async setReservationEnabled(value: boolean): Promise<void>
  statusLabel(status: ReservationStatus): string
  slotLabel(r: Reservation): string
  ```
  The panel element id is `section-bookings`, which is what `?section=section-bookings` targets.

- [ ] **Step 1: Write the failing dashboard tests** in a new `src/app/pages/dashboard/dashboard.page.spec.ts`

Provide `AuthService` (`user()` → `{ uid: 'owner1' }`, `role()` → `'restaurant'`), `RestaurantService` (`getById`, `getMenu`, `getReviews`, `getPromotions`, `setReservationEnabled`), `AnalyticsService`, `ReviewReportService`, `LocationService`, `PhotoService` and a `ReservationService` stub, all `Promise.resolve`-based as in `place.page.spec.ts`.

```ts
describe('DashboardPage bookings', () => {
  const res = (over: Partial<Reservation> = {}): Reservation => ({
    id: 'r1', customerUid: 'u1', customerName: 'Ana', contact: '0917', partySize: 2,
    slotStart: Date.now() + 86_400_000, slotEnd: Date.now() + 91_800_000,
    status: 'pending', note: '', createdAt: 1, editCount: 0, ...over,
  });

  it('lists pending requests under the Pending chip only', () => {
    const p = page();
    p.reservations.set([res({ id: 'a' }), res({ id: 'b', status: 'approved' })]);
    p.setReservationFilter('pending');
    expect(p.visibleReservations().map(r => r.id)).toEqual(['a']);
    expect(p.countForFilter('pending')).toBe(1);
  });

  it('keeps future approved slots under Upcoming and drops past ones', () => {
    const p = page();
    p.reservations.set([
      res({ id: 'future', status: 'approved' }),
      res({ id: 'past', status: 'approved', slotStart: Date.now() - 86_400_000 }),
    ]);
    p.setReservationFilter('upcoming');
    expect(p.visibleReservations().map(r => r.id)).toEqual(['future']);
  });

  it('shows every status under All, sorted by slot', () => {
    const p = page();
    p.reservations.set([res({ id: 'late', slotStart: Date.now() + 200_000_000 }),
                         res({ id: 'soon', slotStart: Date.now() + 86_400_000 })]);
    p.setReservationFilter('all');
    expect(p.visibleReservations().map(r => r.id)).toEqual(['soon', 'late']);
  });

  it('approves a request and shows the new status', async () => {
    const approve = vi.fn(() => Promise.resolve());
    const p = await setup(approve);
    const r = res();
    p.reservations.set([r]);
    await p.approveReservation(r);
    expect(approve).toHaveBeenCalledWith('owner1', 'r1');
    expect(p.reservations()[0].status).toBe('approved');
  });

  it('declines a request', async () => {
    const decline = vi.fn(() => Promise.resolve());
    const p = await setup(decline);
    await p.declineReservation(res());
    expect(decline).toHaveBeenCalledWith('owner1', 'r1');
  });

  it('does not fire a second transition while one is in flight', async () => {
    let calls = 0;
    await setup(() => { calls++; return new Promise(() => {}); });
    const p = TestBed.createComponent(DashboardPage).componentInstance;
    const r = res();
    p.reservations.set([r]);
    void p.approveReservation(r);
    void p.declineReservation(r);
    expect(calls).toBe(1);
  });

  it('reports a refusal instead of pretending the booking was approved', async () => {
    await setup(() => Promise.reject({ code: 'permission-denied' }));
    const p = TestBed.createComponent(DashboardPage).componentInstance;
    p.reservations.set([res()]);
    await p.approveReservation(res());
    expect(p.reservationMsg()).toBe('');
    expect(p.reservationErr()).not.toBe('');
  });

  it('writes the reservations toggle to the listing', async () => {
    const setEnabled = vi.fn(() => Promise.resolve());
    const p = await setup(undefined, setEnabled);
    await p.setReservationEnabled(false);
    expect(setEnabled).toHaveBeenCalledWith('owner1', false);
  });

  it('shows the empty state instead of a blank panel', async () => {
    const fixture = await setup();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No reservations yet.');
  });
});
```

`setup(approve?, setEnabled?)` builds the TestBed with the spies; `page()` returns `TestBed.createComponent(DashboardPage).componentInstance`.

- [ ] **Step 2: Run the dashboard tests and watch them fail**

Run: `node ./node_modules/@angular/cli/bin/ng.js test --watch=false --include "src/app/pages/dashboard/dashboard.page.spec.ts"`
Expected: FAIL — `reservations`, `setReservationFilter`, `approveReservation`, `setReservationEnabled` do not exist.

- [ ] **Step 3: Implement the panel logic** in `src/app/pages/dashboard/dashboard.page.ts`

- Inject `ReservationService` beside `RestaurantService` (`:228`).
- `ionViewWillEnter` — after `const p = await this.restaurants.getById(this.uid)`, set `this.reservationEnabled.set(p.reservationEnabled === true)` and add `this.reservations.reservations.getForRestaurant(this.uid).catch(() => [] as Reservation[])` to the existing `Promise.allSettled`-style `Promise.all` block (`:283-291`), then `this.reservations.set(list)`. A refused read yields an empty list, not an error banner: the panel is not the owner's main work surface, and a stale ruleset must not block the whole dashboard.
- `visibleReservations` — `all` → every reservation sorted by `slotStart` ascending; `pending` → `status === 'pending'`; `upcoming` → `(status === 'pending' || status === 'approved') && slotStart >= Date.now()`. `countForFilter` applies the same predicates to the unfiltered list.
- `approveReservation(r)` / `declineReservation(r)` — early return when `reservationBusy() === r.id` or `r.status !== 'pending'` (the panel only offers the buttons on pending rows, and the guard makes a double tap harmless). Set `reservationBusy` to `r.id`, clear `reservationMsg`/`reservationErr`, `await this.reservations.approve(r.id === r.restaurantId ? ... )` — the signature is `approve(restaurantId, resId)`, so call `this.reservations.approve(this.uid, r.id)` — then replace the row in `reservations()` with `{ ...r, status: 'approved', updatedAt: Date.now() }` and set `reservationMsg`. On failure set `reservationErr`. `finally { this.reservationBusy.set(null); }`.
- `setReservationEnabled(value)` — `await this.restaurants.setReservationEnabled(this.uid, value)` then `reservationEnabled.set(value)`; on failure revert the toggle and set `reservationErr.set('Could not save that setting.')`.
- `statusLabel` / `slotLabel` — same wording as Task 2's Saved page, so a customer and an owner never read the same booking as two different things.
- `scrollToSection` needs **no change**: the existing `?section=` handler finds any id, so `?section=section-bookings` works the moment the panel carries that id.

- [ ] **Step 4: Run the dashboard tests and watch them pass**

Run: `node ./node_modules/@angular/cli/bin/ng.js test --watch=false --include "src/app/pages/dashboard/dashboard.page.spec.ts"`
Expected: PASS.

- [ ] **Step 5: Build the panel markup** in `src/app/pages/dashboard/dashboard.page.html`

Insert between `#section-promotions` (`:356-402`) and `#section-reviews` (`:404`):

```html
<div class="panel" id="section-bookings">
  <h2>Bookings</h2>
  <p class="label">Approve or decline table requests. Capacity is your call.</p>
  <ion-item lines="none">
    <ion-label>
      <h3>Accept reservations</h3>
      <p class="status-line">{{ reservationEnabled() ? 'Reserve button visible' : 'Off' }}</p>
    </ion-label>
    <ion-toggle slot="end" [checked]="reservationEnabled()"
                (ionChange)="setReservationEnabled($any($event).detail.checked)"></ion-toggle>
  </ion-item>
  ...
</div>
```

The toggle row copies the item-availability row at `dashboard.page.html:340-350` exactly.

- Filter chips: a `.star-filters` block with three `.chip` buttons (`All`, `Pending`, `Upcoming`) using `reviewStarFilter`'s `[class.on]` / `[attr.aria-pressed]` pattern (`:424-434`); no new SCSS, the existing `.star-filters .chip` rule (`dashboard.page.scss:381-395`) applies. Each chip label carries its count: `{{ countForFilter('pending') }}`.
- Rows: `customerName`, `{{ slotLabel(r) }}`, `partySize`, `contact`, `note`, and a status badge. `@if (r.status === 'pending')` shows two `size="small"` buttons — `<ion-button size="small" fill="solid" color="success" [disabled]="reservationBusy() === r.id" (click)="approveReservation(r)">Approve</ion-button>` and `<ion-button size="small" fill="outline" color="medium" [disabled]="reservationBusy() === r.id" (click)="declineReservation(r)">Decline</ion-button>`, matching the reply button at `dashboard.page.html:468`.
- `@if (reservations().length === 0)` → `<app-empty message="No reservations yet." detail="Requests from customers will appear here." />`, the exact copy the spec test asserts.
- `@if (reservationErr()) { <p class="error">{{ reservationErr() }}</p> }` and `@if (reservationMsg()) { <p class="ok">{{ reservationMsg() }}</p> }`, matching `dashboard.page.html:490`.

- [ ] **Step 6: Add the panel styles** in `src/app/pages/dashboard/dashboard.page.scss`

Reuse `.star-filters` and `.label` as-is. Add only `.booking` (row, `display: grid; gap: 4px`) and `.booking-actions` (`display: flex; gap: 8px;`), each `ion-button { min-height: 44px; }` and no text below `font-size: 12px`. No new breakpoints, no new colour tokens.

- [ ] **Step 7: Verify the deep link by hand**

Open `/tabs/manage?section=section-bookings` in the browser and confirm the panel scrolls into view and gets the `flash` class for ~1.6s, then clears it (the existing `scrollToSection` + `.flash` rule). This is manual because `scrollToSection` is private and its timers do not settle in jsdom.

- [ ] **Step 8: Run the whole suite and build**

Run: `node ./node_modules/@angular/cli/bin/ng.js test --watch=false`
Expected: all specs pass.

Run: `node ./node_modules/@angular/cli/bin/ng.js build`
Expected: build succeeds, no budget error.

- [ ] **Step 9: Commit**

```bash
git add src/app/pages/dashboard/dashboard.page.ts src/app/pages/dashboard/dashboard.page.html src/app/pages/dashboard/dashboard.page.scss src/app/pages/dashboard/dashboard.page.spec.ts
git commit -m "feat(reservations): owner bookings panel, toggle and deep link"
```
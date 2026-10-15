# Reservations v1 — Request + Approve (date+time+party, owner eyeballs capacity)

Status: draft, 2026-10-15. Not yet implemented.

## 1. Outcome & scope

A customer requests a reservation slot; the restaurant owner approves or declines. Slot = date + time + party size (1-20) plus contact details. Push (FCM), per-slot caps, table inventory, interactive floor plan / map circle, and automated confirmations are deliberately absent — capacity lives in the owner's judgement ("eyeballs capacity"), not in a system.

In scope:
- Customer: browse restaurant → open reservation sheet → submit pending request → view status in Account → cancel pending/approved.
- Owner: reservationEnabled toggle → bookings panel → Approve/Decline/Pending list → notify() on every transition.
- In-app notifications only (existing `users/{uid}/notifications`).

Out of scope (explicitly):
- No FCM / background push; in-app notifications only.
- No per-slot or per-day capacity caps; no table inventory; no floor plan or map circle.
- No automatic confirmations/reminders, calendar sync, deposits, or payments.
- No recurring/standing reservations, waitlist, or party-merge.
- No owner-defined opening-hour gating beyond client-side validation inside the existing `hours`.
- No third-party booking integration.

## 2. Data model

Path: `restaurants/{rid}/reservations/{id}` (+ pointer `users/{uid}/myReservations/{id}`, mirroring `myReviews` pattern in `src/app/models/place.model.ts:49-55`).

Reservation interface (new, in `place.model.ts`):

| Field | Type / rule |
|---|---|
| `id` | string, doc id |
| `customerUid` | string, session uid; never the restaurant owner (no self-booking) |
| `customerName` | string ≤ 80 |
| `contact` | string ≤ 120 |
| `partySize` | int 1-20 |
| `slotStart` | number epoch ms |
| `slotEnd` | number epoch ms (slotStart + service window; default +90min if owner not set) |
| `status` | `pending \| approved \| declined \| cancelled \| completed` |
| `note` | string ≤ 500, optional |
| `createdAt` | number epoch ms |
| `updatedAt` | number epoch ms (absent on create) |
| `editCount` | int, 0 on create, +1 on customer cancel |

Rules-as-data invariants:
- Forbidden field names (JS keywords per `firestore.rules:31-46`): **type**, **count**, **state**. Use `status`.
- `docToReservation(id, d)` + `toMillis` pattern exactly like `docToMenuItem`/`docToReview` (`place.model.ts:367-406`).
- `editCount` mirrors review edit pattern (`place.model.ts:24-27`) for cancellation audit.

MyReservation pointer (`users/{uid}/myReservations/{id}`): `restaurantId`, `restaurantName`, `partySize`, `slotStart`, `slotEnd`, `status`, `createdAt`, `updatedAt`. Mirrors `MyReviewRef` (`place.model.ts:49-55`).

Status machine: pending → approved/declined (owner), pending → cancelled (customer), approved → completed/cancelled (owner or customer).

## 3. Firestore rules

New block `match /restaurants/{rid}/reservations/{resId}` (inserted inside `match /restaurants/{rid}`, before closing brace around line 450), following reviews block at `firestore.rules:290`:

- Read: customer who owns (uid==customerUid) or owner (isRestaurantOwner(rid)) or admin.
- Create: `isEnabled() && request.auth.uid == customerUid && request.auth.uid != rid && status == 'pending' && editCount == 0 && partySize 1-20 && slotStart >= request.time (ms) && no `updatedAt`.
- Customer update: only `pending → cancelled`, `editCount == resource.data.editCount + 1`, `updatedAt == request.time`, affectedKeys hasOnly `['status','editCount','updatedAt']`.
- Owner (isRestaurantOwner(rid)): `pending → approved|declined`, `approved → completed|cancelled`, affectedKeys hasOnly status (+ optional note reply) + updatedAt; `updatedAt == request.time`.
- Admin: read/update/delete.

`users/{uid}/myReservations/{id}`: reuse myReviews block shape (`firestore.rules:188-197`) but fields `restaurantId, restaurantName, partySize, slotStart, slotEnd, status, createdAt, updatedAt`. Owner-customer read/write own.

Notifications: add `'reservation'` to allowlist at `firestore.rules:212`.

Restaurants hasOnly (owner edit) at `firestore.rules:258-262`: add `'reservationEnabled'` to list.

Account-deletion purge list: `user-data.service.ts:311-314` wipeCollection area — add `myReservations` and `reservations` (via collectionGroup by customerUid or per-restaurant scan) to wipe list. Owners: purge reservations subcollection when account deleted.

Catch-all `match /{document=**}` at `firestore.rules:504-507` remains deny.

## 4. Customer flow

- Place page: Reserve button beside Get Directions (reuses directions button location).
- Opens dish-detail-overlay-style bottom sheet (`ion-modal` bottom sheet) with:
  - `ion-datetime` presentation="date" date within next 90 days, within opening hours concept (client validates the picked date is an open day).
  - `ion-input type="time"` within opening hours, validated like `validateOpeningPeriod` (`models/hours.util.ts:61`): minute-granularity, good format.
  - Party stepper (new) 1-20: minus/plus ion-buttons clamping; no new dep.
  - Contact prefilled from profile contact, maxlength 120.
  - Note optional ≤ 500.
  - Submit disabled while slot in past (`slotStart < now`) or invalid.
- On submit: create pending reservation + myReservations pointer; `.ok "Request sent"` one-line confirmation (no Lottie).
- My reservations in Account/Saved: list with status badges (pending/approved/declined/cancelled/completed), cancel via `ion-alert` pattern (role=cancel handler) for pending/approved.
- Empty states via `app-empty`.

## 5. Owner flow

- Dashboard: new `.panel#section-bookings` between promotions (`#section-promotions`, line 356) and reviews (`#section-reviews`, line 404): reservations list.
- Deep-link `?section=section-bookings` + `scrollToSection` flash reuse (`dashboard.page.ts:301-310`).
- Filter chips All / Pending / Upcoming reuse star-filters pattern (`dashboard.page.html:424-434` style).
- Rows: customer name, party size, slot date-time, contact, note, status badge.
- Buttons size=small Approve/Decline reuse admin approval pattern (promotions row delete style at line 360-ish / menu rows).
- `reservationEnabled` ion-toggle (reuse item availability toggle at line 347) gating the whole feature; when off, Reserve button hidden on place page.
- `notify()` on every status transition to customer's notification box.
- Plus inbound reservations create notification to owner.

## 6. Validation & errors

- Past-slot blocked client+rules (slotStart >= now ms).
- Party 1-20 clamp client; rules `partySize is int && >=1 && <=20`.
- Double-submit guard: disabling button on in-flight promise (`addingPromo()`-style signal).
- Generic error lines via `.error` siblings (`.error` already used line 171/207/etc).
- Empty states via `app-empty`.
- slotStart<slotEnd; slotEnd≤slotStart+4h.

## 7. Testing

- Rules-invariant specs equivalent to existing rules tests (none in repo; mention manual Rules Playground verify per convention).
- `docToReservation` mapper spec in `place.model.spec.ts` (extend existing 93-194 area) for fields + toMillis.
- Page specs: sheet validation, dashboard approve path.
- Full `ng test` + build green.

## 8. Rollout

Vertical slices, no new deps:
1. Slice 1: model + rules + service (Firestore CRUD, notify, mapper).
2. Slice 2: customer sheet + list + cancel.
3. Slice 3: owner panel + deep-link + notify + toggle.

Ship each slice with tests green. Rules deployed and Playground-verified before client change (per existing convention).

## References

- Reviews spec analogue: `docs/superpowers/specs/2026-10-05-community-review-system-design.md`.
- `firestore.rules:212` notification allowlist, `:258-262` restaurants hasOnly, `:504-507` catch-all, `:188-197` myReviews.
- `src/app/models/place.model.ts:367-406` docToMenuItem/docToReview + toMillis; `:49-55` MyReviewRef.
- `src/app/models/hours.util.ts:61` validateOpeningPeriod.
- `src/app/pages/dashboard/dashboard.page.html:318-354,356-402,404-491` panels.
- `src/app/pages/dashboard/dashboard.page.ts:301-310` scrollToSection.
- `src/app/services/user-data.service.ts:311-314` wipeCollection.
- `src/app/services/notification.service.ts` `notify()` fire-and-forget into `users/{uid}/notifications`.
- `src/app/pages/account` saved lists + ion-alert cancel pattern.
- Mapper follows the `docToReview` shape exactly (no exceptions).
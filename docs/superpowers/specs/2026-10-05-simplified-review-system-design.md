# Simplified Review System Design

**Date:** 2026-10-05
**Status:** Approved in chat
**Related:** `docs/superpowers/plans/2026-10-05-simplify-review-flow.md` — an earlier
draft, superseded by this spec. It proposed no storage change and has not been executed.

## Goal

One review per customer per restaurant, editable from a dedicated "My Reviews" page, displayed in a tabbed restaurant page, with an owner-facing review panel. Simplify the review domain model after three rounds of Firestore write/read failures caused by per-dish reviews.

## Context

The review system currently supports a separate review per dish, stored under
`restaurants/{rid}/dishReviews/{dishId}/reviews/{uid}` alongside an overall review at
`restaurants/{rid}/reviews/{uid}`. This dual layout caused repeated production failures:

1. A composite document id (`{uid}~{dishId}`) required string matching in the rules.
2. Two collections merged into one list produced duplicate row keys, hiding reviews.
3. `dishReviews/{dishId}` has no parent document in Firestore, so listing that collection
   returned zero rows and every stored dish review was invisible.

The customer's own assessment: one review per restaurant is better than several reviews
from the same person. Dropping per-dish reviews removes the entire failure class.

Already implemented and retained: the four rating categories, the edit flow with
"Save changes", the returning-customer prompt, and owner reply without permission to edit
or delete a customer's rating.

## Data model

### Review document

```
restaurants/{ownerUid}/reviews/{authorUid}
```

| Field | Type | Rule |
|---|---|---|
| `authorId` | string | must equal the session uid |
| `authorName` | string | ≤ 80 chars |
| `rating`, `food`, `serviceRating`, `valueRating` | int | each 1–5 |
| `tags` | string[] | existing chips, retained |
| `comment` | string | ≤ 2000 chars |
| `photo` | string? | legacy single photo, retained |
| `photos` | string[]? | ≤ 6 entries |
| `createdAt` | timestamp | required; immutable after create |
| `updatedAt` | timestamp? | required on update; absent on create |
| `reply`, `repliedAt` | string?, timestamp? | owner-written only |

The review card shows the edit date when `updatedAt` is present, formatted
`Edited Oct 5, 2026`, using the same `toLocaleDateString` options already used by
`fullDate()` on the place page.

### Per-user pointer

```
users/{uid}/myReviews/{restaurantId}
```

Holds only what a list needs: `restaurantId`, `restaurantName`, `rating`, `createdAt`,
`updatedAt`. Document id is the restaurant id, so a second write replaces rather than
duplicates. `updatedAt` is written on create as well as on edit, so ordering is stable
from the first review.

This index is client-writable. A client could write a pointer claiming a review at a
restaurant they never reviewed, which can mislabel a row in their own list. It cannot
fabricate a review. Accepted for a pre-launch self-service index; a callable function
would be the fix if this becomes a trust problem.

### Removed

- The `dishReviews` rules block and `isOptionalDishTag()`.
- `dishId` and `dishName` from review create and update allowlists.
- `dishReviewPaths()` in `place.model.ts`.
- `placeReviewKey` / `splitPlaceReviewKey` (existed only to disambiguate dish reviews).
- The dish picker on the write form and the dish filter chips on the review list.
- Dish-level ratings and the dish review sub-form in the dish detail sheet.

Existing dish-tagged review documents are not migrated or displayed. The tree is deleted.

## Firestore rules

### Create

`isEnabled()`, document id equals the author uid, `authorId` equals the session uid, the
author is not the restaurant owner, all four ratings are ints in 1–5, `authorName` ≤ 80,
`comment` ≤ 2000, optional photo/photos validated, `createdAt` present, `updatedAt`
absent.

### Update

Author only. `authorId` immutable. `updatedAt` must be present. `createdAt` must be
unchanged — `request.resource.data.createdAt == resource.data.createdAt`.

Removing `createdAt` from the update allowlist is the point: it means the client can no
longer rewrite when a review was first written, and the "Edited" date cannot be reset.

The update allowlist is: `rating`, `food`, `serviceRating`, `valueRating`, `tags`,
`comment`, `photo`, `photos`, `authorName`, `updatedAt`.

### Owner reply

Unchanged: the restaurant owner may set `reply` and `repliedAt` and nothing else. Owners
cannot alter a customer's rating, and cannot delete a customer review.

### Per-user pointer

Mirrors the existing `favorites` block:

```
allow read, delete: if isOwner(uid);
allow create, update: if isOwner(uid) && isEnabled();
```

Allowed pointer fields: `restaurantId`, `restaurantName`, `rating`, `createdAt`,
`updatedAt`.

## Write path

`setDoc` upsert is removed. `addReview()` performs a `getDoc` first:

- No document → `setDoc` with `createdAt` and no `updatedAt`.
- Document exists → `updateDoc` with only editable fields, setting `updatedAt`.

This is the least certain change in the spec, because it alters a write path that has
repeatedly been refused by the rules. It removes the need for the enriched→core
fallback: with `updateDoc` the payload is a strict field list, so there is no
whole-document rewrite that could partially degrade.

Submission order, each step after the review write caught and logged independently:

1. Write the review document.
2. Write the `myReviews` pointer.
3. `recountRating`.
4. Send the owner notification.

A review that is stored never reports itself as failed, even if steps 2–4 fail.

## Components

| Unit | Responsibility |
|---|---|
| `place.model.ts` | `Review` (no dish fields), `ReviewDraft`, `MyReviewRef`, `reviewAverages()`, `docToReview()` |
| `restaurant.service.ts` | `getReviews`, `addReview`, `replyToReview`, owner averages |
| `user-data.service.ts` | `myReviews` signal and `loadMyReviews()`, beside favorites/history/searches |
| `pages/my-reviews/` | read-only list; Edit navigates to the place page |
| `pages/place/` | tabbed layout, review list, write/edit form |
| `pages/dashboard/` | owner review panel with averages and star filters |

`reviewAverages()` is the single source for averages so the customer list and the owner
panel cannot disagree:

```ts
reviewAverages(reviews: Review[]): {
  overall: number; food: number; service: number; value: number; count: number;
}
```

Counts only reviews with `rating >= 1`, rounds to one decimal, returns `0` when empty.
`count` is the number of reviews with `rating >= 1`.

## Pages

### Place page — three tabs

A sticky `ion-segment` below the header: Menu / Reviews / About. The hero (cover, logo,
name, rating, distance, open status, Get Directions) sits above the tabs and outside the
tab content. The default tab is Menu.

- **Menu** — category sections and the dish grid, unchanged. The dish detail sheet keeps
  description, price, and availability, and no longer shows a rating or review form.
- **Reviews** — rating summary, sort control, review list, write/edit form, report button.
- **About** — description, address, contact, opening hours.

Edit behaviour is unchanged from today: opening the place detects the customer's existing
review, the returning-customer alert offers Keep Review / Update Review, and Save writes
through `updateDoc`.

### My Reviews — new page

Route `/my-reviews`, linked from the account page. Reads `users/{uid}/myReviews`, newest
first, ordered by the `updatedAt` field descending, falling back to `createdAt` for
pointers written before an edit. Each row shows the restaurant name, star rating, and a
relative date ("3d ago", "Edited 2d ago"). Edit navigates to `/place/{restaurantId}`. An
empty state links to Discover.

The pointer stores only `updatedAt`, so a newly created review has no edit timestamp. The
page falls back to the review's `createdAt` only when needed for display; the stored
pointer gains an `updatedAt` on create as well, so ordering is stable from the first write.

The page is read-only by design. It lists and navigates; editing happens on the place page,
so the review document is never duplicated into a second writable copy.

### Review cards

Drop the dish tag line and any verification badge. Add `Edited Oct 5, 2026` when
`updatedAt` is present. No badge is rendered anywhere: the platform records no orders, so
no review can be honestly labelled a verified visit.

### Owner dashboard Reviews panel

Overall, Food, Service and Value averages from `reviewAverages()`; total review count; and
`[All] [5★] [4★] [3★] [2★] [1★]` filter chips that filter the review list by exact
`rating`. The default is All. Owners keep reply rights and gain no ability to edit or
delete a customer's review.

## Errors

`reviewPostError()` keeps its current mapping (permission-denied, offline, expired
session, bad rating, own-listing). Two behaviours:

- A failed pointer write, recount, or notification after a successful review write is
  logged, not surfaced as a post failure.
- An edit rejected because `createdAt` changed fails loudly. That path no longer rewrites
  the field, so a refusal means a real rule mismatch worth seeing.

## Testing

Vitest via `ng test --configuration ci`. The suite currently passes 209 tests; this work
adds to it.

Coverage targets the specific defects that occurred:

- `docToReview` defaults for a legacy document missing `updatedAt`.
- `reviewAverages` excludes a document whose rating is 0.
- The My Reviews list shows "Edited" only for a pointer that has been rewritten, using the
  "Edited <relative date>" label from the spec.
- The pointer is written on create and refreshed on edit.
- No `dishReviews` reference remains in any review path.
- `getReviews` reads exactly one collection, so no second read path can silently return
  nothing.

## Out of scope

- A callable function to make pointers non-forgeable.
- Dish-level ratings.
- Verified visit/order/customer badges.
- Moderation UI changes. `admin.service.listReviews` uses `collectionGroup('reviews')`,
  which keeps working after the `dishReviews` block is deleted; it simply stops returning
  dish reviews.

## Open risk

The `getDoc`-then-write change alters a write path that has been refused by the deployed
rules several times. If a write fails after this change, the rules and the client's write
sequence must be compared field by field before any further attempt.
# Restaurant Community Review System — Design

Status: approved in conversation, 2026-10-05. Not yet implemented.
Supersedes: `2026-10-05-simplified-review-system-design.md`.

Carried forward from the superseded spec: per-dish review deletion, the `myReviews` pointer, `getDoc`-then-write review writes, the tabbed place page, and `reviewAverages()` as the single source of rating truth.

## 1. Requirements

A review describes the customer's overall experience of a restaurant. It is not about delivery.

- Required overall star rating.
- Optional food, service, and value-for-money ratings.
- Optional comment and photos.
- No "Verified Visit" claim. The platform records no orders, so no review can honestly assert one.
- Customers can find and edit their own reviews.
- Restaurant owners can view reviews, reply, and report inappropriate ones. They can never modify or delete a customer's review.

## 2. Data model

### Review — `restaurants/{rid}/reviews/{uid}`

| Field | Rule |
|---|---|
| `authorId` | string, equals session uid |
| `authorName` | string, ≤ 80 |
| `rating` | int 1–5, **required**. The overall experience. The only field Discover sorts on. |
| `food` | int 1–5, optional — absent, or present and valid |
| `serviceRating` | int 1–5, optional |
| `valueRating` | int 1–5, optional |
| `tags` | string[] — retained, unchanged from current behaviour |
| `comment` | string ≤ 2000, always present, may be empty |
| `photo` | string ≤ 1024, optional |
| `photos` | list of ≤ 6 entries, optional |
| `createdAt` | timestamp, required on create, immutable |
| `updatedAt` | timestamp, **absent on create**, required on update |
| `editCount` | int, `0` on create, exactly `resource.data.editCount + 1` on update |
| `reply` | string ≤ 1000, owner-written only |
| `repliedAt` | timestamp, owner-written only |

Removed: `dishId`, `dishName`.

`editCount` names the revision document. The `+1` rule is what prevents a tampered client from overwriting an existing revision, which would destroy the history the feature exists to preserve.

### Revision — `restaurants/{rid}/reviews/{uid}/revisions/{editCount}`

A full snapshot of the editable fields as they stood immediately before the edit, plus `savedAt`. The document id is the *pre-update* `editCount`, so the first edit archives to `revisions/0`.

### Per-user pointer — `users/{uid}/myReviews/{restaurantId}`

`restaurantId`, `restaurantName`, `rating`, `createdAt`, `updatedAt`. The id is the restaurant id, so an edit replaces the entry rather than duplicating it. `updatedAt` is written on create as well, so ordering is stable from the first review.

### Owner report — `reviewReports/{rid}_{authorUid}`

`restaurantId`, `restaurantName`, `reviewId`, `authorId`, `authorName`, `reason`, `detail`, `status: 'open'`, `createdAt`, and optional `resolvedAt`. The id shape makes re-reporting an update, so one owner cannot flood the queue about a single review. Requires a new `REVIEW_REPORT_REASONS` constant; the existing `REPORT_REASONS` is entirely listing-shaped.

### Deleted

`dishReviews/{dishId}/reviews/*` and the legacy `menu/{itemId}/reviews/*` trees, together with their rules blocks, `isOptionalDishTag()`, `dishReviewPaths`, `placeReviewKey`, `splitPlaceReviewKey`, `sanitizeDishId`, `DishReview`, `DishReviewDraft`, `docToDishReview`, `dishReviewAverage`, `getDishTaggedReviews`, `getDishReviews`, `addDishReview`, `deleteDishReview`, and the dish picker, dish filter chips, and dish-sheet review sub-form.

Zero documents exist under either tree in production, so this is deletion only — no migration.

`dishFavorites` and dish saving are **not** part of this change and stay. Note that `dishFavoriteKey` lives in the same model file being edited, so removals must be surgical rather than pattern-matched.

## 3. Averaging

```ts
reviewAverages(reviews: Review[]): {
  overall: number; overallCount: number;
  food: number;   foodCount: number;
  service: number; serviceCount: number;
  value: number;   valueCount: number;
  count: number;
}
```

Only reviews with `rating >= 1` contribute to `count` and `overall`. Each aspect averages over the reviews where **that specific aspect is present and ≥ 1**, so a restaurant with 24 reviews and 2 food ratings reports `food` over n=2. Values round to one decimal; an empty set returns `0`.

`ASPECT_MIN_RATINGS = 3`. Public rendering hides any aspect whose count is below 3 — no "Value 5.0 (1)" on a profile card. The owner dashboard shows true averages and true counts regardless of the floor, because that is their own data and the low-count signal is actionable.

`recountRating` is unchanged and still keys only on `rating`. Discover's ordering cannot be distorted by which aspects a customer chose to rate.

## 4. Write path

The archive write gates the update. This ordering is the core of the feature.

**Create** (no existing document):
1. `setDoc(review, { …, createdAt, editCount: 0 })` — no `updatedAt`

**Edit** (existing document):
1. `getDoc(review)`
2. `setDoc(revisions/{editCount}, previousSnapshot + savedAt)` — **gates everything below**
3. `updateDoc(review, { editable fields, updatedAt, editCount: prev + 1 })`
4. `setDoc(users/{uid}/myReviews/{rid}, pointer)`
5. `recountRating`
6. Notify — owner on a first review, author on a reply

If step 2 fails, the edit does not proceed. The failure mode is then a redundant archive entry, which is harmless. The inverse order risks destroying a version at the moment the review goes live — the one thing the feature exists to prevent — and it would fail silently, because the customer sees their edit and the app reports success. Steps 4–6 are caught and logged individually; a stored review never reports itself as failed.

A retired diagnostics block comes out with this change: `diagnosePlaceReviewWrite`, `probeReviewWrite`, `withReviewDiagnosis`, `profileProbeDetail`, `isPermissionDenied`, and the composite-id allowlist exist solely because per-dish reviews produced composite document ids and rules refusals. Roughly 120 lines of `restaurant.service.ts` go with them. `reviewAuthorName` and `reviewComment` clamping stay.

## 5. Firestore rules

**Owner loses delete.** `firestore.rules:355` currently reads:

```
allow delete: if request.auth.uid == authorUid || isRestaurantOwner(rid) || isAdmin();
```

Owners can therefore delete a customer's review today, which violates the requirement directly. It becomes:

```
allow delete: if request.auth.uid == authorUid || isAdmin();
```

The same clause appears at `:288` (legacy menu reviews) and `:419` (dish reviews); both trees are deleted regardless.

**Create** — `isEnabled()`, document id equals author uid, `authorId` equals session uid, author is not the owner, `rating` is int 1–5, each aspect satisfies `!('x' in data) || (data.x is int && x >= 1 && x <= 5)`, `authorName` ≤ 80, `comment` ≤ 2000, photo and photos validated, `createdAt == request.time`, `editCount == 0`, `updatedAt` absent.

**Update (author)** — `authorId` immutable; `createdAt` immutable by omission from the allowlist; `updatedAt` present; `editCount is int && editCount == resource.data.editCount + 1`; allowlist `rating, food, serviceRating, valueRating, tags, comment, photo, photos, authorName, updatedAt, editCount`.

**Update (owner)** — unchanged: `reply` and `repliedAt` only, reply ≤ 1000.

**Revisions** — `create: if isEnabled() && request.auth.uid == authorUid`; `read: if isAdmin()`; no update or delete clause, closed by the `match /{document=**}` catch-all at `:496`.

**`reviewReports`** — mirrors the existing `reports` block, plus `request.auth.uid == restaurantId` so only a restaurant's own owner can file against it. Admin-only read, update, and delete.

The rules header (`:30-33`) warns that the evaluator will not run an unbounded number of user function calls in one expression, which is why `textOk()` and `ratingOk()` helpers were banned and field checks are inline. The three optional-aspect checks are therefore written as inline conditionals, not a helper. The client-side rules mirror in `diagnosePlaceReviewWrite` follows the same shape.

Rules changes are verified by inspection and the Rules Playground, matching the existing convention that rules are pasted into the console by hand.

## 6. Pages

**Place page — three tabs.** A sticky `ion-segment` below the header: Menu / Reviews / About. The hero (cover, logo, name, rating, distance, open status, directions) sits above the tabs and outside the tab content. Default is Menu. The dish sheet keeps description, price, availability, and save-dish; it loses its review list and sub-form.

**Reviews tab** — community framing, a rating summary with the overall average and count, aspect rows with counts and the floor applied, a sort control, the review list, the write/edit form, and the report-a-listing button. Edit behaviour is unchanged: opening the place detects an existing review, and the returning-customer alert offers Keep Review / Update Review.

**My Reviews — new page** at `/my-reviews`, linked from Account. Reads `users/{uid}/myReviews` newest-first. Each row shows the restaurant name, stars, and either "3d ago" or "Edited 2d ago". Editing navigates to `/place/{restaurantId}`. There is no delete control. The page is read-only by design, so a review document is never duplicated into a second writable copy.

**Owner dashboard reviews panel** — four averages with counts, with the floor not applied; a total count; `[All][5★][4★][3★][2★][1★]` filters on exact rating; reply on each row; and Report on each row. Once reported, that row shows "Reported — an admin will review this" and the control is disabled, derived from whether a `reviewReports` document exists.

**Admin console** — a Review Reports section beside the existing listing reports. Resolving prompts the existing `deleteReview(path)`. The owner's report opens the review; only the admin acts.

## 7. Community framing

Positive framing rather than omission, in three places: the Reviews tab header, one line under the profile rating summary, and the My Reviews empty state. Not on every card — on a six-review page that is noise. Public cards show `Edited Oct 5, 2026` and nothing else about edits. Edit count and history remain admin-only.

## 8. Deletion handling

A retired `diagnosePlaceReviewWrite` and friends come out with this change.

Four live review documents exist. Two carry composite ids of the form `{uid}~{dishId}` along with `dishId` and `dishName`. Since those fields are absent from the new update allowlist, they would survive every future edit as unrenderable dead data. Back them up to a new snapshot, then delete those two documents — they are restorable, and the composite-id form is unrepresentable under the new model.

## 9. Notification kinds

`notification.model.ts:1` declares `'review' | 'reply' | 'listing' | 'system' | 'report'`. `firestore.rules:193` allows `['review', 'reply', 'listing', 'promotion', 'system']`. The mismatch runs in both directions: the type declares `'report'`, which the rules reject, and the rules permit `'promotion'`, which the type cannot express. Nothing emits either kind today, so nothing is broken in practice.

This is a pre-existing defect independent of the review work. Reconcile it separately by adding `'promotion'` to the type and `'report'` to the rules, or by trimming both lists to the kinds actually in use.

## 10. Known gap

Editing a review's photos orphans the removed images in Supabase. `PhotoService` offers prefix-level deletes only, with no per-object delete. Accepted for now and recorded here rather than solved.

## 11. Testing

Vitest via `ng test --configuration ci`, currently 209 green. Targets the defects that actually occurred rather than coverage:

- An absent aspect defaults out of `docToReview`, and `reviewAverages` skips it rather than counting it as zero.
- An aspect average below the floor of 3 is hidden publicly and shown to the owner.
- The revision is written before the review update — asserted with call-order spies, since this ordering is the whole design.
- `editCount` increments by exactly 1, and the revision id equals the pre-update value.
- The client-side rules mirror accepts an absent aspect, and rejects `0`, `6`, and `2.5`.
- No `dishReviews` or `dishId` reference survives in any review path.
- `getReviews` reads exactly one collection.
- The account wipe clears `revisions` before `reviews`, and clears `myReviews`.

`place.page.spec.ts` is the large rewrite: roughly 14 of its 25 tests pin dish-filter and `placeReviewKey` behaviour and are deleted rather than ported.

Two further test updates are specific, not incidental:

- `account.service.spec.ts:6` asserts the `USER_SUBS` array exactly. Adding `myReviews` breaks that assertion by design.
- `place.model.spec.ts:90` imports `dishReviewAverage` and `docToDishReview` alongside `dishFavoriteKey`; the import block splits, keeping the favorite key helper and dropping the two review helpers.

## 12. Implementation order

1. Write and commit this spec; delete the superseded spec.
2. Back up the live review documents to a new snapshot, then delete the two legacy composite-id documents.
3. Rules surgery, deployed and Playground-verified **before** any client change.
4. Model and `reviewAverages`.
5. `restaurant.service` write path, plus the diagnostics deletion.
6. `myReviews` pointer in `user-data.service`, then the `/my-reviews` page.
7. Place page tabs.
8. Owner dashboard panel and the review-report service.
9. Admin review reports.
10. `account.service` and `admin.service` wipe updates.
11. Tests throughout; the full suite green at each step.
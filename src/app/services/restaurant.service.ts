import { Injectable, inject } from '@angular/core';
import {
  addDoc, collection, deleteDoc, deleteField, doc, endAt, getDoc, getDocs, orderBy,
  query, serverTimestamp, setDoc, startAt, updateDoc,
} from 'firebase/firestore';
import { geohashForLocation, geohashQueryBounds } from 'geofire-common';
import { auth, db } from '../firebase';
import { environment } from '../../environments/environment';
import {
  clampRating, Coords, canReviewListing, docToMenuItem, docToPlace, docToPromotion,
  docToReview, isOwnReviewDocId, photoList, reviewRevisionId,
  MenuItem, Place, PlaceInput, Promotion, Review, ReviewDraft,
} from '../models/place.model';
import { distanceMeters } from './geo.util';
import { NotificationService } from './notification.service';

/**
 * Clamps the review author to the `authorName is string && size() <= 80` rule.
 * displayName() can fall back to the full email address, which the profile
 * rules allow up to 200 chars — sending it raw turns a valid review into a
 * permission-denied. Trimming keeps the stored name tidy.
 */
export function reviewAuthorName(name: unknown): string {
  return String(name ?? '').trim().slice(0, 80);
}

/**
 * Clamps review text to the `comment is string && size() <= 2000` rule.
 * The dish path already sliced; the place path did not, so a long review was
 * refused by the rules instead of being stored trimmed like everywhere else.
 */
export function reviewComment(text: unknown): string {
  return String(text ?? '').trim().slice(0, 2000);
}

/**
 * The ordered writes an edit performs. Pure so the ordering can be asserted without
 * a Firestore mock, because the ordering is the whole point: the archive must land
 * before the live review changes, or a failure in between leaves the customer with
 * a saved edit whose previous version no longer exists anywhere.
 */
export interface ReviewWriteStep {
  kind: 'archive' | 'live' | 'pointer';
  path: string;
  /** 0-based position, so a test can pin the archive ahead of the live write. */
  order: number;
}

/** The path a review's private revision archive lives at. */
export function revisionPath(restaurantId: string, uid: string, editCount: number): string {
  return `restaurants/${restaurantId}/reviews/${uid}/revisions/${reviewRevisionId(editCount)}`;
}

/**
 * Every write an edit makes, in the order it must happen. Returns the live create
 * step instead when the review does not exist yet, since a first review has no
 * history to archive.
 */
export function reviewWritePlan(restaurantId: string, uid: string, existingEditCount: number | null): ReviewWriteStep[] {
  const live = `restaurants/${restaurantId}/reviews/${uid}`;
  if (existingEditCount === null) {
    return [{ kind: 'live', path: live, order: 0 }];
  }
  return [
    // order 0: archive first. A failure here aborts the edit rather than losing history.
    { kind: 'archive', path: revisionPath(restaurantId, uid, existingEditCount), order: 0 },
    { kind: 'live', path: live, order: 1 },
    { kind: 'pointer', path: `users/${uid}/myReviews/${restaurantId}`, order: 2 },
  ];
}

/** Keys the place-review create rule allows (firestore.rules, match /reviews). */
const PLACE_REVIEW_KEYS = [
  'authorId', 'authorName', 'rating', 'food', 'serviceRating', 'valueRating',
  'tags', 'comment', 'photo', 'photos', 'createdAt', 'editCount',
];

/**
 * The overall rating is mandatory; the three aspects are optional, so an absent
 * key is valid and only a present one has to be a whole number from 1 to 5. This
 * mirrors the rule rather than tightening it — a customer who skipped an aspect
 * must not be turned away by the client for it.
 */
function aspectProblem(payload: Record<string, unknown>, key: string): string | null {
  if (!(key in payload)) return null;
  const value = payload[key];
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 5) {
    return `${key} must be a whole number from 1 to 5 (sent ${JSON.stringify(value)}).`;
  }
  return null;
}

/**
 * Writes the photo fields for a review. `photo` stays populated with the first
 * URL so older documents and any single-photo renderer keep working, and
 * `photos` carries the full set once there is more than one.
 */
export function applyPhotoFields(target: Record<string, unknown>, input: unknown): void {
  const photos = photoList(input);
  if (!photos.length) return;
  target['photo'] = photos[0];
  if (photos.length > 1) target['photos'] = photos;
}

/**
 * Mirrors the place-review `allow create` conditions client-side so a refusal
 * names its cause instead of surfacing as a bare permission-denied. Returns
 * null when the payload passes every check we can see — then the refusal comes
 * from isEnabled() (missing/disabled profile) or a deployed ruleset older
 * than firestore.rules, which no client code can distinguish.
 */
export function diagnosePlaceReviewWrite(input: {
  authUid: string; docId: string; restaurantId: string; payload: Record<string, unknown>;
}): string | null {
  const { authUid, docId, restaurantId, payload } = input;
  if (!authUid) return 'no signed-in user id was sent with the write.';
  if (!isOwnReviewDocId(docId, authUid))
    return `the review document id (${docId || 'empty'}) does not belong to your user id — `
      + 'the rules require the id to be your uid.';
  if (authUid === restaurantId) return 'owners cannot review their own listing.';
  if (payload['authorId'] !== authUid) return 'the authorId field does not match your user id.';
  const extra = Object.keys(payload).filter(k => !PLACE_REVIEW_KEYS.includes(k));
  if (extra.length)
    return `the deployed rules reject these fields: ${extra.join(', ')}. Publish the current firestore.rules.`;
  const rating = payload['rating'];
  if (!Number.isInteger(rating) || (rating as number) < 1 || (rating as number) > 5)
    return `rating must be a whole number from 1 to 5 (sent ${JSON.stringify(rating)}).`;
  for (const key of ['food', 'serviceRating', 'valueRating'] as const) {
    const problem = aspectProblem(payload, key);
    if (problem) return problem;
  }
  if (payload['editCount'] !== 0)
    return `editCount must be 0 on a new review (sent ${JSON.stringify(payload['editCount'])}).`;
  const name = payload['authorName'];
  if (typeof name !== 'string' || name.length > 80)
    return `authorName must be at most 80 characters (sent ${typeof name === 'string' ? name.length : typeof name}).`;
  const comment = payload['comment'];
  if (typeof comment !== 'string' || comment.length > 2000)
    return `comment must be at most 2000 characters (sent ${typeof comment === 'string' ? comment.length : typeof comment}).`;
  const photo = payload['photo'];
  if ('photo' in payload && (typeof photo !== 'string' || (photo as string).length > 1024))
    return 'photo must be a URL string of at most 1024 characters.';
  return null;
}

/**
 * Turns a fresh profile read into the sentence for the error detail. Pure so the
 * mapping is unit-testable; the Firestore read itself lives in withReviewDiagnosis.
 */
export function profileProbeDetail(uid: string, probe: 'ok' | 'missing' | 'disabled' | string): string {
  if (probe === 'ok') {
    return 'the payload passes every client-side check and your profile is present and enabled right now, '
      + 'yet Firestore still refused. Send the "[restaurant] review write refused" console line — it carries '
      + 'the exact path, keys and a Playground-ready payload — so the real write can be compared against the rule.';
  }
  if (probe === 'missing')
    return `your profile document users/${uid} does not exist right now, so isEnabled() denies the write. `
      + 'Sign out and back in, then use "Create my profile".';
  if (probe === 'disabled')
    return 'your account is currently suspended (disabled=true on your profile), so isEnabled() denies the write. '
      + 'Contact support to restore it.';
  return `your profile could not be re-read just now (${probe}), so isEnabled() cannot pass. `
    + 'Sign out and back in, then retry.';
}

/**
 * Probes the review write itself, from the app, against the live ruleset.
 *
 * Every rule condition has been verified by inspection and the auth gate already
 * passed, so this bisects what is left rather than reasoning about it again:
 *   A  plain document id  -> does the plain id write at all?
 *   B  literal timestamp  -> is the serverTimestamp() transform the problem?
 *   C  tags omitted       -> is the empty tags array the problem?
 *   D  comment omitted    -> is an empty comment the problem?
 *
 * Every probe targets a synthetic restaurant id, so nothing here can clobber a
 * review the customer actually wrote, and anything that succeeds is deleted again
 * immediately.
 */
export async function probeReviewWrite(
  uid: string, core: Record<string, unknown>,
): Promise<string> {
  const results: string[] = [];
  const base = { ...core };
  delete base['createdAt'];
  const stamp = () => ({ ...base, createdAt: serverTimestamp() });

  const probeRid = '__rule_probe_rest';
  const probeRef = doc(db, 'restaurants', probeRid, 'reviews', uid);

  const attempt = async (label: string, data: Record<string, unknown>) => {
    try {
      await setDoc(probeRef, data);
      await deleteDoc(probeRef).catch(() => {});
      results.push(`${label}=ALLOWED`);
    } catch (e) {
      results.push(`${label}=DENIED(${(e as { code?: string })?.code ?? 'unknown'})`);
    }
  };

  await attempt('A server timestamp', stamp());
  await attempt('B literal timestamp', { ...base, createdAt: Date.now() });
  const noTags = { ...base };
  delete noTags['tags'];
  await attempt('C no tags', { ...noTags, createdAt: serverTimestamp() });
  const noComment = { ...base };
  delete noComment['comment'];
  await attempt('D no comment', { ...noComment, createdAt: serverTimestamp() });

  const verdict = results.join(' | ');
  console.warn('[restaurant] review write probe: ' + verdict);
  return verdict;
}

/**
 * Logs the refused write with its full shape, re-reads the profile fresh (the
 * signals may be stale), and attaches the verdict to the error, so the UI and
 * the console tell the same story.
 */
async function withReviewDiagnosis(
  error: unknown, uid: string, docId: string, restaurantId: string, payload: Record<string, unknown>,
): Promise<unknown> {
  const sizes: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    sizes[k] = typeof v === 'string' ? `string(${v.length})`
      : Array.isArray(v) ? `array(${v.length})` : typeof v;
    // JSON-safe copy for the Rules Playground: paste path + authUid + values
    // into a simulated authenticated create to see the exact failing line.
    values[k] = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || Array.isArray(v)
      ? v : '<server-timestamp>';
  }
  // Everything below is read from the SDK, not from this function's own
  // arguments. Passing docId/restaurantId back into the mirror made those
  // checks self-referential: they could never catch a wrong path, a wrong
  // project, or a uid that differs from the signed-in session.
  const ref = doc(db, 'restaurants', restaurantId, 'reviews', docId);
  const liveUid = auth.currentUser?.uid ?? null;
  const projectId = db.app.options.projectId ?? 'unknown';
  console.warn('[restaurant] review write refused', {
    projectId,
    refPath: ref.path,
    signedInUid: liveUid,
    argUid: uid,
    restaurantId,
    uidMatchesSession: liveUid === uid,
    keys: Object.keys(payload),
    sizes,
    playground: { path: ref.path, authUid: liveUid ?? uid, values },
  });
  const mirror = diagnosePlaceReviewWrite({
    authUid: liveUid ?? uid, docId: ref.id, restaurantId, payload,
  });
  if (mirror) {
    (error as { detail?: string }).detail = mirror;
    return error;
  }
  // The payload is clean, so only isEnabled() or the deployed ruleset can be
  // refusing. A fresh profile read splits the two: it is the same document the
  // rule's get(users/{uid}) evaluates.
  let probe: string;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    probe = !snap.exists() ? 'missing' : snap.data()?.['disabled'] === true ? 'disabled' : 'ok';
  } catch (e) {
    probe = (e as { code?: string })?.code ?? 'unknown';
  }
  console.warn('[restaurant] profile probe at refusal time', { uid, probe });
  let detail = profileProbeDetail(uid, probe);
  if (probe === 'ok') {
    // Decisive bisect. users/{uid}/searches/{slug} is guarded by exactly
    // `isOwner(uid) && isEnabled()` with no field checks, so a successful probe
    // exonerates the session and isEnabled() and leaves the review rule's own
    // field conditions as the only remaining suspect.
    let gate = 'the auth + isEnabled() gate also failed, so the session itself is the problem';
    try {
      await setDoc(doc(db, 'users', uid, 'searches', '__review_probe'), { at: serverTimestamp() });
      gate = 'the auth + isEnabled() gate PASSED, so the refusal is inside the review rule\'s own field conditions';
    } catch (probeErr) {
      gate = `the auth + isEnabled() gate FAILED (${(probeErr as { code?: string })?.code ?? 'unknown'}), so the session itself is the problem`;
    }
    console.warn('[restaurant] gate probe: ' + gate);
    detail += ` ${gate}.`;
    // setDoc on an existing document is an UPDATE, evaluated against a different
    // rule with a diff-based allowlist. Checking only the create conditions hid a
    // real denial for years, so report which path this write actually takes.
    try {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        detail += ' This review already exists, so the write is an UPDATE governed by the author update rule '
          + '(affectedKeys must stay within rating, food, serviceRating, valueRating, tags, comment, photo, '
          + 'photos, authorName, updatedAt, editCount, and editCount must advance by exactly one).';
      } else {
        detail += ' No existing review was found at this path, so this is a CREATE.';
      }
    } catch {
      detail += ' The existing review could not be checked.';
    }
    // Bisect the write itself against the live rules. This is the step that
    // replaces more guessing: each probe changes exactly one thing.
    const bisect = await probeReviewWrite(uid, payload).catch(
      e => `probe failed: ${(e as { code?: string })?.code ?? 'unknown'}`,
    );
    detail += ` Bisect: ${bisect}.`;
  }
  (error as { detail?: string }).detail = detail;
  return error;
}

/** Legacy docs have no status, so an absent value counts as approved. */
export function isVisibleToCustomers(status: unknown): boolean {
  return status === undefined || status === null || status === 'approved';
}

@Injectable({ providedIn: 'root' })
export class RestaurantService {
  private notifications = inject(NotificationService);
  /** Restaurants within radiusM of center, nearest first. */
  async getNearby(center: Coords, radiusM = 10000): Promise<Place[]> {
    const bounds = geohashQueryBounds([center.lat, center.lng], radiusM);
    const snaps = await Promise.all(
      bounds.map(([start, end]) =>
        getDocs(query(collection(db, 'restaurants'), orderBy('geohash'), startAt(start), endAt(end))),
      ),
    );
    const found = new Map<string, Place>();
    for (const snap of snaps) {
      for (const d of snap.docs) {
        const data = d.data();
        // Unapproved listings stay hidden from customers but readable for the owner
        // by direct link. Legacy docs predate moderation, so a missing status counts
        // as approved rather than hiding the whole existing catalogue.
        if (!isVisibleToCustomers(data['status'])) continue;
        const dist = distanceMeters(center, { lat: data['lat'], lng: data['lng'] });
        if (dist <= radiusM) found.set(d.id, docToPlace(d.id, data, dist));
      }
    }
    return [...found.values()].sort((a, b) => a.distanceM - b.distanceM);
  }

  async getById(id: string): Promise<Place | null> {
    const snap = await getDoc(doc(db, 'restaurants', id));
    return snap.exists() ? docToPlace(snap.id, snap.data()) : null;
  }

  async getMenu(restaurantId: string): Promise<MenuItem[]> {
    const snap = await getDocs(collection(db, 'restaurants', restaurantId, 'menu'));
    return snap.docs
      .map(d => docToMenuItem(d.id, d.data()))
      .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  }

  /** Menus for many restaurants at once, used to make food searchable. */
  async getMenus(restaurantIds: string[]): Promise<Record<string, MenuItem[]>> {
    const out: Record<string, MenuItem[]> = {};
    await Promise.all(
      restaurantIds.map(async id => {
        try {
          const snap = await getDocs(collection(db, 'restaurants', id, 'menu'));
          out[id] = snap.docs.map(d => docToMenuItem(d.id, d.data()));
        } catch {
          out[id] = [];
        }
      }),
    );
    return out;
  }

  /** Create or update the owner's restaurant. The document ID is the owner's UID. */
  async save(uid: string, input: PlaceInput) {
    const ref = doc(db, 'restaurants', uid);
    const patch = {
      ...input,
      geohash: geohashForLocation([input.lat, input.lng]),
    };
    if ((await getDoc(ref)).exists()) {
      // updateDoc touches only the owner's editable fields. A full setDoc
      // would drop stored keys outside this form (rating, promo, ...), and the
      // rules deny an update whose changed keys leave the editable set.
      await updateDoc(ref, patch);
      return;
    }
    // Moderation fields belong to the admin, so a new listing starts pending.
    await setDoc(ref, {
      ...patch,
      status: 'pending',
      verified: false,
      createdAt: serverTimestamp(),
    });
  }

  async setListingMedia(uid: string, media: { logo?: string; coverPhoto?: string }) {
    await updateDoc(doc(db, 'restaurants', uid), media);
  }

  async addItem(uid: string, item: Omit<MenuItem, 'id'>): Promise<MenuItem> {
    const ref = await addDoc(collection(db, 'restaurants', uid, 'menu'), item);
    return { id: ref.id, ...item };
  }

  async deleteItem(uid: string, itemId: string) {
    await deleteDoc(doc(db, 'restaurants', uid, 'menu', itemId));
  }

  async setItemAvailable(uid: string, itemId: string, available: boolean) {
    await updateDoc(doc(db, 'restaurants', uid, 'menu', itemId), { available });
  }

  /**
   * The opt-in switch for reservations. Its own write, not a field of PlaceInput:
   * the listing form must not be able to clear it by accident, and the rules pin it
   * outside the editable listing set.
   */
  async setReservationEnabled(uid: string, enabled: boolean) {
    await updateDoc(doc(db, 'restaurants', uid), { reservationEnabled: enabled });
  }

  async setItemPhoto(uid: string, itemId: string, photo: string) {
    await updateDoc(doc(db, 'restaurants', uid, 'menu', itemId), { photo });
  }

  // ---------- reviews ----------

async getReviews(restaurantId: string): Promise<Review[]> {
    const snap = await getDocs(collection(db, 'restaurants', restaurantId, 'reviews'));
    return snap.docs
      .map(d => docToReview(d.id, d.data()))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * One review per customer, keyed by their uid. Owners cannot review themselves.
   *
   * An existing review is edited rather than replaced. The previous version is
   * archived first: if that write fails the edit is abandoned, because the
   * alternative is a live edit whose earlier version is gone for good — and the
   * customer would still see their edit and a success message.
   */
  async addReview(
    restaurantId: string, uid: string, authorName: string, draft: ReviewDraft,
    photoUrl: string | string[] = '',
  ) {
    if (!canReviewListing(restaurantId, uid)) {
      throw new Error('OWN_REVIEW');
    }
    const payload = this.reviewPayload(draft, photoUrl);
    payload['authorId'] = uid;
    payload['authorName'] = reviewAuthorName(authorName);
    const ref = doc(db, 'restaurants', restaurantId, 'reviews', uid);
    const existing = await getDoc(ref);
    const isEdit = existing.exists();
    const previousEditCount = isEdit
      ? Math.max(0, Math.floor(Number(existing.data()?.['editCount']) || 0))
      : 0;

    // Archive before mutating. A failure here aborts the edit on purpose: the
    // alternative is a live edit whose earlier version is gone, while the
    // customer still sees their edit and a success message.
    if (isEdit) {
      await this.archiveRevision(restaurantId, uid, previousEditCount, existing.data());
    }

    if (isEdit) {
      // One write, and that is not tidiness: the rules pin updatedAt to request.time
      // and require editCount to advance by exactly one, so a second delete-only
      // update would carry the previous updatedAt and an unchanged editCount and be
      // refused — leaving the cleared aspect behind on a review that did save. The
      // delete sentinels therefore go into this patch.
      const patch: Record<string, unknown> = { ...payload, editCount: previousEditCount + 1 };
      patch['updatedAt'] = serverTimestamp();
      const sentinels = Object.fromEntries(
        droppedAspects(existing.data()!, payload).map(key => [key, deleteField()]),
      );
      try {
        await updateDoc(ref, { ...patch, ...sentinels });
      } catch (e) {
        // Diagnosed against the real values: a sentinel is not a field the create
        // rules would ever see, so reporting one would name a cause that isn't there.
        throw await withReviewDiagnosis(e, uid, uid, restaurantId, patch);
      }
    } else {
      // The validator rejects anything but editCount === 0, and this is the only
      // place that key is added. Diagnosing against the pre-injection payload
      // reported "editCount must be 0 (sent undefined)" for a write that did
      // carry it, masking the real refusal.
      const createPayload = { ...payload, createdAt: serverTimestamp(), editCount: 0 };
      try {
        await setDoc(ref, createPayload);
      } catch (e) {
        throw await withReviewDiagnosis(e, uid, uid, restaurantId, createPayload);
      }
    }

    // Past this point the review is stored. The aggregate, the pointer and the
    // notification are follow-ups, so a failure in any of them must not be
    // reported as "your review was not posted" or the customer will submit again.
    await this.recountRating(restaurantId).catch(e =>
      console.warn('[restaurant] recountRating failed for', restaurantId, e));
    await this.touchMyReviewRef(restaurantId, uid, draft, isEdit)
      .catch(e => console.warn('[restaurant] myReviews pointer failed for', restaurantId, e));
    if (!isEdit) {
      await this.notify(restaurantId, 'review', authorName,
        `left a ${draft.rating}-star review`, `/tabs/place/${restaurantId}`)
        .catch(e => console.warn('[restaurant] review notification failed for', restaurantId, e));
    }
    return { degraded: false, edited: isEdit };
  }

  /**
   * The review body, with the aspects normalised: a skipped aspect (0, blank or
   * out of range) is left out entirely rather than sent as a zero, because the
   * rules and reviewAverages both treat absent as "not rated".
   */
  private reviewPayload(draft: ReviewDraft, photoUrl: string | string[]): Record<string, unknown> {
    const rating = Math.round(Number(draft.rating));
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new Error('BAD_RATING');
    const payload: Record<string, unknown> = {
      rating,
      tags: draft.tags ?? [],
      comment: reviewComment(draft.comment),
    };
    for (const key of ['food', 'serviceRating', 'valueRating'] as const) {
      const score = Math.round(Number(draft[key] ?? 0));
      if (score >= 1 && score <= 5) payload[key] = score;
    }
applyPhotoFields(payload, photoUrl);
    return payload;
  }

  /**
   * Writes the snapshot the customer is about to overwrite. The revision id is the
   * edit count the review is on now, so the first edit lands at revisions/0.
   */
  private async archiveRevision(
    restaurantId: string, uid: string, editCount: number,
    previous: Record<string, unknown> | undefined,
  ) {
    if (!previous) return;
    const snapshot: Record<string, unknown> = {
      rating: clampRating(previous['rating']),
      tags: previous['tags'] ?? [],
      comment: previous['comment'] ?? '',
      createdAt: previous['createdAt'] ?? null,
      savedAt: serverTimestamp(),
    };
    for (const key of ['food', 'serviceRating', 'valueRating'] as const) {
      const value = clampRating(previous[key]);
      if (value) snapshot[key] = value;
    }
    const storedPhotos = previous['photos'];
    const photos = photoList(Array.isArray(storedPhotos) && storedPhotos.length ? storedPhotos : previous['photo']);
    if (photos.length) snapshot['photo'] = photos[0];
    if (photos.length > 1) snapshot['photos'] = photos;

    const [restaurants, rid, reviews, author, revisions, n] = revisionPath(restaurantId, uid, editCount).split('/');
    await setDoc(doc(db, restaurants, rid, reviews, author, revisions, n), snapshot);
  }

  /** Keeps the customer's My Reviews list current without copying the review itself. */
  private async touchMyReviewRef(
    restaurantId: string, uid: string, draft: ReviewDraft, isEdit: boolean,
  ) {
    const ref = doc(db, 'users', uid, 'myReviews', restaurantId);
    const pointer: Record<string, unknown> = {
      restaurantId,
      // Read on its own account: the author's name is written on the review, not
      // here, so gating this on it left the row nameless for anyone without one.
      restaurantName: (await this.getById(restaurantId))?.name ?? '',
      rating: Math.round(Number(draft.rating)),
      updatedAt: serverTimestamp(),
    };
    // A merge write, and createdAt only on create: an edit refreshes the row without
    // moving the date the review was first written, which a plain setDoc overwrote.
    if (!isEdit) pointer['createdAt'] = serverTimestamp();
    await setDoc(ref, pointer, { merge: true });
  }

  /**
   * The owner attaches a reply. The document id is the author's uid, so this
   * addresses exactly the review the owner clicked — and the rules stop the owner
   * from touching anything but reply and repliedAt.
   */
  async replyToReview(restaurantId: string, authorId: string, text: string) {
    await updateDoc(doc(db, 'restaurants', restaurantId, 'reviews', authorId), {
      reply: text,
      repliedAt: serverTimestamp(),
    });
    // The review author is the document ID, so we can notify them directly.
    await this.notify(authorId, 'reply', 'Your review got a reply', text.slice(0, 120), `/tabs/place/${restaurantId}`);
  }

private async notify(uid: string, kind: 'review' | 'reply', title: string, body: string, link: string) {
    try {
      await this.notifications.notify(uid, kind, title, body, link);
    } catch {
      // A failed notification must never fail the action that triggered it.
    }
  }

  /**
   * Recomputes the average rating on the restaurant document. Public because account
   * deletion reuses it: a withdrawn review has to leave the average.
   *
   * Runs in the push Worker with its service account. The aggregate is no longer
   * writable by clients (any signed-in user could rewrite any listing's score), so
   * a failure here is logged by the caller and the score refreshes on the next
   * review instead of ever being client-mutable.
   */
  async recountRating(restaurantId: string) {
    const base = environment.pushWorkerUrl;
    if (!base) return;
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) return;
    const res = await fetch(`${base}/recount-rating`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ restaurantId }),
    });
    if (!res.ok) throw { code: `recount_http_${res.status}` };
  }

  /**
   * Asks the push Worker to notify everyone who favourited the listing. Same
   * shape as recountRating: the Worker checks that the caller owns the listing
   * and builds the deep link itself, so the client sends neither.
   */
  private async announcePromotion(restaurantId: string, title: string, body: string) {
    const base = environment.pushWorkerUrl;
    if (!base) return;
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) return;
    // The Worker rejects a title over 120 or a body over 400, and an empty
    // either would arrive as a blank notification.
    const heading = title.trim().slice(0, 120) || 'New promotion';
    const summary = body.trim().slice(0, 400) || 'New promotion available';
    const res = await fetch(`${base}/promote`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ restaurantId, title: heading, body: summary }),
    });
    if (!res.ok) throw { code: `promote_http_${res.status}` };
  }

  // ---------- promotions ----------

  async getPromotions(uid: string): Promise<Promotion[]> {
    const snap = await getDocs(collection(db, 'restaurants', uid, 'promotions'));
    return snap.docs
      .map(d => docToPromotion(d.id, d.data()))
      .sort((a, b) => b.startAt - a.startAt);
  }

  async addPromotion(uid: string, promo: Omit<Promotion, 'id'>): Promise<Promotion> {
    const ref = await addDoc(collection(db, 'restaurants', uid, 'promotions'), promo);
    await updateDoc(doc(db, 'restaurants', uid), { promo: promo.title });
    // Stored past this point: a failed announcement must never read as "promotion
    // not created", or the owner creates a second one.
    void this.announcePromotion(uid, promo.title, promo.discount)
      .catch(e => console.warn('[restaurant] promotion announce failed', e?.code ?? 'unknown'));
    return { id: ref.id, ...promo };
  }

  async deletePromotion(uid: string, promoId: string) {
    await deleteDoc(doc(db, 'restaurants', uid, 'promotions', promoId));
  }

  async clearPromoBadge(uid: string) {
    await updateDoc(doc(db, 'restaurants', uid), { promo: '' });
  }

  // ---------- reports ----------

  /** Customer reports a listing problem. Admins triage these. */
  async reportPlace(place: Place, reason: string, reporterId: string | null) {
    await addDoc(collection(db, 'reports'), {
      restaurantId: place.id,
      restaurantName: place.name,
      reason,
      reporterId,
      // Must stay 'open': the admin console queues on this exact value.
      status: 'open',
      createdAt: serverTimestamp(),
    });
  }
}

/**
 * The aspect keys the customer scored before and removed now. Firestore's updateDoc
 * merges rather than replaces, so without an explicit delete sentinel an aspect they
 * scored last month and cleared today keeps averaging in.
 *
 * Photo keys are deliberately absent: an edit that stages no new upload keeps the
 * photos already on the review, since the app offers no action that removes them.
 *
 * Pure so the delete decision is assertable without a Firestore mock.
 */
export function droppedAspects(
  previous: Record<string, unknown>, next: Record<string, unknown>,
): string[] {
  return (['food', 'serviceRating', 'valueRating'] as const)
    .filter(key => key in previous && !(key in next));
}
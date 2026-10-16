import { describe, expect, it } from 'vitest';
import {
  ASPECT_MIN_RATINGS, aspectIsPublic, canCancelReservation, canReviewListing, clampPartySize,
  DEFAULT_SLOT_MINUTES, dishFavoriteKey, docToMyReservationRef, docToMyReviewRef, docToPlace,
  docToReservation, docToReview, docToReviewReport, docToReviewRevision, isOwnReviewDocId,
  MAX_PARTY_SIZE, MAX_REVIEW_PHOTOS, MAX_SLOT_MINUTES, photoList, RESERVATION_WINDOW_DAYS,
  ReservationProblemInput, reservationDocId, reservationProblem, reservationSlotEnd,
  reservationSlotLabel, reservationSlotStart, reservationStatusLabel, reviewAverages, reviewPhotos,
  reviewReportId, reviewRevisionId, reviewTagIcon, splitList, Review,
} from './place.model';

const review = (over: Partial<Review> = {}): Review => ({
  id: 'r1', authorId: 'u1', authorName: 'Ann', rating: 5, tags: [], comment: '',
  createdAt: 1, ...over,
});

describe('reviewAverages', () => {
  it('reports zero for no reviews rather than dividing by zero', () => {
    expect(reviewAverages([])).toMatchObject({
      overall: 0, overallCount: 0, count: 0,
      food: 0, foodCount: 0, service: 0, serviceCount: 0, value: 0, valueCount: 0,
    });
  });

  it('averages the overall rating to one decimal', () => {
    expect(reviewAverages([review({ rating: 5 }), review({ rating: 4 })])).toMatchObject({
      overall: 4.5, overallCount: 2, count: 2,
    });
  });

  it('ignores reviews with no usable overall rating', () => {
    expect(reviewAverages([review({ rating: 0 }), review({ rating: 4 })]))
      .toMatchObject({ overall: 4, overallCount: 1, count: 1 });
  });

  // The core of the optional-aspect change: an aspect nobody rated must not be
  // counted as a zero, which would drag the average down and invent a score.
  it('averages each aspect over only the reviews that carry it', () => {
    const a = reviewAverages([
      review({ id: 'a', rating: 5, food: 5 }),
      review({ id: 'b', rating: 4, food: 4 }),
      review({ id: 'c', rating: 3 }),
    ]);
    expect(a.food).toBe(4.5);
    expect(a.foodCount).toBe(2);
    // The overall saw all three, the aspect only two.
    expect(a.count).toBe(3);
  });

  it('leaves an aspect at zero when nobody rated it', () => {
    const a = reviewAverages([review({ rating: 5 })]);
    expect(a.service).toBe(0);
    expect(a.serviceCount).toBe(0);
    expect(a.value).toBe(0);
    expect(a.valueCount).toBe(0);
  });

  it('treats an aspect score of zero as absent rather than a score', () => {
    const a = reviewAverages([review({ rating: 5, food: 0 })]);
    expect(a.food).toBe(0);
    expect(a.foodCount).toBe(0);
  });

  it('maps serviceRating and valueRating onto the service and value rows', () => {
    const a = reviewAverages([
      review({ rating: 5, serviceRating: 2, valueRating: 4 }),
      review({ rating: 5, serviceRating: 4, valueRating: 2 }),
    ]);
    expect(a.service).toBe(3);
    expect(a.serviceCount).toBe(2);
    expect(a.value).toBe(3);
    expect(a.valueCount).toBe(2);
  });

  it('rounds to one decimal so a long tail does not render as noise', () => {
    const a = reviewAverages([
      review({ id: 'a', rating: 5 }), review({ id: 'b', rating: 4 }),
      review({ id: 'c', rating: 4 }),
    ]);
    expect(a.overall).toBe(4.3);
  });
});

describe('aspectIsPublic', () => {
  it('hides an aspect with too few ratings to mean anything', () => {
    expect(aspectIsPublic(0)).toBe(false);
    expect(aspectIsPublic(ASPECT_MIN_RATINGS - 1)).toBe(false);
  });

  it('shows an aspect once it reaches the floor', () => {
    expect(aspectIsPublic(ASPECT_MIN_RATINGS)).toBe(true);
    expect(aspectIsPublic(40)).toBe(true);
  });
});

describe('docToReview', () => {
  it('leaves an unrated aspect undefined instead of defaulting it to the overall rating', () => {
    // The bug this pins: defaulting an aspect to `rating` would invent a score the
    // customer never gave and pull the aspect average toward the overall one.
    const r = docToReview('r1', { rating: 5 });
    expect(r.food).toBeUndefined();
    expect(r.serviceRating).toBeUndefined();
    expect(r.valueRating).toBeUndefined();
    expect(r.rating).toBe(5);
  });

  it('keeps only the aspects the customer actually scored', () => {
    const r = docToReview('r1', { rating: 4, food: 2, serviceRating: 0 });
    expect(r.food).toBe(2);
    expect(r.serviceRating).toBeUndefined();
    expect(r.valueRating).toBeUndefined();
  });

  it('still reads the legacy keyword field names', () => {
    const r = docToReview('r1', { rating: 3, service: 5, value: 1 });
    expect(r.serviceRating).toBe(5);
    expect(r.valueRating).toBe(1);
  });

  it('reads the edit count and the edit timestamp', () => {
    const r = docToReview('r1', { rating: 5, editCount: 2, updatedAt: { toMillis: () => 1234 } });
    expect(r.editCount).toBe(2);
    expect(r.updatedAt).toBe(1234);
  });

  it('defaults the edit count to zero for a review that was never edited', () => {
    expect(docToReview('r1', { rating: 5 }).editCount).toBe(0);
  });

  it('has no dish fields any more', () => {
    // Per-dish reviews are gone; a legacy doc carrying these is simply ignored.
    const r = docToReview('r1', { rating: 5, dishId: 'd1', dishName: 'Adobo' });
    expect('dishId' in r).toBe(false);
    expect('dishName' in r).toBe(false);
  });
});

describe('reviewRevisionId', () => {
  it('names the archive entry after the edit count it was taken at', () => {
    expect(reviewRevisionId(0)).toBe('0');
    expect(reviewRevisionId(3)).toBe('3');
  });

  it('clamps a hostile value to zero rather than building a bad path', () => {
    expect(reviewRevisionId(-1)).toBe('0');
    expect(reviewRevisionId(Number.NaN)).toBe('0');
    expect(reviewRevisionId(2.7)).toBe('2');
  });
});

describe('reviewReportId', () => {
  it('scopes one report per restaurant per review', () => {
    expect(reviewReportId('r1', 'u1')).toBe('r1_u1');
    expect(reviewReportId('r1', 'u1')).not.toBe(reviewReportId('r1', 'u2'));
    expect(reviewReportId('r1', 'u1')).not.toBe(reviewReportId('r2', 'u1'));
  });
});

describe('docToReviewRevision', () => {
  it('reads an archived snapshot', () => {
    const rev = docToReviewRevision('0', {
      rating: 2, food: 1, comment: 'was harsh', createdAt: { toMillis: () => 10 },
      savedAt: { toMillis: () => 20 },
    });
    expect(rev).toMatchObject({ id: '0', rating: 2, food: 1, comment: 'was harsh', savedAt: 20 });
    expect(rev.serviceRating).toBeUndefined();
  });
});

describe('docToMyReviewRef', () => {
  it('falls back to createdAt so a never-edited review still has a sort time', () => {
    const ref = docToMyReviewRef('r1', { restaurantName: 'Adobo', rating: 4, createdAt: { toMillis: () => 7 } });
    expect(ref).toMatchObject({ restaurantId: 'r1', restaurantName: 'Adobo', rating: 4 });
    expect(ref.updatedAt).toBe(7);
  });
});

describe('docToReviewReport', () => {
  it('treats any status other than resolved as open, so nothing is silently dropped', () => {
    expect(docToReviewReport('r1_u1', { status: 'resolved' }).status).toBe('resolved');
    expect(docToReviewReport('r1_u1', {}).status).toBe('open');
  });
});

describe('review photos', () => {
  it('reads a photo list into both photos and the legacy photo field', () => {
    const r = docToReview('r1', { rating: 5, photos: ['a.jpg', 'b.jpg'] });
    expect(r.photos).toEqual(['a.jpg', 'b.jpg']);
    expect(r.photo).toBe('a.jpg');
  });

  it('lifts a single legacy photo string into the list', () => {
    expect(docToReview('r2', { rating: 5, photo: 'old.jpg' }).photos).toEqual(['old.jpg']);
  });

  it('returns nothing for a review with no photos', () => {
    expect(reviewPhotos(docToReview('r3', { rating: 3 }))).toEqual([]);
    expect(reviewPhotos(null)).toEqual([]);
  });

  it('clamps the list to the cap the rules enforce', () => {
    const many = Array.from({ length: MAX_REVIEW_PHOTOS + 4 }, (_, i) => `${i}.jpg`);
    expect(photoList(many)).toHaveLength(MAX_REVIEW_PHOTOS);
  });

  it('drops blanks and non-strings so a tampered payload cannot store them', () => {
    expect(photoList(['a.jpg', '', '   ', 42, null, 'b.jpg'])).toEqual(['a.jpg', 'b.jpg']);
  });

  it('clamps an over-long URL to the 1024 characters the rules allow', () => {
    expect(photoList(['x'.repeat(2000)])[0]).toHaveLength(1024);
  });

  it('prefers photos over the legacy field when both are present', () => {
    expect(reviewPhotos({ photo: 'old.jpg', photos: ['new.jpg'] })).toEqual(['new.jpg']);
  });
});

describe('isOwnReviewDocId', () => {
  it('accepts the author own review id', () => {
    expect(isOwnReviewDocId('u1', 'u1')).toBe(true);
  });

  it('rejects another customers review, matching the equality check in the rules', () => {
    expect(isOwnReviewDocId('u2', 'u1')).toBe(false);
  });

  it('rejects the old composite ids, which the rules no longer authorise', () => {
    expect(isOwnReviewDocId('u1~adobo', 'u1')).toBe(false);
  });

  it('rejects empty input rather than treating it as a match', () => {
    expect(isOwnReviewDocId('', 'u1')).toBe(false);
    expect(isOwnReviewDocId('u1', '')).toBe(false);
  });
});

describe('canReviewListing', () => {
  it('allows a different customer to review a restaurant', () => {
    expect(canReviewListing('restaurant-1', 'customer-2')).toBe(true);
  });

  it('blocks an owner from reviewing their own restaurant', () => {
    expect(canReviewListing('owner-1', 'owner-1')).toBe(false);
  });

  it('requires both a restaurant and a signed-in reviewer', () => {
    expect(canReviewListing('', 'customer-2')).toBe(false);
    expect(canReviewListing('restaurant-1', '')).toBe(false);
    expect(canReviewListing(null, 'customer-2')).toBe(false);
    expect(canReviewListing('restaurant-1', null)).toBe(false);
  });
});

describe('reviewTagIcon', () => {
  it('maps a tag to its icon and falls back for an unknown one', () => {
    expect(reviewTagIcon('Affordable')).toBe('thumbs-up-outline');
    expect(reviewTagIcon('Unknown tag')).toBe('pricetag-outline');
  });
});

describe('splitList', () => {
  it('splits comma-separated add-ons and allergens', () => {
    expect(splitList('Extra cheese,  Bacon\nEgg ,, ')).toEqual(['Extra cheese', 'Bacon', 'Egg']);
    expect(splitList('')).toEqual([]);
  });
});

describe('dishFavoriteKey', () => {
  it('scopes a saved dish to its restaurant', () => {
    // Dish saving survives the review rewrite; only reviews were removed.
    expect(dishFavoriteKey('r1', 'm1')).toBe('r1_m1');
    expect(dishFavoriteKey('r1', 'm1')).not.toBe(dishFavoriteKey('r2', 'm1'));
  });
});

describe('docToPlace openNow', () => {
  const now = new Date(2026, 9, 4, 12, 0);
  const hours = [{ startDay: 0, endDay: 0, opensAt: '09:00', closesAt: '17:00' }];

  it('follows the weekly hours while no manual close is set', () => {
    expect(docToPlace('r1', { hours, openNow: false }, 0, now).openNow).toBe(true);
  });

  it('reports closed while a manual close is still in the future', () => {
    const doc = { hours, manuallyClosedUntil: { toDate: () => new Date(now.getTime() + 3_600_000) } };
    expect(docToPlace('r1', doc, 0, now).openNow).toBe(false);
  });

  it('goes back to the weekly hours once the manual close has expired', () => {
    const doc = { hours, manuallyClosedUntil: { toDate: () => new Date(now.getTime() - 3_600_000) } };
    expect(docToPlace('r1', doc, 0, now).openNow).toBe(true);
  });
});

describe('docToPlace reservationEnabled', () => {
  it('reads only a real true, so a tampered string cannot turn the feature on', () => {
    expect(docToPlace('r1', { reservationEnabled: true }).reservationEnabled).toBe(true);
    expect(docToPlace('r1', { reservationEnabled: 'yes' }).reservationEnabled).toBe(false);
  });

  it('treats an absent flag as off, so no existing listing shows a Reserve button', () => {
    expect(docToPlace('r1', {}).reservationEnabled).toBe(false);
  });
});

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

  it('takes the restaurant from the path it was read from', () => {
    expect(docToReservation('res1', {}, 'r9').restaurantId).toBe('r9');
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
    const ref = docToMyReservationRef('u1_1000', {
      restaurantId: 'r1', restaurantName: "Juan's Burger", partySize: 2,
      slotStart: 1_000, slotEnd: 541_000, status: 'approved', createdAt: 500,
    });
    expect(ref).toEqual({
      // The id names the customer and the slot, so the restaurant comes from the
      // document: reading it from the id would point the cancel at a path that
      // does not exist. The id itself is carried as read, never rebuilt.
      id: 'u1_1000',
      restaurantId: 'r1', restaurantName: "Juan's Burger", partySize: 2,
      slotStart: 1_000, slotEnd: 541_000, status: 'approved', createdAt: 500, updatedAt: 500,
    });
  });
});

describe('shared reservation labels', () => {
  it('names every status the same way on both sides of a booking', () => {
    expect([
      reservationStatusLabel('pending'), reservationStatusLabel('approved'),
      reservationStatusLabel('declined'), reservationStatusLabel('cancelled'),
      reservationStatusLabel('completed'),
    ]).toEqual([
      'Awaiting confirmation', 'Confirmed', 'Declined', 'Cancelled', 'Completed',
    ]);
  });

  it('treats only live bookings as cancellable', () => {
    expect(canCancelReservation({ status: 'pending' })).toBe(true);
    expect(canCancelReservation({ status: 'approved' })).toBe(true);
    expect(canCancelReservation({ status: 'declined' })).toBe(false);
    expect(canCancelReservation({ status: 'cancelled' })).toBe(false);
    expect(canCancelReservation({ status: 'completed' })).toBe(false);
  });

  it('labels a slot with its time and party size', () => {
    expect(reservationSlotLabel({ slotStart: 1_000, partySize: 2 })).toContain('2 guests');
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

  it('agrees with the exported bounds the rules pin', () => {
    expect([MAX_PARTY_SIZE, clampPartySize(MAX_PARTY_SIZE + 1)]).toEqual([20, 20]);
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

  it('rejects an impossible month or day rather than rolling into the next one', () => {
    expect(reservationSlotStart('2026-13-01', '18:30')).toBeNull();
    expect(reservationSlotStart('2026-10-32', '18:30')).toBeNull();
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

  it('skips the closed-day check when the owner never set hours', () => {
    expect(ok({ hours: [], date: '2026-10-18' })).toBeNull();
  });

  it('refuses an unparseable date or time before anything else', () => {
    expect(ok({ date: '18/10/2026' })).toBe('Pick a date and a time.');
    expect(ok({ time: '' })).toBe('Pick a date and a time.');
  });
});
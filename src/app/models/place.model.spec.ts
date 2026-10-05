import { describe, expect, it } from 'vitest';
import {
  ASPECT_MIN_RATINGS, aspectIsPublic, canReviewListing, dishFavoriteKey, docToMyReviewRef,
  docToReview, docToReviewReport, docToReviewRevision, isOwnReviewDocId, MAX_REVIEW_PHOTOS,
  photoList, reviewAverages, reviewPhotos, reviewReportId, reviewRevisionId, reviewTagIcon,
  splitList, Review,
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
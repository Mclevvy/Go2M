import { Injectable } from '@angular/core';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import {
  docToReviewReport, reviewReportId, Review, ReviewReport, ReviewReportReason,
} from '../models/place.model';

/**
 * Reports filed by a restaurant owner about a customer's review.
 *
 * Deliberately separate from the listing reports in RestaurantService: a listing
 * report is filed by a customer against a restaurant, this one by the restaurant
 * against a review, and the two have opposite authors and opposite trust.
 *
 * Filing changes nothing about the review's visibility. A report opens an admin
 * queue entry; only an admin may remove a review. Were this a client-written
 * "hidden" flag, the owner could decide whether a customer's review was seen,
 * which is the one power the review model withholds from owners.
 */
@Injectable({ providedIn: 'root' })
export class ReviewReportService {
  /**
   * Files the owner's report against one review. The document id is derived from
   * the restaurant and the review, so a second attempt overwrites the first rather
   * than adding another queue entry for the same review.
   *
   * Returns the report so the dashboard can show the reported state immediately.
   */
  async file(
    restaurant: { id: string; name: string },
    review: Review,
    reason: ReviewReportReason | string,
    detail = '',
    restaurantName?: string,
  ): Promise<ReviewReport> {
    const cleanReason = String(reason ?? '').slice(0, 400);
    const cleanDetail = String(detail ?? '').slice(0, 1000);
    const name = (restaurantName ?? restaurant.name ?? '').slice(0, 120);
    const payload: Record<string, unknown> = {
      restaurantId: restaurant.id,
      restaurantName: name,
      reviewId: review.authorId || review.id,
      authorId: review.authorId,
      authorName: review.authorName || 'Customer',
      reason: cleanReason,
      detail: cleanDetail,
      // Must stay 'open': the admin console queues on this exact value.
      status: 'open',
      createdAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'reviewReports', reviewReportId(restaurant.id, review.authorId || review.id)), payload);
    return docToReviewReport(reviewReportId(restaurant.id, review.authorId || review.id), {
      ...payload,
      createdAt: Date.now(),
    });
  }
}


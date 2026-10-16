import { Injectable, inject } from '@angular/core';
import {
  collection, deleteDoc, doc, getDocs, query, where, writeBatch,
  type DocumentData, type QuerySnapshot,
} from 'firebase/firestore';
import { deleteUser, type User } from 'firebase/auth';
import { db } from '../firebase';
import { MyReservationRef, docToMyReservationRef } from '../models/place.model';
import { AuthService } from './auth.service';
import { PhotoService } from './photo.service';
import { RestaurantService } from './restaurant.service';

/** Personal data kept under users/{uid}. */
export const USER_SUBS = ['favorites', 'dishFavorites', 'history', 'searches', 'myReviews', 'myReservations', 'notifications'] as const;

/**
 * Everything an owner owns under restaurants/{uid}. The daily rollup is listed as
 * `statsDays` because the nested `stats/days` shape has an odd number of path
 * segments: doc() rejected it, so those documents never existed to be cleaned up.
 */
export const RESTAURANT_SUBS = ['menu', 'reviews', 'reservations', 'promotions', 'statsDays', 'stats/saves'] as const;

/** Firestore commits at most 500 writes per batch. */
export function chunk<T>(items: T[], size = 400): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * The paths one customer's review has to be removed from, in the only order that works:
 * the private revisions archive first, then the review itself. Firestore has no
 * cascade, so the other order leaves the archive behind as orphans that only an admin
 * can read. Pure so the ordering can be asserted without a Firestore mock, the same
 * reason reviewWritePlan is exported.
 */
export function reviewDeletePaths(restaurantId: string, uid: string): [string, string] {
  const review = `restaurants/${restaurantId}/reviews/${uid}`;
  return [`${review}/revisions`, review];
}

/**
 * The paths one reservation has to be removed from, the restaurant copy first: a
 * half-finished purge must never leave a live reservation whose owner copy is gone,
 * which is also the order the rules now demand before a pointer may be deleted.
 * The id is the pointer's own document id, so a pointer whose slotStart disagrees
 * with it still purges the document that actually exists.
 */
export function reservationDeletePaths(uid: string, refs: MyReservationRef[]): [string, string][] {
  return refs.map(ref => [
    `restaurants/${ref.restaurantId}/reservations/${ref.id}`,
    `users/${uid}/myReservations/${ref.id}`,
  ]);
}

/**
 * Data control for the privacy section.
 *
 * Everything is deleted explicitly because Firestore has no cascade: dropping
 * users/{uid} would leave favourites and history behind forever.
 */
@Injectable({ providedIn: 'root' })
export class AccountService {
  private authService = inject(AuthService);
  private photos = inject(PhotoService);
  private restaurants = inject(RestaurantService);

  async usage() {
    const uid = this.authService.user()?.uid;
    if (!uid) return null;
    const counts: Record<string, number> = {};
    for (const name of USER_SUBS) {
      try {
        const snap = await getDocs(collection(db, 'users', uid, name));
        counts[name] = snap.size;
      } catch {
        counts[name] = 0;
      }
    }
    return counts;
  }

  /** Removes saved places, history, searches and notifications, keeping the account. */
  async clearUserData() {
    const uid = this.authService.user()?.uid;
    if (!uid) throw new Error('Not signed in.');
    // The rules refuse to delete a pointer while its restaurant copy still exists, so
    // the dual write is withdrawn first, exactly as deleteAccount does it: otherwise
    // the myReservations batch is rejected and every collection after it - the
    // notification box included - survives a "clear all data" that looked successful.
    await this.withdrawCustomerReservations(uid);
    for (const name of USER_SUBS) {
      await this.wipeDocs(await getDocs(collection(db, 'users', uid, name)));
    }
  }

  /**
   * Irreversible. Requires the caller to have re-authenticated the user first.
   */
  async deleteAccount(user: User) {
    const uid = user.uid;
    const role = this.authService.role();

    if (role === 'restaurant') {
      // A review carries a private revisions/{editCount} subcollection. Firestore has
      // no cascade, so those must go before their parent review or they survive the
      // deletion as orphans that only an admin can still read.
      try {
        const reviews = await getDocs(collection(db, 'restaurants', uid, 'reviews'));
        for (const review of reviews.docs) {
          try {
            await this.wipeDocs(
              await getDocs(collection(db, 'restaurants', uid, 'reviews', review.id, 'revisions')),
            );
          } catch (e) {
            console.warn(`[account] could not clear revisions for review ${review.id}`, e);
          }
        }
      } catch (e) {
        console.warn(`[account] could not list restaurants/${uid}/reviews`, e);
      }
      // Reports this owner filed against customers' reviews. Only their own: the
      // rules let nobody but an admin touch this collection, so the wipe has to
      // select by restaurantId and tolerate the refusals.
      try {
        const filed = await getDocs(query(collection(db, 'reviewReports'), where('restaurantId', '==', uid)));
        await this.wipeDocs(filed);
      } catch (e) {
        console.warn(`[account] could not clear ${uid}'s review reports`, e);
      }
      for (const sub of RESTAURANT_SUBS) {
        try {
          await this.wipeDocs(await getDocs(collection(db, 'restaurants', uid, ...sub.split('/'))));
        } catch (e) {
          // Keep going: one blocked subcollection must not strand the rest.
          console.warn(`[account] could not clear restaurants/${uid}/${sub}`, e);
        }
      }
      try {
        await deleteDoc(doc(db, 'restaurants', uid));
      } catch (e) {
        // The auth user is deleted below regardless; flag the orphan so it can be swept later.
        console.warn(`[account] could not delete restaurants/${uid} document`, e);
      }
    } else {
      // A customer's reviews live under each restaurant, not under their own uid, and
      // `reviews` is world-readable, so anything left behind outlives the account with
      // the text, the photo URLs and the edit archive still public. myReviews is the
      // index of them and clearUserData() below deletes it, hence this runs first.
      await this.withdrawCustomerReviews(uid);
      // Same for reservations: the contact details and the note live on the
      // restaurant's copy, so leaving that behind would outlive the person who gave
      // them. myReservations is the index of them and clearUserData() below deletes
      // it, hence this runs first.
      await this.withdrawCustomerReservations(uid);
    }

    // Every role stores a photo under restaurants/{uid}/profile (customers use it for
    // their avatar), so this must run outside the restaurant branch or a deleted
    // customer's picture stays publicly reachable.
    try {
      if (role === 'restaurant') {
        await this.photos.deleteRestaurantPhotos(uid);
      } else {
        await this.photos.deleteAvatar(uid);
      }
    } catch (e) {
      // Firestore is already gone; Storage cleanup is best-effort.
      console.warn(`[account] could not clear storage for ${uid}`, e);
    }

    await this.clearUserData();
    await deleteDoc(doc(db, 'users', uid));
    await deleteUser(user);
  }

  /**
   * Withdraws every review this customer wrote and re-averages each restaurant they
   * reviewed, so no rating survives for a review that no longer exists.
   *
   * Every step is isolated on purpose. An account must always be deletable: one
   * refused document cannot be allowed to strand the rest of the cleanup or leave
   * deleteUser() uncalled, so each review carries its own try/catch and the photos are
   * best-effort after the loop.
   */
  private async withdrawCustomerReviews(uid: string) {
    let pointers: QuerySnapshot<DocumentData>;
    try {
      pointers = await getDocs(collection(db, 'users', uid, 'myReviews'));
    } catch (e) {
      console.warn(`[account] could not list users/${uid}/myReviews`, e);
      return;
    }
    for (const pointer of pointers.docs) {
      // The pointer's document id IS the restaurantId; the rules pin it to the path.
      const [revisionsPath, reviewPath] = reviewDeletePaths(pointer.id, uid);
      try {
        await this.wipeDocs(await getDocs(collection(db, revisionsPath)));
        await deleteDoc(doc(db, reviewPath));
        await this.restaurants.recountRating(pointer.id);
      } catch (e) {
        console.warn(`[account] could not withdraw ${reviewPath}`, e);
      }
    }
    // The prefix is per customer, not per review, so one call covers every review —
    // including one whose pointer was already gone.
    try {
      await this.photos.deleteReviewPhotos(uid);
    } catch (e) {
      console.warn(`[account] could not clear review photos for ${uid}`, e);
    }
  }

  /**
   * Withdraws every reservation this customer made, from both sides of the dual write,
   * so no contact detail or note survives the account that gave it.
   *
   * Isolated per reservation like withdrawCustomerReviews: one refused document must
   * not strand the rest, because the account has to stay deletable either way.
   */
  private async withdrawCustomerReservations(uid: string) {
    let pointers: QuerySnapshot<DocumentData>;
    try {
      pointers = await getDocs(collection(db, 'users', uid, 'myReservations'));
    } catch (e) {
      console.warn(`[account] could not list users/${uid}/myReservations`, e);
      return;
    }
    const refs = pointers.docs.map(d => docToMyReservationRef(d.id, d.data()));
    for (const [reservation, pointer] of reservationDeletePaths(uid, refs)) {
      try {
        await deleteDoc(doc(db, reservation));
        await deleteDoc(doc(db, pointer));
      } catch (e) {
        console.warn(`[account] could not withdraw ${reservation}`, e);
      }
    }
  }

  /** Deletes documents in 400-write batches so large histories cannot fail the commit. */
  private async wipeDocs(snap: QuerySnapshot<DocumentData>) {
    for (const group of chunk(snap.docs)) {
      const batch = writeBatch(db);
      group.forEach(d => batch.delete(d.ref));
      await batch.commit();
    }
  }
}

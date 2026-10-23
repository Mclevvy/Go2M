import { Injectable, effect, inject, signal } from '@angular/core';
import {
  collection, deleteDoc, doc, getDoc, getDocs, limit, orderBy, query,
  serverTimestamp, setDoc, updateDoc, writeBatch,
} from 'firebase/firestore';
import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import {
  DEFAULT_PREFERENCES, DishFavorite, dishFavoriteKey, docToMyReservationRef, docToMyReviewRef,
  MyReservationRef, MyReviewRef,
  Place, UserPreferences,
} from '../models/place.model';
import { isManualCloseActive, isOpenAt, normalizeOpeningHours } from '../models/hours.util';
import { AuthService } from './auth.service';
import { AnalyticsService } from './analytics.service';

const HISTORY_LIMIT = 30;
const SEARCH_LIMIT = 12;

/** Favorites, recently viewed, recent searches, saved preferences and own reviews. */
@Injectable({ providedIn: 'root' })
export class UserDataService {
  readonly favorites = signal<Place[]>([]);
  readonly dishFavorites = signal<DishFavorite[]>([]);
  /** Pointers to reviews this account wrote, newest first. */
  readonly myReviews = signal<MyReviewRef[]>([]);
  /** Pointers to reservations this account requested, earliest slot first. */
  readonly myReservations = signal<MyReservationRef[]>([]);
  readonly recentlyViewed = signal<Place[]>([]);
  readonly searches = signal<string[]>([]);
  readonly preferences = signal<UserPreferences>(DEFAULT_PREFERENCES);
  readonly photoURL = signal('');
  readonly error = signal('');
  readonly ready = signal(false);

  private auth = inject(AuthService);
  private analytics = inject(AnalyticsService);
  /** Last uid whose data this service holds; a change means the old data is not ours. */
  private sessionUid: string | null = null;

  constructor() {
    // Sign-out/account-switch must not leave the previous person's saved places,
    // history or preferences in memory for the next account on a shared device.
    effect(() => {
      const uid = this.auth.user()?.uid ?? null;
      if (uid === this.sessionUid) return;
      this.sessionUid = uid;
      this.reset();
    });
  }

  private get uid(): string | null {
    return this.auth.user()?.uid ?? null;
  }

  async load() {
    const uid = this.uid;
    if (!uid) {
      this.reset();
      this.ready.set(true);
      return;
    }

    // Run all sub-collection loads in parallel but independently so that one
    // denied collection never wipes the others. The user profile (getDoc) is
    // the only fetch that can legitimately fail for a brand-new account that
    // hasn't finished registration — we swallow that silently too.
    const [favsResult, dishesResult, viewsResult, termsResult, reviewsResult, reservationsResult, profileResult] =
      await Promise.allSettled([
        getDocs(query(collection(db, 'users', uid, 'favorites'),    orderBy('savedAt',  'desc'), limit(50))),
        getDocs(query(collection(db, 'users', uid, 'dishFavorites'), orderBy('savedAt',  'desc'), limit(50))),
        getDocs(query(collection(db, 'users', uid, 'history'),       orderBy('viewedAt', 'desc'), limit(HISTORY_LIMIT))),
        getDocs(query(collection(db, 'users', uid, 'searches'),      orderBy('at',       'desc'), limit(SEARCH_LIMIT))),
        getDocs(collection(db, 'users', uid, 'myReviews')),
        getDocs(collection(db, 'users', uid, 'myReservations')),
        getDoc(doc(db, 'users', uid)),
      ]);

    let anyError = false;

    if (favsResult.status === 'fulfilled') {
      this.favorites.set(favsResult.value.docs.map(d => snapshotToPlace(d.id, d.data())));
    } else {
      console.warn('[user-data] favorites load failed', favsResult.reason);
      anyError = true;
    }

    if (dishesResult.status === 'fulfilled') {
      this.dishFavorites.set(dishesResult.value.docs.map(d => snapshotToDish(d.id, d.data())));
    } else {
      console.warn('[user-data] dishFavorites load failed', dishesResult.reason);
      anyError = true;
    }

    if (viewsResult.status === 'fulfilled') {
      this.recentlyViewed.set(viewsResult.value.docs.map(d => snapshotToPlace(d.id, d.data())));
    } else {
      console.warn('[user-data] history load failed', viewsResult.reason);
    }

    if (termsResult.status === 'fulfilled') {
      this.searches.set(termsResult.value.docs.map(d => d.data()['term'] ?? '').filter(Boolean));
    } else {
      console.warn('[user-data] searches load failed', termsResult.reason);
    }

    if (reviewsResult.status === 'fulfilled') {
      // Sorted here rather than in the query: My Reviews is a small personal list,
      // and a composite index on updatedAt would be one more thing to deploy.
      this.myReviews.set(
        reviewsResult.value.docs
          .map(d => docToMyReviewRef(d.id, d.data()))
          .sort((a, b) => b.updatedAt - a.updatedAt),
      );
    } else {
      console.warn('[user-data] myReviews load failed', reviewsResult.reason);
    }

    if (reservationsResult.status === 'fulfilled') {
      // Sorted here rather than in the query, like myReviews: a small personal
      // list, earliest slot first so the next table is on top.
      this.myReservations.set(
        reservationsResult.value.docs
          .map(d => docToMyReservationRef(d.id, d.data()))
          .sort((a, b) => a.slotStart - b.slotStart),
      );
    } else {
      console.warn('[user-data] myReservations load failed', (reservationsResult.reason as { code?: string })?.code ?? 'unknown');
      anyError = true;
    }

    if (profileResult.status === 'fulfilled') {
      const profile = profileResult.value.data();
      this.preferences.set({ ...DEFAULT_PREFERENCES, ...(profile?.['preferences'] ?? {}) });
      // Auth profile is the source of truth; the Firestore copy is a fallback.
      this.photoURL.set(
        this.auth.user()?.photoURL ?? profile?.['photoURL'] ?? '',
      );
      // Owners have no saved places. One-time purge of anything they accumulated as
      // customers; failures leave the flag unset so the next session retries.
      if (this.auth.role() === 'restaurant' && !profile?.['favoritesPurged']) {
        await this.purgeOwnerFavorites(uid);
      }
    } else {
      console.warn('[user-data] profile load failed', profileResult.reason);
    }

    this.error.set(
      anyError ? 'Could not load your saved items. Check your Firestore rules.' : '',
    );
    this.ready.set(true);
  }

  reset() {
    this.favorites.set([]);
    this.dishFavorites.set([]);
    this.recentlyViewed.set([]);
    this.searches.set([]);
    this.myReviews.set([]);
    this.myReservations.set([]);
    this.preferences.set(DEFAULT_PREFERENCES);
    this.photoURL.set('');
  }

  isFavorite(id: string) {
    return this.favorites().some(p => p.id === id);
  }

  async toggleFavorite(place: Place) {
    const uid = this.uid;
    if (!uid) return;
    // Owners have no saved places; the UI hides the action, this blocks a stray call.
    if (this.auth.role() === 'restaurant') return;
    const ref = doc(db, 'users', uid, 'favorites', place.id);
    try {
      if (this.isFavorite(place.id)) {
        await deleteDoc(ref);
        this.favorites.update(list => list.filter(p => p.id !== place.id));
        await this.analytics.recordSave(place.id, -1);
      } else {
        // placeId keeps the saved list self-describing; the owner's count comes from
        // the private counter instead, so nobody else can read a customer's favourites.
        await setDoc(ref, { ...snapshotOf(place), placeId: place.id, savedAt: serverTimestamp() });
        this.favorites.set([place, ...this.favorites()]);
        await this.analytics.recordSave(place.id, 1);
      }
      this.error.set('');
    } catch (e) {
      console.warn('[user-data] toggleFavorite failed', (e as { code?: string })?.code ?? 'unknown');
      this.error.set('Could not update your favorites. Check your Firestore rules.');
    }
  }

  /**
   * Clears saved places and saved dishes.
   *
   * Uses batched deletes rather than toggleFavorite, which swallows its own
   * errors and would let the settings screen report success while nothing was
   * actually removed.
   */
  async clearFavorites() {
    try {
      await this.wipeCollection('favorites');
      await this.wipeCollection('dishFavorites');
      this.favorites.set([]);
      this.dishFavorites.set([]);
    } catch (e) {
      console.warn('[user-data] clearFavorites failed', (e as { code?: string })?.code ?? 'unknown');
      throw e;
    }
  }

  async recordView(place: Place) {
    const uid = this.uid;
    if (!uid) return;
    try {
      await setDoc(doc(db, 'users', uid, 'history', place.id), {
        ...snapshotOf(place),
        viewedAt: serverTimestamp(),
      });
      const rest = this.recentlyViewed().filter(p => p.id !== place.id);
      this.recentlyViewed.set([place, ...rest].slice(0, HISTORY_LIMIT));
    } catch (e) {
      console.warn('[user-data] recordView failed', (e as { code?: string })?.code ?? 'unknown');
    }
  }

  isDishFavorite(restaurantId: string, itemId: string) {
    return this.dishFavorites().some(d => d.key === dishFavoriteKey(restaurantId, itemId));
  }

  /** Saves or unsaves a single dish. Dish saves are personal and touch no counters. */
  async toggleDishFavorite(dish: Omit<DishFavorite, 'key'>) {
    const uid = this.uid;
    if (!uid) return;
    // Owners have no saved places; the UI hides the action, this blocks a stray call.
    if (this.auth.role() === 'restaurant') return;
    const key = dishFavoriteKey(dish.restaurantId, dish.itemId);
    const ref = doc(db, 'users', uid, 'dishFavorites', key);
    try {
      if (this.isDishFavorite(dish.restaurantId, dish.itemId)) {
        await deleteDoc(ref);
        this.dishFavorites.update(list => list.filter(d => d.key !== key));
      } else {
        const saved: DishFavorite = { ...dish, key };
        await setDoc(ref, { ...saved, savedAt: serverTimestamp() });
        this.dishFavorites.set([saved, ...this.dishFavorites()]);
      }
      this.error.set('');
    } catch (e) {
      console.warn('[user-data] toggleDishFavorite failed', (e as { code?: string })?.code ?? 'unknown');
      this.error.set('Could not update your saved dishes. Check your Firestore rules.');
    }
  }

  async addSearch(term: string) {
    const uid = this.uid;
    const clean = term.trim().toLowerCase();
    if (!uid || clean.length < 2) return;
    try {
      await setDoc(doc(db, 'users', uid, 'searches', slug(clean)), {
        term: clean,
        at: serverTimestamp(),
      });
      this.searches.set([clean, ...this.searches().filter(t => t !== clean)].slice(0, SEARCH_LIMIT));
    } catch (e) {
      console.warn('[user-data] addSearch failed', (e as { code?: string })?.code ?? 'unknown');
    }
  }

  async clearSearches() {
    const uid = this.uid;
    if (!uid) return;
    try {
      // The loaded list is capped at SEARCH_LIMIT, so clearing it would leave older
      // documents in Firestore and the next load would show them again.
      await this.wipeCollection('searches');
      this.searches.set([]);
    } catch (e) {
      console.warn('[user-data] clearSearches failed', (e as { code?: string })?.code ?? 'unknown');
      // Rethrown so the caller can report failure instead of claiming success.
      throw e;
    }
  }

  async clearHistory() {
    const uid = this.uid;
    if (!uid) return;
    try {
      await this.wipeCollection('history');
      this.recentlyViewed.set([]);
    } catch (e) {
      console.warn('[user-data] clearHistory failed', (e as { code?: string })?.code ?? 'unknown');
      // Rethrown so the caller can report failure instead of claiming success.
      throw e;
    }
  }

  /**
   * Restaurant owners have no saved places, so any favorites they saved as customers are
   * wiped once and the profile is flagged. Reads the FULL favorites collection (the load
   * query caps at 50 — counters need every doc) and wipes before decrementing, so a
   * partial failure can only under-count (a retry re-reads an empty collection) and can
   * never double-decrement. The flag is written only when done. Never rethrows.
   */
  private async purgeOwnerFavorites(uid: string) {
    if (this.purgeInFlight) return;
    this.purgeInFlight = true;
    try {
      const snap = await getDocs(collection(db, 'users', uid, 'favorites'));
      await this.deleteInBatches(snap.docs);
      await this.wipeCollection('dishFavorites', uid);
      this.favorites.set([]);
      this.dishFavorites.set([]);
      // Best-effort counter honesty: a favorites doc id is the restaurant id. Same op as
      // the unfavorite path; a restaurant deleted since then is refused by rules
      // (stats/saves create requires saves == 1) and the refusal is swallowed here.
      for (const d of snap.docs) {
        await this.analytics.recordSave(d.id, -1).catch(() => {});
      }
      await updateDoc(doc(db, 'users', uid), { favoritesPurged: true });
      // ponytail: exact-once across two simultaneously signed-in sessions would need a
      // transactional ledger or Cloud Function; the saves counter is display-only.
    } catch (e) {
      console.warn('[user-data] owner favorites purge failed', (e as { code?: string })?.code ?? 'unknown');
    } finally {
      this.purgeInFlight = false;
    }
  }

  private purgeInFlight = false;

  /** Deletes an already-fetched doc list in 400-write batches so nothing is left behind. */
  private async deleteInBatches(docs: QueryDocumentSnapshot<DocumentData>[]) {
    for (let i = 0; i < docs.length; i += 400) {
      const batch = writeBatch(db);
      docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
      await batch.commit();
    }
  }

  /** Deletes a whole user subcollection in 400-write batches so nothing is left behind. */
  private async wipeCollection(name: string, uid = this.uid) {
    if (!uid) return;
    const snap = await getDocs(collection(db, 'users', uid, name));
    await this.deleteInBatches(snap.docs);
  }

  /** Persists preferences. Returns false instead of throwing so callers can stay put. */
  async savePreferences(prefs: UserPreferences): Promise<boolean> {
    const uid = this.uid;
    if (!uid) return false;
    this.preferences.set(prefs);
    try {
      // merge: the onboarding wizard can run before users/{uid} exists, and an
      // updateDoc there fails with not-found and traps the user in the wizard.
      await setDoc(doc(db, 'users', uid), { preferences: prefs }, { merge: true });
      this.error.set('');
      return true;
    } catch (e) {
      console.warn('[user-data] savePreferences failed', (e as { code?: string })?.code ?? 'unknown');
      this.error.set('Could not save your preferences. Check your Firestore rules.');
      return false;
    }
  }
}

function snapshotOf(p: Place) {
  return {
    name: p.name,
    address: p.address,
    contact: p.contact ?? '',
    tags: p.tags,
    priceLevel: p.priceLevel,
    hours: p.hours ?? [],
    logo: p.logo ?? '',
    coverPhoto: p.coverPhoto ?? '',
    lat: p.lat,
    lng: p.lng,
  };
}

function snapshotToPlace(id: string, d: any, now = new Date()): Place {
  const hours = normalizeOpeningHours(d.hours);
  return {
    id,
    name: d.name ?? '',
    address: d.address ?? '',
    contact: d.contact ?? '',
    description: d.description ?? '',
    tags: d.tags ?? [],
    priceLevel: d.priceLevel ?? 1,
    hours,
    openNow: isManualCloseActive(d.manuallyClosedUntil, now) ? false : (hours.length > 0 ? isOpenAt(hours, now) : !!d.openNow),
    logo: d.logo ?? '',
    coverPhoto: d.coverPhoto ?? '',
    lat: d.lat ?? 0,
    lng: d.lng ?? 0,
    distanceM: 0,
  };
}

function snapshotToDish(key: string, d: any): DishFavorite {
  return {
    key,
    restaurantId: d.restaurantId ?? '',
    restaurantName: d.restaurantName ?? '',
    itemId: d.itemId ?? '',
    name: d.name ?? '',
    photo: d.photo ?? '',
    price: Number(d.price ?? 0),
  };
}

function slug(term: string) {
  return term.replace(/[^a-z0-9]+/g, '_').slice(0, 60) || 'search';
}

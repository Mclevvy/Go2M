import { Injectable, inject } from '@angular/core';
import {
  collection, doc, getDoc, getDocs, increment, setDoc,
} from 'firebase/firestore';
import { db } from '../firebase';
import { AuthService } from './auth.service';
import { MenuItem, Place } from '../models/place.model';

/**
 * Counter for how many customers saved this place.
 *
 * The owner used to count the customers' own favourites subcollections with a
 * collectionGroup query, but that only works if the owner may read every
 * customer's favourites, and it leaked each one's saved list. A private counter
 * the owner alone can read keeps the number without exposing who saved what.
 */
export const savesDoc = (restaurantId: string) =>
  doc(db, 'restaurants', restaurantId, 'stats', 'saves');

/**
 * Daily view counter document. Four path segments, so doc() accepts it: the old
 * `stats/days/{day}` shape had five and every view write failed with "Invalid
 * document reference", so no view was ever recorded.
 */
export const dayViewsDoc = (restaurantId: string, day: string) =>
  doc(db, 'restaurants', restaurantId, 'statsDays', day);

export interface DayViews {
  day: string;
  count: number;
}

export interface OwnerStats {
  views7: DayViews[];
  totalViews: number;
  favorites: number;
  rating: number;
  ratingCount: number;
  itemCount: number;
  completeness: Completeness;
}

export interface Completeness {
  done: number;
  total: number;
  items: Array<{ label: string; done: boolean }>;
}

const CHECKS: Array<{ key: 'name' | 'address' | 'description'; label: string }> = [
  { key: 'name', label: 'Restaurant name' },
  { key: 'address', label: 'Address' },
  { key: 'description', label: 'Description' },
];

/** Pure so it can be unit-tested without Firestore. */
export function completeness(place: Partial<Place> | null, menu: MenuItem[]): Completeness {
  const items = [
    ...CHECKS.map(c => ({ label: c.label, done: !!place?.[c.key]?.toString().trim() })),
    { label: 'At least 3 menu items', done: menu.length >= 3 },
    { label: 'Opening hours set', done: (place?.hours?.length ?? 0) > 0 },
    { label: 'A promotion running', done: !!place?.promo },
    { label: 'Verified by Go2M', done: !!place?.verified },
  ];
  return { done: items.filter(i => i.done).length, total: items.length, items };
}

export function dayKey(when = new Date()): string {
  return when.toISOString().slice(0, 10);
}

/** Last 7 days, oldest first, with gaps filled as zero. */
export function fillDays(records: DayViews[], days = 7): DayViews[] {
  const index: Record<string, number> = {};
  records.forEach(r => (index[r.day] = r.count));
  const out: DayViews[] = [];
  for (let i = days - 1; i >= 0; i--) {
    // Step in UTC because dayKey stores UTC dates; stepping locally shifts the
    // window by a day for callers east of UTC before 08:00.
    const day = new Date();
    day.setUTCDate(day.getUTCDate() - i);
    const key = dayKey(day);
    out.push({ day: key, count: index[key] ?? 0 });
  }
  return out;
}

@Injectable({ providedIn: 'root' })
export class AnalyticsService {
  private auth = inject(AuthService);
  private counted = new Set<string>();

  /** Called by the restaurant page on open. Once per place per app session. */
  async recordView(restaurantId: string) {
    if (!restaurantId || this.counted.has(restaurantId)) return;
    this.counted.add(restaurantId);
    try {
      await setDoc(dayViewsDoc(restaurantId, dayKey()), { views: increment(1) }, { merge: true });
    } catch (e) {
      console.warn('[analytics] view not recorded', e);
    }
  }

  async stats(restaurantId: string, menu: MenuItem[], place: Partial<Place> | null): Promise<OwnerStats> {
    const [days, placeSnap, favorites] = await Promise.all([
      // No orderBy('day'): the day lives in the document id, and ordering by a
      // missing field would drop every document. fillDays sorts by key anyway.
      getDocs(collection(db, 'restaurants', restaurantId, 'statsDays')),
      getDoc(doc(db, 'restaurants', restaurantId)),
      this.countFavorites(restaurantId),
    ]);
    const records: DayViews[] = days.docs.map(d => ({
      day: d.id,
      count: Number(d.data()['views'] ?? d.data()['count'] ?? 0),
    }));

    const data = placeSnap.data() ?? {};
    return {
      views7: fillDays(records),
      totalViews: records.reduce((acc, r) => acc + r.count, 0),
      favorites,
      rating: Number(data['rating'] ?? 0),
      ratingCount: Number(data['ratingCount'] ?? 0),
      itemCount: menu.length,
      completeness: completeness(place, menu),
    };
  }

  /** Called when a customer saves or unsaves the place, keeping the counter honest. */
  async recordSave(restaurantId: string, delta: 1 | -1) {
    if (!restaurantId) return;
    try {
      await setDoc(savesDoc(restaurantId), { saves: increment(delta) }, { merge: true });
    } catch (e) {
      console.warn('[analytics] save not counted', e);
    }
  }

  private async countFavorites(restaurantId: string): Promise<number> {
    try {
      const snap = await getDoc(savesDoc(restaurantId));
      return Math.max(0, Number(snap.data()?.['saves'] ?? snap.data()?.['count'] ?? 0));
    } catch {
      return 0;
    }
  }
}

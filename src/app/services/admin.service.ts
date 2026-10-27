import { Injectable, inject } from '@angular/core';
import {
  collection, collectionGroup, deleteDoc, doc, getDoc, getDocs, limit, orderBy,
  query, serverTimestamp, setDoc, updateDoc, where, writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import {
  AdminRestaurant, AdminReview, AdminUser, CategoryRecord, DEFAULT_CONFIG, ReportRecord,
  RestaurantStatus, SystemConfig, docToAdminRestaurant, docToAdminReview, docToAdminUser,
  docToCategory, docToReport,
} from '../models/admin.model';
import { docToReviewReport, docToReviewRevision, ReviewReport, ReviewRevision } from '../models/place.model';
import { NotificationService } from './notification.service';

export interface AdminStats {
  users: number;
  restaurants: number;
  pending: number;
  reports: number;
  reviews: number;
  categories: number;
}

@Injectable({ providedIn: 'root' })
export class AdminService {
  private notifications = inject(NotificationService);

  async stats(): Promise<AdminStats> {
    const [users, restaurants, reports, reviews, categories] = await Promise.all([
      this.count(collection(db, 'users')),
      this.count(collection(db, 'restaurants')),
      this.count(query(collection(db, 'reports'), where('status', '==', 'open'))),
      this.count(collectionGroup(db, 'reviews')),
      this.count(collection(db, 'categories')),
    ]);
    const all = await this.listRestaurants();
    return {
      users,
      restaurants,
      pending: all.filter(r => r.status === 'pending').length,
      reports,
      reviews,
      categories,
    };
  }

  private async count(ref: any): Promise<number> {
    try {
      return (await getDocs(query(ref, limit(2000)))).size;
    } catch {
      return 0; // A blocked collection must not take down the whole dashboard.
    }
  }

  // ---------- users ----------

  async listUsers(search = ''): Promise<AdminUser[]> {
    const snap = await getDocs(collection(db, 'users'));
    const term = search.trim().toLowerCase();
    return snap.docs
      .map(d => docToAdminUser(d.id, d.data()))
      .filter(u => !term || u.email.toLowerCase().includes(term) || u.fullName.toLowerCase().includes(term))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async setUserDisabled(uid: string, disabled: boolean) {
    await updateDoc(doc(db, 'users', uid), { disabled });
  }

  async setUserRole(uid: string, role: AdminUser['role']) {
    await updateDoc(doc(db, 'users', uid), { role });
  }

  // ---------- restaurants ----------

  async listRestaurants(status?: AdminRestaurant['status']): Promise<AdminRestaurant[]> {
    const snap = await getDocs(collection(db, 'restaurants'));
    const all = snap.docs.map(d => docToAdminRestaurant(d.id, d.data()));
    return all
      .filter(r => !status || r.status === status)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async setRestaurantStatus(rid: string, patch: { status?: AdminRestaurant['status']; verified?: boolean }) {
    await updateDoc(doc(db, 'restaurants', rid), patch);
    if (!patch.status) return;
    const copy: Record<RestaurantStatus, string> = {
      approved: 'Your restaurant was approved and is now live on Discover.',
      rejected: 'Your restaurant was not approved. Please check your details and contact support.',
      suspended: 'Your restaurant has been suspended and is hidden from Discover.',
      pending: 'Your restaurant is back in the review queue.',
    };
    await this.notifications.notify(rid, 'listing', `Listing ${patch.status}`, copy[patch.status], '/tabs/manage');
  }

  // ---------- reports ----------

  async listReports(openOnly = true): Promise<ReportRecord[]> {
    const snap = await getDocs(collection(db, 'reports'));
    return snap.docs
      .map(d => docToReport(d.id, d.data()))
      .filter(r => !openOnly || r.status === 'open')
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async resolveReport(id: string) {
    await updateDoc(doc(db, 'reports', id), { status: 'resolved', resolvedAt: new Date().toISOString() });
  }

  // ---------- reviews ----------

  async listReviews(limitTo = 100): Promise<AdminReview[]> {
    const [reviews, restaurants] = await Promise.all([
      getDocs(query(collectionGroup(db, 'reviews'), orderBy('createdAt', 'desc'), limit(limitTo))),
      this.nameIndex(),
    ]);
    // collectionGroup('reviews') no longer mixes in per-dish trees, so the second
    // path segment is always the restaurant id. Revisions live in their own
    // collection and are fetched separately, so they never appear here.
    return reviews.docs.map(d => {
      const segments = d.ref.path.split('/');
      const rid = segments[1] ?? '';
      return docToAdminReview(d.id, d.data(), rid, restaurants[rid] ?? 'Unknown restaurant', d.ref.path);
    });
  }

  /** The private edit history for one review. Admin-only in the rules. */
  async listRevisions(reviewPath: string): Promise<ReviewRevision[]> {
    const snap = await getDocs(collection(db, `${reviewPath}/revisions`));
    return snap.docs
      .map(d => docToReviewRevision(d.id, d.data()))
      .sort((a, b) => a.savedAt - b.savedAt);
  }

  /**
   * Deletes by stored path, taking the review's revisions with it. Firestore has no
   * cascade, so removing only the parent would strand the archive that only an admin
   * can read — invisible afterwards and impossible for anyone else to clear.
   */
  async deleteReview(path: string) {
    // A review path is restaurants/{rid}/reviews/{uid}, four segments exactly.
    // A report's reviewId is owner-supplied, so a "/" in it used to retarget
    // this delete at a revision document instead of the review.
    if (path.split('/').length !== 4) throw new Error(`[admin] refusing to delete ${path}`);
    try {
      const snap = await getDocs(collection(db, `${path}/revisions`));
      for (const d of snap.docs) await deleteDoc(d.ref);
    } catch (e) {
      console.warn('[admin] could not clear revisions before deleting', path, e);
    }
    await deleteDoc(doc(db, path));
  }

  // ---------- review reports ----------

  /** The queue of owner-filed reports about customer reviews. */
  async listReviewReports(openOnly = true): Promise<ReviewReport[]> {
    const snap = await getDocs(collection(db, 'reviewReports'));
    return snap.docs
      .map(d => docToReviewReport(d.id, d.data()))
      .filter(r => !openOnly || r.status === 'open')
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /** Closes a report. Removing the review itself stays a separate, explicit action. */
  async resolveReviewReport(id: string) {
    await updateDoc(doc(db, 'reviewReports', id), {
      status: 'resolved',
      resolvedAt: serverTimestamp(),
    });
  }

  // ---------- categories ----------

  async listCategories(): Promise<CategoryRecord[]> {
    const snap = await getDocs(collection(db, 'categories'));
    return snap.docs
      .map(d => docToCategory(d.id, d.data()))
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.order - b.order || a.name.localeCompare(b.name));
  }

  async saveCategory(id: string | null, data: Omit<CategoryRecord, 'id'>) {
    if (id) {
      await updateDoc(doc(db, 'categories', id), data);
      return;
    }
    await setDoc(doc(collection(db, 'categories')), data);
  }

  async deleteCategory(id: string) {
    await deleteDoc(doc(db, 'categories', id));
  }

  // ---------- system ----------

  async getConfig(): Promise<SystemConfig> {
    try {
      const snap = await getDoc(doc(db, 'config', 'app'));
      return { ...DEFAULT_CONFIG, ...(snap.data() ?? {}) } as SystemConfig;
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }

  async saveConfig(config: SystemConfig) {
    await setDoc(doc(db, 'config', 'app'), config, { merge: true });
  }

  /** Seeds the starter category list once, so a fresh project is not empty. */
  async seedCategoriesIfEmpty() {
    const snap = await getDocs(collection(db, 'categories'));
    if (!snap.empty) return;
    const batch = writeBatch(db);
    const defaults = [
      'Fast Food', 'Filipino', 'Grill', 'Pizza', 'Cafe', 'Dessert', 'Healthy', 'Seafood',
    ];
    defaults.forEach((name, i) => {
      batch.set(doc(collection(db, 'categories')), { name, kind: 'food', order: i });
    });
    ['Restaurant', 'Café', 'Fast Food', 'Fine Dining', 'Street Food'].forEach((name, i) => {
      batch.set(doc(collection(db, 'categories')), { name, kind: 'restaurant', order: i });
    });
    await batch.commit();
  }

  private async nameIndex(): Promise<Record<string, string>> {
    const snap = await getDocs(collection(db, 'restaurants'));
    const index: Record<string, string> = {};
    snap.docs.forEach(d => (index[d.id] = d.data()['name'] ?? 'Unknown restaurant'));
    return index;
  }
}

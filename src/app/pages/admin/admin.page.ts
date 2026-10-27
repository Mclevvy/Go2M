import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import {
  IonBadge, IonButton, IonButtons, IonCard, IonCardContent, IonCardHeader, IonCardSubtitle,
  IonCardTitle, IonContent, IonHeader, IonIcon, IonInput, IonItem, IonLabel, IonList, IonNote,
  IonSegment, IonSegmentButton, IonSelect, IonSelectOption, IonTextarea, IonTitle,
  IonToggle, IonToolbar,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
      addOutline, banOutline, checkmarkCircleOutline, closeCircleOutline,
  fastFoodOutline, logOutOutline, peopleOutline, refreshOutline, restaurantOutline, settingsOutline,
  shieldCheckmarkOutline, star, starOutline, storefrontOutline, trashOutline, pricetagOutline, flagOutline,
  gridOutline,
} from 'ionicons/icons';
import { AdminService, AdminStats } from '../../services/admin.service';
import { AuthService } from '../../services/auth.service';
import {
  AdminRestaurant, AdminReview, AdminUser, CategoryRecord, ReportRecord, RestaurantStatus,
  SystemConfig, DEFAULT_CONFIG,
} from '../../models/admin.model';
import { ReviewReport, ReviewRevision } from '../../models/place.model';
import { LoaderComponent } from '../../components/loader/loader.component';

type Section = 'dashboard' | 'users' | 'restaurants' | 'reports' | 'reviews' | 'categories' | 'system';

const SECTIONS: Array<{ id: Section; label: string; icon: string }> = [
  { id: 'dashboard', label: 'Dashboard', icon: 'grid-outline' },
  { id: 'restaurants', label: 'Restaurants', icon: 'restaurant-outline' },
  { id: 'users', label: 'Users', icon: 'people-outline' },
  { id: 'reports', label: 'Reports', icon: 'flag-outline' },
  { id: 'reviews', label: 'Reviews', icon: 'star-outline' },
  { id: 'categories', label: 'Categories', icon: 'pricetag-outline' },
  { id: 'system', label: 'System', icon: 'settings-outline' },
];

const STATUSES: RestaurantStatus[] = ['pending', 'approved', 'rejected', 'suspended'];

@Component({
  selector: 'app-admin',
  standalone: true,
  templateUrl: './admin.page.html',
  styleUrls: ['./admin.page.scss'],
  imports: [
    FormsModule, IonHeader, IonToolbar, IonTitle, IonContent, IonButtons, IonButton,
    IonIcon, IonInput, IonTextarea, IonItem, IonLabel, IonList, IonNote, IonBadge,
    IonSelect, IonSelectOption, IonToggle, IonSegment, IonSegmentButton, IonCard, IonCardHeader,
    IonCardTitle, IonCardSubtitle, IonCardContent, LoaderComponent,
  ],
})
export class AdminPage implements OnInit {
  private admin = inject(AdminService);
  readonly auth = inject(AuthService);

  readonly sections = SECTIONS;
  readonly statuses = STATUSES;
  readonly section = signal<Section>('dashboard');
  readonly busy = signal(false);
  readonly note = signal('');
  readonly problem = signal('');

  readonly stats = signal<AdminStats | null>(null);
  readonly users = signal<AdminUser[]>([]);
  readonly userSearch = signal('');
  readonly restaurants = signal<AdminRestaurant[]>([]);
  readonly statusFilter = signal<RestaurantStatus | ''>('');
  readonly reports = signal<ReportRecord[]>([]);
  /** Owners reporting a customer's review, as opposed to the listing reports above. */
  readonly reviewReports = signal<ReviewReport[]>([]);
  readonly reviews = signal<AdminReview[]>([]);
  /** Edit history for the review whose row is expanded, and which one that is. */
  readonly revisions = signal<ReviewRevision[]>([]);
  readonly revisionsFor = signal<string | null>(null);
  readonly categories = signal<CategoryRecord[]>([]);
  readonly config = signal<SystemConfig>({ ...DEFAULT_CONFIG });

  readonly newCategory = signal<Omit<CategoryRecord, 'id'>>({ name: '', kind: 'food', order: 0 });

  private router = inject(Router);

  async logout() {
    await this.auth.logout();
    await this.router.navigateByUrl('/login', { replaceUrl: true });
  }

  constructor() {
    addIcons({
  addOutline, banOutline, checkmarkCircleOutline, closeCircleOutline,
      fastFoodOutline, logOutOutline, peopleOutline, refreshOutline, restaurantOutline, settingsOutline,
      shieldCheckmarkOutline, star, starOutline, storefrontOutline, trashOutline, pricetagOutline, flagOutline,
      gridOutline,
    });
  }

  async ngOnInit() {
    await this.open('dashboard');
  }

  async open(section: Section) {
    this.section.set(section);
    this.note.set('');
    this.problem.set('');
    this.busy.set(true);
    try {
      switch (section) {
        case 'dashboard': this.stats.set(await this.admin.stats()); break;
        case 'users': this.users.set(await this.admin.listUsers(this.userSearch())); break;
        case 'restaurants': this.restaurants.set(await this.admin.listRestaurants(this.statusFilter() || undefined)); break;
        case 'reports': this.reports.set(await this.admin.listReports()); break;
        case 'reviews': {
          // Settled, not all: the review list and the report queue are separate
          // collections with separate rules. reviewReports is newer than the
          // deployed ruleset, so a Promise.all here let one denied collection
          // blank the entire section and report it as a rules problem.
          const [reviews, reviewReports] = await Promise.allSettled([
            this.admin.listReviews(),
            this.admin.listReviewReports(),
          ]);
          if (reviews.status === 'fulfilled') this.reviews.set(reviews.value);
          if (reviewReports.status === 'fulfilled') this.reviewReports.set(reviewReports.value);
          if (reviews.status === 'rejected') console.error('[admin] reviews list failed', reviews.reason);
          if (reviewReports.status === 'rejected') console.error('[admin] report queue failed', reviewReports.reason);
          const failed = [
            reviews.status === 'rejected' ? 'reviews list' : '',
            reviewReports.status === 'rejected' ? 'report queue' : '',
          ].filter(Boolean);
          if (failed.length) {
            this.problem.set(`Could not load the ${failed.join(' or ')}. Check the Firestore rules for admin access.`);
          }
          break;
        }
        case 'categories':
          await this.admin.seedCategoriesIfEmpty().catch(() => undefined);
          this.categories.set(await this.admin.listCategories());
          break;
        case 'system': this.config.set(await this.admin.getConfig()); break;
      }
    } catch {
      this.problem.set('Could not load this section. Check the Firestore rules for admin access.');
    }
    this.busy.set(false);
  }

  async reload() {
    await this.open(this.section());
  }

  // ---------- users ----------

  async applyUserSearch(value: string) {
    this.userSearch.set(value);
    if (this.section() === 'users') await this.open('users');
  }

  async toggleUser(user: AdminUser, disabled: boolean) {
    this.busy.set(true);
    try {
      await this.admin.setUserDisabled(user.uid, disabled);
      this.users.update(list => list.map(u => (u.uid === user.uid ? { ...u, disabled } : u)));
      this.note.set(`${user.email || user.uid} ${disabled ? 'disabled' : 'restored'}.`);
    } catch {
      this.problem.set('Could not update that user.');
    }
    this.busy.set(false);
  }

  async changeRole(user: AdminUser, role: AdminUser['role']) {
    this.busy.set(true);
    try {
      await this.admin.setUserRole(user.uid, role);
      this.users.update(list => list.map(u => (u.uid === user.uid ? { ...u, role } : u)));
      this.note.set(`${user.email || user.uid} is now ${role}.`);
    } catch {
      this.problem.set('Could not change that role.');
    }
    this.busy.set(false);
  }

  // ---------- restaurants ----------

  async applyStatusFilter(status: RestaurantStatus | '') {
    this.statusFilter.set(status);
    this.busy.set(true);
    try {
      this.restaurants.set(await this.admin.listRestaurants(status || undefined));
    } catch {
      this.problem.set('Could not load restaurants.');
    }
    this.busy.set(false);
  }

  async setStatus(place: AdminRestaurant, status: RestaurantStatus) {
    this.busy.set(true);
    try {
      await this.admin.setRestaurantStatus(place.id, { status });
      const filter = this.statusFilter();
      this.restaurants.update(list => filter && filter !== status
        ? list.filter(r => r.id !== place.id)
        : list.map(r => (r.id === place.id ? { ...r, status } : r)));
      this.note.set(`${place.name} → ${status}.`);
    } catch {
      this.problem.set('Could not change the status.');
    }
    this.busy.set(false);
  }

  async setVerified(place: AdminRestaurant, verified: boolean) {
    this.busy.set(true);
    try {
      await this.admin.setRestaurantStatus(place.id, { verified });
      this.restaurants.update(list => list.map(r => (r.id === place.id ? { ...r, verified } : r)));
    } catch {
      this.problem.set('Could not change verification.');
    }
    this.busy.set(false);
  }

  // ---------- reports / reviews ----------

  async resolve(report: ReportRecord) {
    this.busy.set(true);
    try {
      await this.admin.resolveReport(report.id);
      this.reports.update(list => list.filter(r => r.id !== report.id));
      this.note.set('Report resolved.');
    } catch {
      this.problem.set('Could not resolve that report.');
    }
    this.busy.set(false);
  }

  async removeReview(review: AdminReview) {
    this.busy.set(true);
    try {
      // deleteReview also clears the private revisions subcollection, which would
      // otherwise be stranded with no one but another admin able to read it.
      await this.admin.deleteReview(review.path);
      this.reviews.update(list => list.filter(r => r.path !== review.path));
      this.note.set('Review removed, along with its edit history.');
    } catch {
      this.problem.set('Could not remove that review.');
    }
    this.busy.set(false);
  }

  /** The private edit history for one review. Admin-only, and never shown publicly. */
  async showRevisions(review: AdminReview) {
    this.busy.set(true);
    this.revisionsFor.set(review.path);
    try {
      this.revisions.set(await this.admin.listRevisions(review.path));
    } catch {
      this.revisions.set([]);
      this.problem.set('Could not read that edit history.');
    }
    this.busy.set(false);
  }

  closeRevisions() {
    this.revisionsFor.set(null);
    this.revisions.set([]);
  }

  // ---------- review reports ----------

  /**
   * Closes a report without touching the review. Removing the review stays a
   * separate explicit action, so an owner's report can never itself delete anything.
   */
  async resolveReviewReport(report: ReviewReport) {
    this.busy.set(true);
    try {
      await this.admin.resolveReviewReport(report.id);
      this.reviewReports.update(list => list.filter(r => r.id !== report.id));
      this.note.set('Report closed. The review is unchanged.');
    } catch {
      this.problem.set('Could not close that report.');
    }
    this.busy.set(false);
  }

  /** Removes the review a report points at, and with it the archived history. */
  async removeReportedReview(report: ReviewReport) {
    this.busy.set(true);
    try {
      await this.admin.deleteReview(`restaurants/${report.restaurantId}/reviews/${report.reviewId}`);
      await this.admin.resolveReviewReport(report.id);
      this.reviewReports.update(list => list.filter(r => r.id !== report.id));
      this.reviews.update(list => list.filter(r => r.id !== report.reviewId));
      this.note.set('Review removed and report closed.');
    } catch {
      this.problem.set('Could not remove that review.');
    }
    this.busy.set(false);
  }

  // ---------- categories ----------

  patchCategory(patch: Partial<Omit<CategoryRecord, 'id'>>) {
    this.newCategory.update(c => ({ ...c, ...patch }));
  }

  async addCategory() {
    const draft = this.newCategory();
    this.problem.set('');
    if (!draft.name.trim()) { this.problem.set('Enter a category name.'); return; }
    this.busy.set(true);
    try {
      await this.admin.saveCategory(null, { ...draft, name: draft.name.trim() });
      this.newCategory.set({ name: '', kind: draft.kind, order: draft.order + 1 });
      this.categories.set(await this.admin.listCategories());
      this.note.set('Category added.');
    } catch {
      this.problem.set('Could not save the category.');
    }
    this.busy.set(false);
  }

  async removeCategory(category: CategoryRecord) {
    this.busy.set(true);
    try {
      await this.admin.deleteCategory(category.id);
      this.categories.update(list => list.filter(c => c.id !== category.id));
    } catch {
      this.problem.set('Could not delete that category.');
    }
    this.busy.set(false);
  }

  // ---------- system ----------

  patchConfig(patch: Partial<SystemConfig>) {
    this.config.update(c => ({ ...c, ...patch }));
  }

  async saveConfig() {
    this.busy.set(true);
    try {
      await this.admin.saveConfig(this.config());
      this.note.set('System settings saved.');
    } catch {
      this.problem.set('Could not save system settings.');
    }
    this.busy.set(false);
  }

  formatDate(ms: number) {
    return ms ? new Date(ms).toLocaleString() : '—';
  }
}


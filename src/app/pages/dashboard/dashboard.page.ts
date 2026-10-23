import { Component, computed, ElementRef, inject, signal, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import * as L from 'leaflet';
import {
  IonHeader, IonToolbar, IonTitle, IonContent, IonButtons, IonButton, IonIcon, IonInput,
  IonTextarea, IonSegment, IonSegmentButton, IonLabel, IonChip, IonToggle, IonList,
  IonItem, IonNote, IonSelect, IonSelectOption, IonDatetime,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  addOutline, banOutline, cafeOutline, checkmarkCircleOutline, ellipseOutline,
  fastFoodOutline, fishOutline, iceCreamOutline, imageOutline, leafOutline, locate,
  locationOutline, logOutOutline, mapOutline, pizzaOutline, restaurantOutline, star,
  starOutline, ticketOutline, timeOutline, trashOutline,
} from 'ionicons/icons';
import {
  CRAVING_ICON, CRAVINGS, Coords, MENU_CATEGORIES, MenuItem, Promotion, Reservation,
  ReservationStatus, REVIEW_REPORT_REASONS, reservationSlotLabel, reservationStatusLabel,
  Review, reviewAverages, splitList,
} from '../../models/place.model';
import { FOOD_ICONS } from '../../icons/food.icons';
import { timeAgo } from '../../models/notification.model';
import {
  OpeningPeriod, WEEKDAYS, asDate, describeOpeningHours, isManualCloseActive, isOpenAt,
  nextFreshOpeningAt, nextOpeningAt, normalizeOpeningHours, periodEndAt,
  validateOpeningPeriod,
} from '../../models/hours.util';
import { deleteField, doc, Timestamp, updateDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { AuthService } from '../../services/auth.service';
import { DEFAULT_CENTER, LocationService } from '../../services/location.service';
import { RestaurantService } from '../../services/restaurant.service';
import { ReservationService } from '../../services/reservation.service';
import { ReviewReportService } from '../../services/review-report.service';
import { AnalyticsService, Completeness, DayViews, OwnerStats } from '../../services/analytics.service';
import { PhotoService, describePhotoUploadError, validateMenuPhoto } from '../../services/photo.service';
import { LoaderComponent } from '../../components/loader/loader.component';
import { EmptyComponent } from '../../components/empty/empty.component';

interface RestaurantForm {
  name: string;
  address: string;
  contact: string;
  description: string;
  priceLevel: 1 | 2 | 3;
  tags: string[];
  hours: OpeningPeriod[];
  logo: string;
  coverPhoto: string;
  lat: number | null;
  lng: number | null;
}

interface ItemDraft {
  name: string;
  description: string;
  price: string | number;
  category: string;
  addonsText: string;
  allergensText: string;
  photoFile: File | null;
}

const emptyForm = (): RestaurantForm => ({
  name: '',
  address: '',
  contact: '',
  description: '',
  priceLevel: 1,
  tags: [],
  hours: [],
  logo: '',
  coverPhoto: '',
  lat: null,
  lng: null,
});

const emptyPeriod = (): OpeningPeriod => ({
  startDay: 0,
  endDay: 1,
  opensAt: '04:00',
  closesAt: '17:00',
});

/** Midnight of the next local day — the scan base for "close for today". */
function startOfTomorrow(now = new Date()): Date {
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  next.setHours(0, 0, 0, 0);
  return next;
}

/** "Tue 10:00 AM" — locale-aware date-time label. */
function formatDayTime(at: Date): string {
  const day = at.toLocaleDateString(undefined, { weekday: 'short' });
  const time = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${day} ${time}`;
}

/** Which rows a bookings-panel chip shows. Past slots leave Upcoming. */
function matchesBookingFilter(
  r: Reservation, filter: 'all' | 'pending' | 'upcoming', now: number,
): boolean {
  if (filter === 'pending') return r.status === 'pending';
  if (filter === 'upcoming') {
    return (r.status === 'pending' || r.status === 'approved') && r.slotStart >= now;
  }
  return true;
}

@Component({
  selector: 'app-dashboard',
  templateUrl: 'dashboard.page.html',
  styleUrls: ['dashboard.page.scss'],
  imports: [
    FormsModule, IonHeader, IonToolbar, IonTitle, IonContent, IonButtons, IonButton, IonIcon,
    IonInput, IonTextarea, IonSegment, IonSegmentButton, IonLabel, IonChip, IonToggle,
    IonList, IonItem, IonNote, IonSelect, IonSelectOption, IonDatetime,
    LoaderComponent, EmptyComponent,
  ],
})
export class DashboardPage {
  readonly cravings = CRAVINGS;
  readonly cravingIcon = CRAVING_ICON;
  readonly categories = MENU_CATEGORIES;

  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly hasRestaurant = signal(false);
  readonly msg = signal('');
  readonly err = signal('');

  readonly form = signal<RestaurantForm>(emptyForm());
  readonly weekdays = WEEKDAYS;
  readonly newPeriod = signal<OpeningPeriod>(emptyPeriod());
  readonly periodDirty = signal(false);
  readonly periodErr = signal('');
  readonly hoursPreview = computed(() => describeOpeningHours(this.form().hours));
  readonly hoursOpenNow = computed(() =>
    this.form().hours.length > 0 ? isOpenAt(this.form().hours) : null,
  );
  /** Raw `manuallyClosedUntil` value from the restaurant doc (Timestamp | Date | ms). */
  readonly manualCloseRaw = signal<unknown>(null);
  readonly manualClosed = computed(() => isManualCloseActive(this.manualCloseRaw()));
  /** Set while a manual close/reopen write is in flight. */
  readonly shopBusy = signal(false);
  /** Reopen target, only meaningful while the manual close is active. */
  readonly reopensAt = computed<Date | null>(() =>
    this.manualClosed() ? asDate(this.manualCloseRaw()) : null,
  );
  /** Next scheduled opening from now; null when no hours are configured. */
  readonly nextOpen = computed<Date | null>(() => nextOpeningAt(this.form().hours, new Date()));
  /** Manual-close target: skip the rest of today if open, else cancel the next opening. */
  readonly closeTarget = computed<Date | null>(() => {
    const hours = this.form().hours;
    if (this.hoursOpenNow()) {
      // "For today" = first FRESH opening on a later calendar day: skips a
      // continuing overnight run and any same-day later shifts.
      return nextFreshOpeningAt(hours, startOfTomorrow());
    }
    // Cancel the upcoming opening: reopen at the one after that period ends.
    const next = this.nextOpen();
    if (!next) return null;
    const end = periodEndAt(hours, next);
    return end ? nextOpeningAt(hours, end) : null;
  });
  /** Label for the upcoming opening, e.g. "Sun 9:00 AM" — empty when none. */
  readonly nextOpenLabel = computed(() => {
    const next = this.nextOpen();
    return next ? formatDayTime(next) : '';
  });

  readonly menu = signal<MenuItem[]>([]);
  readonly moderation = signal<{ status: string; verified: boolean } | null>(null);
  readonly stats = signal<OwnerStats | null>(null);
  readonly newItem = signal<ItemDraft>({
    name: '', description: '', price: '', category: 'Meals', addonsText: '', allergensText: '',
    photoFile: null,
  });
  readonly itemErr = signal('');
  readonly addingItem = signal(false);
  readonly uploadingPhoto = signal<Record<string, boolean>>({});
  readonly uploadingMedia = signal<Record<'cover' | 'logo', boolean>>({ cover: false, logo: false });

  readonly pinMapOpen = signal(false);
  readonly pinDraft = signal<Coords | null>(null);
  readonly expandedPhoto = signal<string | null>(null);

  @ViewChild('pinMap', { read: ElementRef }) pinMapEl?: ElementRef<HTMLElement>;
  private pinMap?: L.Map;

  readonly reviews = signal<Review[]>([]);
  readonly replies = signal<Record<string, string>>({});
  readonly reviewErr = signal('');
  /** Reviews this owner has reported, by author uid. Admin-only queue, so session-local. */
  readonly reportedReviewIds = signal<Set<string>>(new Set());
  /** Star filter on the reviews panel. 0 means every rating. */
  readonly reviewStarFilter = signal(0);

  /**
   * Owner-facing averages. The public floor is not applied here: a 2-review signal
   * is exactly what the owner needs to see, and hiding it would remove the only
   * evidence that something is worth looking at.
   */
  readonly reviewAveragesView = computed(() => reviewAverages(this.reviews()));
  readonly ownerAspectRows = computed(() => {
    const a = this.reviewAveragesView();
    return [
      { label: 'Food', average: a.food, count: a.foodCount },
      { label: 'Service', average: a.service, count: a.serviceCount },
      { label: 'Value', average: a.value, count: a.valueCount },
    ];
  });

  readonly visibleReviews = computed(() => {
    const star = this.reviewStarFilter();
    const list = star ? this.reviews().filter(r => r.rating === star) : [...this.reviews()];
    return list.sort((a, b) => b.createdAt - a.createdAt);
  });

  countForStar(star: number): number {
    return this.reviews().filter(r => r.rating === star).length;
  }

  setReviewStarFilter(star: number) {
    this.reviewStarFilter.set(this.reviewStarFilter() === star ? 0 : star);
  }

  readonly reviewReportReasons = REVIEW_REPORT_REASONS;

  readonly promos = signal<Promotion[]>([]);
  readonly newPromo = signal<Omit<Promotion, 'id'>>({
    title: '', discount: '', foodItem: '', terms: '',
    startAt: Date.now(), endAt: Date.now() + 7 * 864e5,
  });
  readonly promoErr = signal('');
  readonly addingPromo = signal(false);

  // ---------- bookings ----------

  /** Every request on this listing, earliest slot first; empty on a refused read. */
  readonly reservations = signal<Reservation[]>([]);
  /** Absent on the doc means off: no existing listing shows a Reserve button. */
  readonly reservationEnabled = signal(false);
  readonly reservationFilter = signal<'all' | 'pending' | 'upcoming'>('all');
  /** The row a transition is in flight for; its buttons stay disabled meanwhile. */
  readonly reservationBusy = signal<string | null>(null);
  readonly reservationErr = signal('');
  readonly reservationMsg = signal('');

  readonly visibleReservations = computed(() => {
    const now = Date.now();
    return [...this.reservations()]
      .sort((a, b) => a.slotStart - b.slotStart)
      .filter(r => matchesBookingFilter(r, this.reservationFilter(), now));
  });

  setReservationFilter(filter: 'all' | 'pending' | 'upcoming') {
    this.reservationFilter.set(filter);
  }

  countForFilter(filter: 'all' | 'pending' | 'upcoming'): number {
    const now = Date.now();
    return this.reservations().filter(r => matchesBookingFilter(r, filter, now)).length;
  }

  private auth = inject(AuthService);
  private restaurants = inject(RestaurantService);
  private reservationSvc = inject(ReservationService);
  private reviewReports = inject(ReviewReportService);
  private analytics = inject(AnalyticsService);
  private photos = inject(PhotoService);
  private loc = inject(LocationService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  /** Pending ?section= scroll/flash timers, cleared when leaving the page. */
  private sectionTimers: ReturnType<typeof setTimeout>[] = [];

  constructor() {
    addIcons({ ...FOOD_ICONS,
      addOutline, banOutline, cafeOutline, checkmarkCircleOutline, ellipseOutline,
      fastFoodOutline, fishOutline, iceCreamOutline, imageOutline, leafOutline, locate,
      locationOutline, logOutOutline, mapOutline, pizzaOutline, restaurantOutline, star,
      starOutline, ticketOutline, timeOutline, trashOutline,
    });
  }

  private get uid(): string {
    return this.auth.user()!.uid;
  }

  patch(patch: Partial<RestaurantForm>) {
    this.form.update(f => ({ ...f, ...patch }));
  }

  patchItem(patch: Partial<ItemDraft>) {
    this.newItem.update(i => ({ ...i, ...patch }));
  }

  /** Chart bars scale against the busiest day, with a floor so zero still renders. */
  barHeight(count: number, days: DayViews[]) {
    const max = Math.max(1, ...days.map(d => d.count));
    return count === 0 ? 3 : Math.max(12, Math.round((count / max) * 100));
  }

  pct(c: Completeness) {
    return c.total === 0 ? 0 : Math.round((c.done / c.total) * 100);
  }

  async ionViewWillEnter() {
    this.loading.set(true);
    this.err.set('');
    try {
      const p = await this.restaurants.getById(this.uid);
      if (p) {
        this.hasRestaurant.set(true);
        this.manualCloseRaw.set(
          (p as { manuallyClosedUntil?: unknown }).manuallyClosedUntil ?? null,
        );
        this.reservationEnabled.set(p.reservationEnabled === true);
        this.form.set({
          name: p.name, address: p.address, contact: p.contact ?? '',
          description: p.description, priceLevel: p.priceLevel, tags: [...p.tags],
          hours: normalizeOpeningHours(p.hours), logo: p.logo ?? '', coverPhoto: p.coverPhoto ?? '',
          lat: p.lat, lng: p.lng,
        });
        const [items, reviews, promos, stats, bookings] = await Promise.all([
          this.restaurants.getMenu(this.uid),
          this.restaurants.getReviews(this.uid).catch(() => [] as Review[]),
          this.restaurants.getPromotions(this.uid).catch(() => [] as Promotion[]),
          this.analytics.stats(this.uid, await this.restaurants.getMenu(this.uid), p).catch(() => null),
          // A refused read yields an empty list, not an error banner: the panel
          // is not the owner's main work surface, and a stale ruleset must not
          // block the whole dashboard.
          this.reservationSvc.getForRestaurant(this.uid).catch(() => [] as Reservation[]),
        ]);
        this.moderation.set({ status: p.status ?? 'approved', verified: !!p.verified });
        this.menu.set(items);
        this.reviews.set(reviews);
        this.promos.set(promos);
        this.stats.set(stats);
        this.reservations.set(bookings);
      }
    } catch {
      this.err.set('Could not load your restaurant. Check your connection.');
    }
    this.loading.set(false);
    this.scrollToSection();
  }

  ionViewWillLeave() {
    this.sectionTimers.forEach(clearTimeout);
    this.sectionTimers = [];
  }

  /** Deep-link from Discover quick actions: ?section=section-menu et al. */
  private scrollToSection() {
    const id = this.route.snapshot.queryParamMap.get('section');
    if (!id) return;
    this.sectionTimers.push(setTimeout(() => {
      const el = document.getElementById(id);
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      el.classList.add('flash');
      this.sectionTimers.push(setTimeout(() => el.classList.remove('flash'), 1600));
    }, 100));
  }

  toggleTag(t: string) {
    this.form.update(f => ({
      ...f,
      tags: f.tags.includes(t) ? f.tags.filter(x => x !== t) : [...f.tags, t],
    }));
  }

  setPriceLevel(value: string | number) {
    const level = Number(value);
    if (level === 1 || level === 2 || level === 3) this.patch({ priceLevel: level });
  }

  patchPeriod(patch: Partial<OpeningPeriod>) {
    this.newPeriod.update(period => ({ ...period, ...patch }));
    this.periodDirty.set(true);
  }

  setPeriodDay(key: 'startDay' | 'endDay', value: string | number | null | undefined) {
    const day = typeof value === 'number' ? value : Number(value);
    if (Number.isInteger(day) && day >= 0 && day <= 6) {
      this.patchPeriod({ [key]: day } as Partial<OpeningPeriod>);
    }
  }

  addPeriod() {
    const period = this.newPeriod();
    const problem = validateOpeningPeriod(period);
    this.periodErr.set(problem ?? '');
    if (problem) return;
    this.form.update(f => ({ ...f, hours: normalizeOpeningHours([...f.hours, period]) }));
    this.newPeriod.set(emptyPeriod());
    this.periodDirty.set(false);
  }

  removePeriod(index: number) {
    this.form.update(f => ({ ...f, hours: f.hours.filter((_, i) => i !== index) }));
  }

  async useMyLocation() {
    this.err.set('');
    this.msg.set('');
    try {
      const c = await this.loc.getPositionOrThrow();
      this.patch({ lat: c.lat, lng: c.lng });
      this.msg.set('Location set. Stand at your restaurant when you do this for an accurate pin.');
    } catch {
      this.err.set('Could not get your location. Allow location access and try again.');
    }
  }

  togglePinMap() {
    if (this.pinMapOpen()) {
      this.closePinMap();
      return;
    }
    this.pinMapOpen.set(true);
    // Wait a tick so the #pinMap element exists before Leaflet binds to it.
    setTimeout(() => this.initPinMap(), 0);
  }

  closePinMap() {
    this.pinMap?.remove();
    this.pinMap = undefined;
    this.pinDraft.set(null);
    this.pinMapOpen.set(false);
  }

  private initPinMap() {
    const host = this.pinMapEl?.nativeElement;
    if (!host || this.pinMap) return;
    const form = this.form();
    // Start from the saved pin when there is one, otherwise Calapan City,
    // the same fallback LocationService uses when permission is denied.
    const start: Coords = form.lat !== null && form.lng !== null
      ? { lat: form.lat, lng: form.lng }
      : DEFAULT_CENTER;
    const map = L.map(host).setView([start.lat, start.lng], 16);
    map.attributionControl.setPrefix(false);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
    const marker = L.marker([start.lat, start.lng], { draggable: true }).addTo(map);
    this.pinDraft.set({ ...start });
    marker.on('move', () => {
      const p = marker.getLatLng();
      this.pinDraft.set({ lat: p.lat, lng: p.lng });
    });
    map.on('click', (e: L.LeafletMouseEvent) => {
      marker.setLatLng(e.latlng);
      this.pinDraft.set({ lat: e.latlng.lat, lng: e.latlng.lng });
    });
    setTimeout(() => map.invalidateSize(), 250);
    this.pinMap = map;
  }

  confirmPin() {
    const draft = this.pinDraft();
    if (draft) {
      this.patch({ lat: draft.lat, lng: draft.lng });
      this.msg.set('Location pinned manually. Save your restaurant details to publish it.');
    }
    this.closePinMap();
  }

  async uploadListingPhoto(kind: 'cover' | 'logo', event: Event) {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0] ?? null;
    this.err.set('');
    if (!file) return;
    const problem = validateMenuPhoto(file);
    if (problem) {
      this.err.set(problem);
      if (input) input.value = '';
      return;
    }
    this.uploadingMedia.update(state => ({ ...state, [kind]: true }));
    try {
      const url = await this.photos.uploadListingPhoto(this.uid, kind, file);
      this.patch(kind === 'cover' ? { coverPhoto: url } : { logo: url });
      if (this.hasRestaurant()) {
        await this.restaurants.setListingMedia(
          this.uid,
          kind === 'cover' ? { coverPhoto: url } : { logo: url },
        );
      }
      this.msg.set('Photo uploaded. Save your restaurant details to publish it.');
    } catch (e) {
      console.warn('[dashboard] listing photo upload failed', e);
      this.err.set(describePhotoUploadError(e));
    }
    this.uploadingMedia.update(state => ({ ...state, [kind]: false }));
    if (input) input.value = '';
  }

  async save() {
    this.err.set('');
    this.msg.set('');
    const f = this.form();
    const name = f.name.trim();
    if (!name) { this.err.set('Enter your restaurant name.'); return; }
    if (f.lat === null || f.lng === null) {
      this.err.set('Set your restaurant location first.');
      return;
    }
    this.saving.set(true);
    try {
      // A filled-in but un-added hours row is intent, not a discard: fold a
      // touched draft into the schedule instead of silently saving hours: [].
      let hours = normalizeOpeningHours(f.hours);
      if (this.periodDirty()) {
        const draft = this.newPeriod();
        const problem = validateOpeningPeriod(draft);
        if (problem) {
          this.periodErr.set(problem);
          this.err.set('Fix the opening-hours row first (or press Add hours), then save again.');
          this.saving.set(false);
          return;
        }
        hours = normalizeOpeningHours([...hours, draft]);
        this.form.update(form => ({ ...form, hours }));
        this.newPeriod.set(emptyPeriod());
        this.periodDirty.set(false);
      }
      await this.restaurants.save(this.uid, {
        name,
        address: f.address.trim(),
        contact: f.contact.trim(),
        description: f.description.trim(),
        tags: f.tags,
        priceLevel: f.priceLevel,
        hours,
        logo: f.logo,
        coverPhoto: f.coverPhoto,
        // Persist the current schedule result for existing clients and filters.
        // Reads prefer hours whenever a schedule is present. A manual close
        // overrides the schedule, so the stored value stays closed too.
        openNow: hours.length > 0 ? isOpenAt(hours) && !isManualCloseActive(this.manualCloseRaw()) : false,
        lat: f.lat,
        lng: f.lng,
      });
      this.hasRestaurant.set(true);
      this.msg.set('Saved. Customers can now find you.');
    } catch (e) {
      console.warn('[dashboard] restaurant save failed', e);
      const code = typeof (e as { code?: unknown } | null)?.code === 'string'
        ? (e as { code: string }).code
        : '';
      const reason = e instanceof Error ? e.message : String(e);
      this.err.set(`Save failed${code ? ` (${code})` : ''}: ${reason}`);
    }
    this.saving.set(false);
  }

  /** "Tue 10:00 AM" — locale-aware, empty when not manually closed. */
  reopensLabel(): string {
    const at = this.reopensAt();
    return at ? formatDayTime(at) : '';
  }

  /**
   * Closes until closeTarget: the first fresh opening after today if open
   * ("for today"), or the opening after the next period ends when closed
   * ("skip next opening"). One write path for both.
   */
  async closeShop() {
    if (this.shopBusy()) return;
    const target = this.closeTarget();
    // Signals cache until a form edit; a page idle across an opening boundary
    // could hand us a past instant — never write a close that's already over.
    if (!target || target.getTime() <= Date.now()) return;
    this.shopBusy.set(true);
    this.err.set('');
    try {
      const until = Timestamp.fromDate(target);
      await updateDoc(doc(db, 'restaurants', this.uid), {
        manuallyClosedUntil: until,
        openNow: false,
      });
      this.manualCloseRaw.set(until);
      this.msg.set(`Shop closed. Reopens ${this.reopensLabel() || 'later'}.`);
    } catch {
      this.err.set('Could not close the shop. Try again.');
    }
    this.shopBusy.set(false);
  }

  /** Clears the manual close; the delete sentinel rides the same single update. */
  async reopenShop() {
    if (this.shopBusy()) return;
    this.shopBusy.set(true);
    this.err.set('');
    try {
      const hours = this.form().hours;
      await updateDoc(doc(db, 'restaurants', this.uid), {
        manuallyClosedUntil: deleteField(),
        openNow: hours.length > 0 ? isOpenAt(hours) : false,
      });
      this.manualCloseRaw.set(null);
      this.msg.set('Shop reopened.');
    } catch {
      this.err.set('Could not reopen the shop. Try again.');
    }
    this.shopBusy.set(false);
  }

  stageNewPhoto(event: Event) {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0] ?? null;
    this.itemErr.set('');
    if (!file) return;
    const problem = validateMenuPhoto(file);
    if (problem) {
      this.itemErr.set(problem);
      if (input) input.value = '';
      return;
    }
    this.newItem.update(i => ({ ...i, photoFile: file }));
    if (input) input.value = '';
  }

  clearNewPhoto() {
    this.newItem.update(i => ({ ...i, photoFile: null }));
  }

  async addItem() {
    const draft = this.newItem();
    this.itemErr.set('');
    const price = Number(draft.price);
    if (!draft.name.trim()) { this.itemErr.set('Enter the item name.'); return; }
    if (draft.price === '' || !Number.isFinite(price) || price < 0) {
      this.itemErr.set('Enter a valid price.');
      return;
    }
    if (draft.photoFile) {
      const problem = validateMenuPhoto(draft.photoFile);
      if (problem) { this.itemErr.set(problem); return; }
    }
    this.addingItem.set(true);
    try {
      const created = await this.restaurants.addItem(this.uid, {
        name: draft.name.trim(),
        description: draft.description.trim(),
        price,
        category: draft.category,
        addons: splitList(draft.addonsText),
        allergens: splitList(draft.allergensText),
      });
      let item = created;
      if (draft.photoFile) {
        try {
          const photo = await this.photos.uploadMenuPhoto(this.uid, created.id, draft.photoFile);
          await this.restaurants.setItemPhoto(this.uid, created.id, photo);
          item = { ...created, photo };
        } catch (e) {
          console.warn('[dashboard] menu photo upload failed', e);
          this.itemErr.set(
            `The dish was added, but its photo did not upload. ${describePhotoUploadError(e)}`,
          );
        }
      }
      this.menu.update(list => [...list, item].sort(
        (a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name),
      ));
      this.newItem.set({
        name: '', description: '', price: '', category: draft.category, addonsText: '', allergensText: '',
        photoFile: null,
      });
    } catch {
      this.itemErr.set('Could not add the item. Try again.');
    }
    this.addingItem.set(false);
  }

  async removeItem(item: MenuItem) {
    try {
      await this.restaurants.deleteItem(this.uid, item.id);
      this.menu.update(list => list.filter(m => m.id !== item.id));
    } catch {
      this.itemErr.set('Could not delete the item. Try again.');
    }
  }

  async setItemAvailable(item: MenuItem, available: boolean) {
    this.menu.update(list => list.map(m => (m.id === item.id ? { ...m, available } : m)));
    try {
      await this.restaurants.setItemAvailable(this.uid, item.id, available);
    } catch {
      this.itemErr.set('Could not update availability. Try again.');
      this.menu.update(list => list.map(m => (m.id === item.id ? { ...m, available: !available } : m)));
    }
  }

  async replaceItemPhoto(item: MenuItem, event: Event) {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0] ?? null;
    this.itemErr.set('');
    if (!file) return;
    const problem = validateMenuPhoto(file);
    if (problem) {
      this.itemErr.set(problem);
      if (input) input.value = '';
      return;
    }
    this.uploadingPhoto.update(state => ({ ...state, [item.id]: true }));
    try {
      const photo = await this.photos.uploadMenuPhoto(this.uid, item.id, file);
      await this.restaurants.setItemPhoto(this.uid, item.id, photo);
      this.menu.update(list => list.map(m => (m.id === item.id ? { ...m, photo } : m)));
    } catch (e) {
      console.warn('[dashboard] menu photo replacement failed', e);
      this.itemErr.set(describePhotoUploadError(e));
    }
    this.uploadingPhoto.update(state => ({ ...state, [item.id]: false }));
    if (input) input.value = '';
  }

  // ---------- promotions ----------

  patchPromo(patch: Partial<Omit<Promotion, 'id'>>) {
    this.newPromo.update(p => ({ ...p, ...patch }));
  }

  toMs(value: string | number | null | undefined) {
    if (!value) return Date.now();
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : Date.now();
  }

  /** Promotions store epoch milliseconds, but ion-datetime only parses ISO 8601. */
  toIso(ms: number | null | undefined): string {
    return ms ? new Date(ms).toISOString() : '';
  }

  formatDate(ms: number) {
    return ms ? new Date(ms).toLocaleDateString() : '—';
  }

  /** Relative label on a review card; formatDate stays the tooltip. */
  readonly timeAgo = timeAgo;
  readonly isoDate = (ms: number) => new Date(ms).toISOString();

  async addPromo() {
    const draft = this.newPromo();
    this.promoErr.set('');
    if (!draft.title.trim()) { this.promoErr.set('Enter a promotion title.'); return; }
    if (draft.endAt < draft.startAt) { this.promoErr.set('The end date must be after the start date.'); return; }

    this.addingPromo.set(true);
    try {
      const saved = await this.restaurants.addPromotion(this.uid, {
        ...draft,
        title: draft.title.trim(),
        discount: draft.discount.trim(),
        foodItem: draft.foodItem.trim(),
        terms: draft.terms.trim(),
      });
      this.promos.set([saved, ...this.promos()].sort((a, b) => b.startAt - a.startAt));
      this.newPromo.update(p => ({
        ...p, title: '', discount: '', foodItem: '', terms: '',
        startAt: Date.now(), endAt: Date.now() + 7 * 864e5,
      }));
    } catch {
      this.promoErr.set('Could not add the promotion. Try again.');
    }
    this.addingPromo.set(false);
  }

  async removePromo(promo: Promotion) {
    this.promos.update(list => list.filter(p => p.id !== promo.id));
    try {
      await this.restaurants.deletePromotion(this.uid, promo.id);
      if (!this.promos().length) await this.restaurants.clearPromoBadge(this.uid);
    } catch {
      this.promoErr.set('Could not delete the promotion. Try again.');
    }
  }

  // ---------- bookings ----------

  async approveReservation(r: Reservation): Promise<void> {
    await this.settleBooking(r, 'approved', 'Reservation approved.');
  }

  async declineReservation(r: Reservation): Promise<void> {
    await this.settleBooking(r, 'declined', 'Reservation declined.');
  }

  /**
   * One write path for both owner decisions. Buttons only render on pending
   * rows, and the guards make a double tap harmless: a late transition never
   * overwrites a newer status, and the rules refuse it independently.
   */
  private async settleBooking(r: Reservation, to: 'approved' | 'declined', okMsg: string) {
    if (this.reservationBusy() === r.id || r.status !== 'pending') return;
    this.reservationBusy.set(r.id);
    this.reservationMsg.set('');
    this.reservationErr.set('');
    try {
      if (to === 'approved') await this.reservationSvc.approve(this.uid, r.id);
      else await this.reservationSvc.decline(this.uid, r.id);
      this.reservations.update(list =>
        list.map(x => (x.id === r.id ? { ...r, status: to, updatedAt: Date.now() } : x)),
      );
      this.reservationMsg.set(okMsg);
    } catch {
      // The server owns the state machine; a refusal means the booking moved
      // on, so the copy stays generic rather than naming a transition.
      this.reservationErr.set('Could not update that reservation. It may already have changed.');
    } finally {
      this.reservationBusy.set(null);
    }
  }

  async setReservationEnabled(value: boolean): Promise<void> {
    // Optimistic: [checked] is one-way from the signal, so only an actual
    // value change pushes the toggle back after a refused write.
    const prev = this.reservationEnabled();
    this.reservationEnabled.set(value);
    try {
      await this.restaurants.setReservationEnabled(this.uid, value);
    } catch {
      this.reservationEnabled.set(prev);
      this.reservationErr.set('Could not save that setting.');
    }
  }

  /** The same words the customer reads, so both sides never disagree. */
  statusLabel(status: ReservationStatus): string {
    return reservationStatusLabel(status);
  }

  slotLabel(r: Reservation): string {
    return reservationSlotLabel(r);
  }

  // ---------- reviews ----------

  setReply(id: string, text: string) {
    this.replies.update(r => ({ ...r, [id]: text }));
  }

  async sendReply(review: Review) {
    const text = (this.replies()[review.id] ?? '').trim();
    this.reviewErr.set('');
    if (!text) { this.reviewErr.set('Write a reply first.'); return; }
    try {
      // The document id is the author's uid, which is what replyToReview addresses.
      await this.restaurants.replyToReview(this.uid, review.authorId, text);
      this.reviews.update(list => list.map(r => (r.id === review.id ? { ...r, reply: text } : r)));
    } catch {
      this.reviewErr.set('Could not post the reply. Try again.');
    }
  }

  /**
   * Files a report about one review. This opens an admin queue entry and changes
   * nothing about the review's visibility — the owner cannot remove it, and the
   * rules refuse that write. Only an admin acts on the queue.
   */
  async reportReview(review: Review, reason: string) {
    this.reviewErr.set('');
    try {
      await this.reviewReports.file(
        { id: this.uid, name: this.form().name || 'This restaurant' },
        review, reason,
      );
      this.reportedReviewIds.update(set => new Set(set).add(review.authorId));
    } catch {
      this.reviewErr.set('Could not file the report. Try again later.');
    }
  }

  readonly reportReviewBusy = signal(false);

  isReported(review: Review): boolean {
    return this.reportedReviewIds().has(review.authorId);
  }

  /** A blank selection means the picker was opened and dismissed, not a report. */
  async onPickReportReason(review: Review, reason: string) {
    if (!reason) return;
    this.reportReviewBusy.set(true);
    try {
      await this.reportReview(review, reason);
    } finally {
      this.reportReviewBusy.set(false);
    }
  }

  viewMap() {
    this.router.navigateByUrl('/tabs/discover');
  }

  async logout() {
    await this.auth.logout();
    this.router.navigateByUrl('/login', { replaceUrl: true });
  }
}
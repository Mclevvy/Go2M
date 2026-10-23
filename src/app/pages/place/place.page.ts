import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import {
  IonHeader, IonToolbar, IonTitle, IonContent, IonButtons, IonBackButton, IonIcon,
  IonButton, IonChip, IonTextarea, IonDatetime, IonInput,
  IonAlert, IonLabel, IonSelect, IonSelectOption,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  calendarOutline, callOutline, chatbubbleEllipsesOutline, checkmarkCircle, closeOutline,
  fastFoodOutline, flagOutline,
  happyOutline, heart, heartOutline, imageOutline, locationOutline, navigateOutline,
  pricetagOutline, restaurantOutline, shareOutline, sparklesOutline, star, starOutline,
  thumbsUpOutline, timeOutline,
} from 'ionicons/icons';
import {
  aspectIsPublic, MenuItem, Place, REPORT_REASONS, Review, REVIEW_TAGS, ReviewDraft,
  canReviewListing, reviewAverages, reviewTagIcon, DishFavorite,
  MAX_REVIEW_PHOTOS, reviewPhotos,
  clampPartySize, reservationProblem, reservationSlotEnd, reservationSlotStart, RESERVATION_WINDOW_DAYS,
} from '../../models/place.model';
import { describeOpeningHours } from '../../models/hours.util';
import { timeAgo } from '../../models/notification.model';
import { LoaderComponent } from '../../components/loader/loader.component';
import { EmptyComponent } from '../../components/empty/empty.component';
import { RestaurantService } from '../../services/restaurant.service';
import { ReservationService } from '../../services/reservation.service';
import { MessageService } from '../../services/message.service';
import { LocationService } from '../../services/location.service';
import { UserDataService } from '../../services/user-data.service';
import { AuthService } from '../../services/auth.service';
import { AnalyticsService } from '../../services/analytics.service';
import { distanceMeters, formatDistance } from '../../services/geo.util';
import {
  PhotoService, describePhotoUploadError, validateMenuPhoto,
} from '../../services/photo.service';
import { Share } from '@capacitor/share';

// Aspects start unset rather than at 5 stars: a customer who never thought about
// service must not post a 5 for it, and an untouched score is stored as absent.
const emptyDraft = (): ReviewDraft => ({ rating: 5, tags: [], comment: '' });

/** Menu / Reviews / About. */
export type PlaceTab = 'menu' | 'reviews' | 'about';

const PROFILE_UNREADABLE =
  'Your profile could not be read, which blocks all writes. Sign out, then sign back in to repair it.';

/** How long the "Request sent" confirmation reads before the sheet closes itself. */
export const RESERVE_CLOSE_DELAY_MS = 1200;

/**
 * Turns a failed review write into something actionable.
 *
 * A bare catch here used to show one generic message for three very different
 * problems: a Firestore permission denial, a dropped connection, and a
 * client-side validation throw. Naming the cause is the difference between a
 * five-second fix and an afternoon of guessing.
 */
export function reviewPostError(error: unknown): string {
  const code = (error as { code?: string })?.code ?? '';
  if (code === 'permission-denied' || code === 'PERMISSION_DENIED') {
    const detail = (error as { detail?: string })?.detail;
    return detail ? `Firestore refused the write. ${detail}` : 'Firestore refused the write (permission-denied).';
  }
  if (code === 'unavailable' || code === 'deadline-exceeded' || code === 'network-request-failed') {
    return 'No connection to the server. Check your network and try again.';
  }
  if (code === 'unauthenticated') {
    return 'Your session expired. Sign in again to post your review.';
  }
  if ((error as Error)?.message === 'BAD_RATING') {
    return 'Every score must be between 1 and 5 stars.';
  }
  if ((error as Error)?.message === 'OWN_REVIEW') {
    return 'You cannot review this listing.';
  }
  return `Could not post your review${code ? ` (${code})` : ''}.`;
}

/**
 * The message for a review list that could not be read.
 *
 * The common cause is a ruleset older than this code, which refuses the read and
 * leaves the page showing a stored count above an empty tab. Saying so is the
 * difference between a customer reporting "the reviews vanished" and one who can
 * hand over the exact cause.
 */
export function reviewsLoadError(error: unknown): string {
  const code = (error as { code?: string })?.code ?? '';
  if (code === 'permission-denied' || code === 'PERMISSION_DENIED') {
    return 'Reviews could not be loaded. Firestore refused the read, which usually means the '
      + 'deployed ruleset is older than this app. Publish the current firestore.rules.';
  }
  if (code === 'unavailable' || code === 'deadline-exceeded' || code === 'network-request-failed') {
    return 'Reviews could not be loaded. Check your connection and try again.';
  }
  return `Reviews could not be loaded${code ? ` (${code})` : ''}.`;
}

/**
 * A table request being composed in the reserve sheet: date + time + party,
 * contact details, and an optional note for the owner.
 */
export interface ReservationDraft {
  date: string;
  time: string;
  partySize: number;
  contact: string;
  note: string;
}

const toDateKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Tomorrow at 18:00 for two, the common case; the contact comes from the
 * profile so the owner always has a way to reach the customer.
 */
export function initialReservationDraft(contact: string): ReservationDraft {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  return { date: toDateKey(tomorrow), time: '18:00', partySize: 2, contact, note: '' };
}

/**
 * Turns a refused reservation request into something actionable, in the
 * reviewPostError style: a rules refusal names the situation, a dropped
 * connection names the connection. Never leaks a Firestore code: a customer
 * cannot act on "(permission-denied)".
 */
export function reservePostError(error: unknown): string {
  const code = (error as { code?: string })?.code ?? '';
  if (code === 'permission-denied' || code === 'PERMISSION_DENIED') {
    return 'The restaurant could not take that request. It may not accept online requests right now — try another time or contact the restaurant directly.';
  }
  if (code === 'unavailable' || code === 'deadline-exceeded' || code === 'network-request-failed') {
    return 'No connection to the server. Check your network and try again.';
  }
  if (code === 'unauthenticated') {
    return 'Your session expired. Sign in again to request a table.';
  }
  if ((error as Error)?.message === 'PAST_SLOT') {
    return 'That time already passed. Pick a later slot.';
  }
  if ((error as Error)?.message === 'OWN_BOOKING') {
    return 'You cannot book your own restaurant.';
  }
  return 'Could not send your request. Try again in a bit.';
}

@Component({
  selector: 'app-place',
  templateUrl: 'place.page.html',
  styleUrls: ['place.page.scss'],
  imports: [
    FormsModule, IonHeader, IonToolbar, IonTitle, IonContent, IonButtons, IonBackButton, IonIcon,
    IonButton, IonChip, IonTextarea, IonDatetime, IonInput, IonAlert, IonLabel,
    IonSelect, IonSelectOption, LoaderComponent, EmptyComponent,
  ],
})
export class PlacePage implements OnInit {
  readonly place = signal<Place | undefined>(undefined);
  readonly groups = signal<{ name: string; items: MenuItem[] }[]>([]);
  readonly reviews = signal<Review[]>([]);
  readonly reviewSort = signal<'newest' | 'highest' | 'lowest'>('newest');
  readonly tab = signal<PlaceTab>('menu');

  readonly tagIcon = reviewTagIcon;
  readonly loading = signal(true);
  readonly formatDistance = formatDistance;

  readonly reviewTags = REVIEW_TAGS;
  readonly reportInputs = REPORT_REASONS.map(r => ({ type: 'radio', label: r, value: r }));
  readonly reportButtons = [
    { text: 'Cancel', role: 'cancel' },
    {
      text: 'Send report',
      handler: (data: any) => {
        void this.sendReport(data);
        return true;
      },
    },
  ];
  /** The mandatory overall score. */
  readonly scoreRows = [
    { key: 'rating', label: 'Overall' },
  ] as const;

  /**
   * The optional aspects, each with its own "how many people rated this" count.
   * Shown only above the floor, so one enthusiastic customer cannot present a 5.0
   * as a fact about the restaurant.
   */
  readonly aspectRows = computed(() => {
    const a = this.averages();
    return [
      { key: 'food', label: 'Food', average: a.food, count: a.foodCount },
      { key: 'service', label: 'Service', average: a.service, count: a.serviceCount },
      { key: 'value', label: 'Value', average: a.value, count: a.valueCount },
    ].filter(row => aspectIsPublic(row.count));
  });

  /** The optional aspect inputs in the write form, in display order. */
  readonly aspectInputs = [
    { key: 'food', label: 'Food' },
    { key: 'serviceRating', label: 'Service' },
    { key: 'valueRating', label: 'Value' },
  ] as const;

  readonly sortedReviews = computed(() => {
    const list = [...this.reviews()];
    if (this.reviewSort() === 'highest') return list.sort((a, b) => b.rating - a.rating || b.createdAt - a.createdAt);
    if (this.reviewSort() === 'lowest') return list.sort((a, b) => a.rating - b.rating || b.createdAt - a.createdAt);
    return list.sort((a, b) => b.createdAt - a.createdAt);
  });

  setTab(tab: PlaceTab) {
    this.tab.set(tab);
  }

  /** Whether this review was edited, for the public "Edited <date>" label. */
  isEdited(review: Review): boolean {
    return (review.editCount ?? 0) > 0 && !!review.updatedAt;
  }

  readonly editedLabel = (review: Review) =>
    `Edited ${new Date(review.updatedAt ?? review.createdAt).toLocaleDateString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric',
    })}`;

  readonly draft = signal<ReviewDraft>(emptyDraft());
  readonly hoursLabel = computed(() => describeOpeningHours(this.place()?.hours ?? []));
  readonly isOwnListing = computed(() => {
    const id = this.place()?.id;
    const uid = this.auth.user()?.uid;
    return !!id && !!uid && id === uid;
  });
  /**
   * Restaurant accounts never save — places or dishes. Unknown role
   * (signed-in, profile loading) hides until it resolves; signed-out keeps
   * every heart and the template hides (not disables).
   */
  readonly canSave = computed(() => {
    const role = this.auth.role();
    if (role) return role !== 'restaurant';
    return !this.auth.user();
  });
  /**
   * "Message owner" is for customers on someone else's listing: the messaging spec
   * keeps restaurants from starting threads, and an owner's own page has nobody to
   * message. The button renders inside the loaded-place branch, so isOwnListing()
   * always has an id to compare when this is read.
   */
  readonly canMessage = computed(() =>
    !!this.auth.user() && this.auth.role() !== 'restaurant' && !this.isOwnListing());
  readonly messageBusy = signal(false);
  readonly messageErr = signal('');
  readonly reviewMsg = signal('');
  readonly reviewErr = signal('');
  /**
   * Why the review list could not be read. Kept apart from reviewErr, which
   * reports a failed *write* from the form. Without this the load used to swallow
   * the error into an empty list, which is indistinguishable from a restaurant
   * nobody has reviewed.
   */
  readonly reviewsLoadErr = signal('');
  readonly posting = signal(false);
  /** Set while the form is rewriting an existing review rather than adding one. */
  readonly editingReviewId = signal<string | null>(null);
  readonly editPromptOpen = signal(false);
  /** Photos staged for the next place review, uploaded on submit. */
  readonly reviewPhotoFiles = signal<File[]>([]);
  readonly reviewPhotoPreviews = signal<string[]>([]);
  readonly reportOpen = signal(false);

  // ---------- reservations ----------

  readonly reserveOpen = signal(false);
  readonly reserve = signal<ReservationDraft>(initialReservationDraft(''));
  readonly reserveErr = signal('');
  readonly reserveOk = signal('');
  readonly reserving = signal(false);
  /** The first problem with the draft, or '' when it can be requested. */
  readonly reserveProblem = computed(() =>
    reservationProblem({ ...this.reserve(), hours: this.place()?.hours ?? [], now: Date.now() }) ?? '',
  );
  /** The date picker's bookable window: today through now + 90 days. */
  readonly reserveMinDate = toDateKey(new Date());
  readonly reserveMaxDate = toDateKey(new Date(Date.now() + RESERVATION_WINDOW_DAYS * 86_400_000));

  /**
   * The owner opted in and the viewer is a customer. Absent reservationEnabled
   * means off, so no existing listing shows a Reserve button.
   */
  canReserve(): boolean {
    const p = this.place();
    return !!p && p.reservationEnabled === true && canReviewListing(p.id, this.auth.user()?.uid);
  }

  openReserve(): void {
    if (!this.canReserve()) return;
    this.reserve.set(initialReservationDraft(this.auth.user()?.email ?? ''));
    this.reserveErr.set('');
    this.reserveOk.set('');
    this.reserveOpen.set(true);
  }

  closeReserve(): void {
    // Deferred like closeDish: removing the overlay mid-dispatch would let this
    // same tap reach the Reserve button underneath and reopen the sheet.
    setTimeout(() => this.reserveOpen.set(false));
  }

  patchReserve(patch: Partial<ReservationDraft>): void {
    this.reserve.update(d => ({ ...d, ...patch, partySize: clampPartySize(patch.partySize ?? d.partySize) }));
  }

  bumpParty(delta: 1 | -1): void {
    this.patchReserve({ partySize: this.reserve().partySize + delta });
  }

  async submitReserve(): Promise<void> {
    // The second tap of a double submit lands here while the first is in
    // flight; the deterministic doc id makes it the same request, so dropping
    // it is correct rather than merely convenient.
    if (this.reserving() || !this.canReserve()) return;
    // Every reservation rule calls isEnabled(), which does get(users/{uid}). A missing
    // or unreadable profile doc (or a suspension) fails that lookup, and Firestore reports
    // it as permission-denied. Say so before the write, the way submitReview does.
    if (this.auth.needsProfile()) {
      this.reserveErr.set(PROFILE_UNREADABLE);
      return;
    }
    if (this.auth.disabled()) {
      this.reserveErr.set('Your account has been suspended, which blocks new requests. Contact support to restore it.');
      return;
    }
    const problem = this.reserveProblem();
    if (problem) {
      this.reserveErr.set(problem);
      return;
    }
    const place = this.place()!;
    const user = this.auth.user()!;
    const draft = this.reserve();
    // Overlap guard: same customer, same restaurant, live booking, intersecting
    // slot. Different doc ids, so the deterministic {uid}_{slotStart} id cannot
    // catch this, and the rules have no collection queries to catch it either —
    // hence client-side, and hence no rules change. A tampered client can bypass
    // it; the owner eyeballs clashes (v1 capacity model). Abutting slots
    // (end == start) are back-to-back, not overlapping.
    const slotStart = reservationSlotStart(draft.date, draft.time)!;
    const slotEnd = reservationSlotEnd(slotStart);
    // The flag goes up before the guard read: the second tap of a double
    // submit lands while the first is still awaiting listMine, and must drop.
    this.reserving.set(true);
    try {
      const clash = (await this.reservations.listMine(user.uid)).some(r =>
        r.restaurantId === place.id
        && (r.status === 'pending' || r.status === 'approved')
        && slotStart < r.slotEnd && r.slotStart < slotEnd);
      if (clash) {
        this.reserveErr.set('You already have a booking at this restaurant around that time. Pick a different time.');
        return;
      }
      await this.reservations.create({
        restaurantId: place.id,
        customerUid: user.uid,
        customerName: this.auth.displayName(),
        contact: draft.contact,
        partySize: draft.partySize,
        slotStart,
        note: draft.note,
      });
      this.reserveErr.set('');
      this.reserveOk.set('Request sent. The restaurant will confirm.');
      // The confirmation must read before the sheet goes away, so the close is
      // deferred past it through the same closeReserve (which itself defers, so
      // this tap can never leak through to the Reserve button underneath).
      setTimeout(() => this.closeReserve(), RESERVE_CLOSE_DELAY_MS);
    } catch (e) {
      this.reserveOk.set('');
      this.reserveErr.set(reservePostError(e));
    } finally {
      this.reserving.set(false);
    }
  }

  /** The dish whose detail sheet is open. Single top-level overlay (see template). */
  readonly selectedDish = signal<MenuItem | null>(null);
  readonly expandedPhoto = signal<string | null>(null);
  readonly maxReviewPhotos = MAX_REVIEW_PHOTOS;
  /** Every photo on a review, so older single-photo documents still render. */
  readonly photosOf = reviewPhotos;
  /** "just now" / "3h ago" / "12 Mar 2026", reused from the notification model. */
  readonly timeAgo = timeAgo;
  /** Machine-readable value for the time element. */
  readonly isoDate = (ms: number) => new Date(ms).toISOString();
  /** Exact date for the tooltip, where the relative label is too coarse. */
  readonly fullDate = (ms: number) =>
    new Date(ms).toLocaleString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    });

  /** One source of truth for every average on this page. */
  readonly averages = computed(() => reviewAverages(this.reviews()));
  readonly average = computed(() => this.averages().overall);

  /**
   * The signed-in customer's own review of this restaurant, if they wrote one.
   * There is exactly one per customer, so there is no selection to make.
   */
  readonly myReview = computed<Review | null>(() => {
    const uid = this.auth.user()?.uid;
    if (!uid) return null;
    return this.reviews().find(r => r.authorId === uid) ?? null;
  });

  readonly editButtons = [
    { text: 'Keep as is', role: 'cancel' },
    {
      text: 'Edit my review',
      handler: () => {
        const existing = this.myReview();
        if (existing) this.startEditing(existing);
        // Ionic dismisses the alert only when the handler returns true; false
        // leaves it on screen. didDismiss also fires for the cancel button, so
        // the choice has to be acted on here or "Keep as is" would open the
        // editor anyway.
        return true;
      },
    },
  ];

  /** Loads an existing review into the form so posting rewrites it deliberately. */
  startEditing(review: Review) {
    this.editingReviewId.set(review.authorId || review.id);
    this.draft.set({
      rating: review.rating,
      // An aspect the customer skipped comes back unset, not as a guess.
      food: review.food ?? 0,
      serviceRating: review.serviceRating ?? 0,
      valueRating: review.valueRating ?? 0,
      tags: [...review.tags],
      comment: review.comment,
    });
    this.tab.set('reviews');
    this.reviewErr.set('');
    this.reviewMsg.set('Editing your review. Update it, then save.');
  }

  /**
   * Sets or clears one optional aspect. 0 means "not rated", which the service
   * stores as an absent field rather than a zero, so it drops out of the average.
   */
  setAspect(key: 'food' | 'serviceRating' | 'valueRating', value: number) {
    this.draft.update(d => ({ ...d, [key]: this.aspectValue(key) === value ? 0 : value }));
  }

  aspectValue(key: string): number {
    return (this.draft()[key as keyof ReviewDraft] as number) ?? 0;
  }

  /**
   * Stored aggregates go stale between recounts, so prefer the live average
   * whenever reviews actually loaded; otherwise fall back to the stored value.
   */
  readonly displayRating = computed(() => this.average() || this.place()?.rating || 0);
  readonly displayRatingCount = computed(() =>
    this.averages().count > 0 ? this.averages().count : (this.place()?.ratingCount || 0));
  readonly displayStars = computed(() => Math.round(this.displayRating()));

  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private restaurants = inject(RestaurantService);
  private reservations = inject(ReservationService);
  private messages = inject(MessageService);
  private analytics = inject(AnalyticsService);
  private loc = inject(LocationService);
  private userData = inject(UserDataService);
  private auth = inject(AuthService);
  private photos = inject(PhotoService);

  constructor() {
    addIcons({ calendarOutline, callOutline, chatbubbleEllipsesOutline, checkmarkCircle, fastFoodOutline, flagOutline, happyOutline, heart, heartOutline, imageOutline, locationOutline, navigateOutline, pricetagOutline, restaurantOutline, shareOutline, sparklesOutline, star, starOutline, thumbsUpOutline, timeOutline, closeOutline });
  }
  isFavorite() {
    const p = this.place();
    return !!p && this.userData.isFavorite(p.id);
  }

  initialOf(name: string) {
    return (name.trim().charAt(0) || 'G').toUpperCase();
  }

  toggleFavorite() {
    if (!this.canSave()) return;
    const p = this.place();
    if (p) void this.userData.toggleFavorite(p);
  }

  /**
   * Native share sheet on device, web Share API or clipboard on desktop.
   * A listing without an id has no shareable URL, so it shares text only
   * rather than a broken link. Dismissals and missing APIs fall through
   * silently instead of crashing.
   */
  async share(): Promise<void> {
    const p = this.place();
    if (!p) return;
    const url = p.id ? `${location.origin}/tabs/place/${p.id}` : '';
    const text = p.tags.length ? `${p.name} — ${p.tags.join(', ')}` : p.name;
    try {
      await Share.share({ title: p.name, text, ...(url ? { url } : {}), dialogTitle: p.name });
      return;
    } catch { /* native share unavailable or dismissed; try the web fallbacks */ }
    if (navigator.share) {
      try {
        await navigator.share({ title: p.name, text, ...(url ? { url } : {}) });
        return;
      } catch { /* dismissed or failed; fall through to clipboard */ }
    }
    try {
      await navigator.clipboard?.writeText(url ? `${text} — ${url}` : text);
    } catch { /* clipboard unavailable; nothing left to try */ }
  }

  // ---------- messaging ----------

  /**
   * Opens (or starts) the one thread with this restaurant's owner and goes straight
   * to the chat. A refused create is reported here and the customer stays put, per
   * the messaging spec — navigating would open a thread nobody can read.
   */
  async messageOwner(): Promise<void> {
    const p = this.place();
    if (!p || this.messageBusy()) return;
    this.messageBusy.set(true);
    this.messageErr.set('');
    try {
      const id = await this.messages.getOrCreateConversation(p.id);
      // getOrCreateConversation reports a refusal in err() instead of throwing.
      if (this.messages.err()) {
        this.messageErr.set(this.messages.err());
        return;
      }
      await this.router.navigate(['/tabs/messages', id]);
    } catch {
      // NOT_SIGNED_IN is the only throw left on that path.
      this.messageErr.set('Could not start the conversation. Try again.');
    } finally {
      this.messageBusy.set(false);
    }
  }

  // ---------- reviews ----------

  setScore(key: 'rating', value: number) {
    this.draft.update(d => ({ ...d, [key]: value }));
  }

  scoreOf(key: string) {
    return this.draft()[key as keyof ReviewDraft] as number;
  }

  toggleTag(tag: string) {
    this.draft.update(d => ({
      ...d,
      tags: d.tags.includes(tag) ? d.tags.filter(t => t !== tag) : [...d.tags, tag],
    }));
  }

  /**
   * Stages photos for the place review. Adds to whatever is already staged and
   * refuses the batch outright once the cap is reached, so one oversized pick
   * cannot silently drop the earlier photos.
   */
  stageReviewPhoto(event: Event) {
    this.stagePhotos(event, this.reviewPhotoFiles, this.reviewPhotoPreviews, this.reviewErr);
  }

  removeReviewPhoto(index: number) {
    this.removePhoto(index, this.reviewPhotoFiles, this.reviewPhotoPreviews);
  }

  clearReviewPhoto() {
    this.clearPhotos(this.reviewPhotoPreviews);
    this.reviewPhotoFiles.set([]);
  }

  /** Shared staging: validate, cap, and append previews. */
  private stagePhotos(
    event: Event,
    files: ReturnType<typeof signal<File[]>>,
    previews: ReturnType<typeof signal<string[]>>,
    err: ReturnType<typeof signal<string>>,
  ) {
    const input = event.target as HTMLInputElement | null;
    const picked = Array.from(input?.files ?? []);
    if (input) input.value = '';
    err.set('');
    if (!picked.length) return;
    const room = MAX_REVIEW_PHOTOS - files().length;
    if (room <= 0) {
      err.set(`You can attach up to ${MAX_REVIEW_PHOTOS} photos.`);
      return;
    }
    const accepted: File[] = [];
    for (const file of picked) {
      if (accepted.length >= room) break;
      const problem = validateMenuPhoto(file);
      if (problem) {
        err.set(`${problem} The other photos were still added.`);
        continue;
      }
      accepted.push(file);
    }
    if (!accepted.length) return;
    previews.update(list => [...list, ...accepted.map(f => URL.createObjectURL(f))]);
    files.update(list => [...list, ...accepted]);
  }

  private removePhoto(
    index: number,
    files: ReturnType<typeof signal<File[]>>,
    previews: ReturnType<typeof signal<string[]>>,
  ) {
    previews.update(list => {
      const url = list[index];
      this.revokePreview(url ?? null);
      return list.filter((_, i) => i !== index);
    });
    files.update(list => list.filter((_, i) => i !== index));
  }

  private clearPhotos(previews: ReturnType<typeof signal<string[]>>) {
    for (const url of previews()) this.revokePreview(url);
    previews.set([]);
  }

  private revokePreview(url: string | null) {
    if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
  }

  /** Leaves edit mode and puts the blank form back. */
  cancelEdit() {
    this.editingReviewId.set(null);
    this.draft.set(emptyDraft());
    this.clearReviewPhoto();
    this.reviewMsg.set('');
    this.reviewErr.set('');
  }

  onEditPromptDismissed() {
    this.editPromptOpen.set(false);
  }

  async submitReview() {
    const p = this.place();
    const user = this.auth.user();
    if (!p || !user) return;
    // Two overlapping calls archive a revision and then race editCount; the loser
    // gets permission-denied on a review that actually saved.
    if (this.posting()) return;
    // Every review rule calls isEnabled(), which does get(users/{uid}). A missing
    // or unreadable profile doc makes that lookup error, and Firestore reports it
    // as permission-denied. Say so plainly instead of blaming the rules.
    if (this.auth.needsProfile()) {
      this.reviewErr.set(PROFILE_UNREADABLE);
      return;
    }
    if (this.auth.disabled()) {
      this.reviewErr.set('Your account has been suspended, which blocks new reviews. Contact support to restore it.');
      return;
    }
    if (!canReviewListing(p.id, user.uid)) {
      this.reviewErr.set('Owners cannot review their own restaurant.');
      return;
    }
    // One review per customer, so posting again replaces their words. Ask first, then
    // let them edit, rather than quietly discarding what they wrote before.
    const existing = this.myReview();
    if (existing && this.editingReviewId() !== existing.id) {
      this.editPromptOpen.set(true);
      return;
    }
    this.reviewErr.set('');
    this.reviewMsg.set('');
    this.posting.set(true);
    const wasEditing = this.editingReviewId() === existing?.id;
    try {
      const staged = this.reviewPhotoFiles();
      let photoUrls: string[] = [];
      if (staged.length) {
        try {
          photoUrls = await this.photos.uploadReviewPhotos(user.uid, p.id, staged);
        } catch (e) {
          console.warn('[place] review photo upload failed', e);
          this.posting.set(false);
          this.reviewErr.set(describePhotoUploadError(e));
          return;
        }
      }
      const result = await this.restaurants.addReview(
        p.id, user.uid, this.auth.displayName(), this.draft(), photoUrls,
      );
      // Reset the form first so a slow list refresh can
      // never leave a submitted review sitting in the box to be posted twice.
      this.draft.set(emptyDraft());
      this.editingReviewId.set(null);
      this.clearReviewPhoto();
      this.reviewMsg.set(
        result.edited
          ? 'Your review is updated. Your previous version was archived for moderation.'
          : 'Thanks for reviewing!',
      );
      // Refresh the list on its own. If the review is stored but the list read is
      // refused, that is not a failed post and must not report itself as one.
      this.restaurants.getReviews(p.id)
        .then(list => this.reviews.set(list))
        .catch(e => console.warn('[place] review saved but list refresh failed', e));
    } catch (e) {
      this.reviewErr.set(reviewPostError(e));
    }
    this.posting.set(false);
  }

  // ---------- reporting ----------

  openReport() {
    this.reportOpen.set(true);
  }

  async sendReport(data: any) {
    const place = this.place();
    if (!place) return;
    // An alert with only radio inputs hands the button handler the selected value
    // itself, not an object with a `value` property.
    const reason = typeof data === 'string' && data ? data : (data?.value ?? REPORT_REASONS[0]);
    try {
      await this.restaurants.reportPlace(place, reason, this.auth.user()?.uid ?? null);
      this.reviewMsg.set('Report sent. Thank you for helping keep Go2M accurate.');
    } catch {
      this.reviewErr.set('Could not send the report. Try again later.');
    }
  }

  async ngOnInit() {
    const id = this.route.snapshot.paramMap.get('id') ?? '';
    // A refused read is not an empty list. Coercing it to one is what let a stale
    // stored ratingCount sit above a Reviews tab with no cards and no explanation,
    // so the failure is reported instead of hidden.
    const reviewsRead = this.restaurants.getReviews(id).then(
      list => ({ list, error: '' }),
      (e: unknown) => {
        console.warn('[place] could not read reviews for', id, e);
        return { list: [] as Review[], error: reviewsLoadError(e) };
      },
    );
    try {
      const [place, menu, pos, reviews] = await Promise.all([
        this.restaurants.getById(id),
        this.restaurants.getMenu(id).catch(e => {
          console.warn('[place] could not read menu for', id, e);
          return [] as MenuItem[];
        }),
        this.loc.getPosition().catch(() => null),
        reviewsRead,
      ]);
      this.reviews.set(reviews.list);
      this.reviewsLoadErr.set(reviews.error);
      if (place) {
        if (pos) place.distanceM = distanceMeters(pos, { lat: place.lat, lng: place.lng });
        this.place.set(place);
        void this.userData.recordView(place);
        void this.analytics.recordView(id);
        const map = new Map<string, MenuItem[]>();
        for (const item of menu) map.set(item.category, [...(map.get(item.category) ?? []), item]);
        this.groups.set([...map].map(([name, items]) => ({ name, items })));
      }
    } catch {
      // leave place undefined; the template shows the fallback message
    }
    this.loading.set(false);
  }

  directions() {
    const place = this.place();
    if (!place) return;
    window.open(
      `https://www.google.com/maps/dir/?api=1&destination=${place.lat},${place.lng}`,
      '_system',
    );
  }

  // ---------- dish detail and saves ----------

  toggleDish(item: MenuItem) {
    if (this.selectedDish()?.id === item.id) {
      this.closeDish();
      return;
    }
    this.selectedDish.set(item);
  }

  /** Explicit dismiss used by the backdrop tap and the close button. */
  closeDish() {
    // Deferred: removing the overlay synchronously would detach the
    // stopPropagation listeners mid-dispatch, letting this same tap reach
    // the dish card underneath and reopen the sheet instantly.
    setTimeout(() => this.selectedDish.set(null));
  }

  isDishFavorite(item: MenuItem): boolean {
    const place = this.place();
    return !!place && this.userData.isDishFavorite(place.id, item.id);
  }

  async toggleDishFavorite(item: MenuItem) {
    if (!this.canSave()) return;
    const place = this.place();
    if (!place) return;
    const dish: Omit<DishFavorite, 'key'> = {
      restaurantId: place.id,
      restaurantName: place.name,
      itemId: item.id,
      name: item.name,
      photo: item.photo ?? '',
      price: item.price,
    };
    await this.userData.toggleDishFavorite(dish);
  }
}

import {
  isManualCloseActive, OpeningPeriod, isOpenAt, normalizeOpeningHours,
} from './hours.util';

export type Role = 'customer' | 'restaurant' | 'admin';

export interface Review {
  id: string;
  authorId: string;
  authorName: string;
  /** Mandatory overall rating for the whole visit. */
  rating: number;
  /** Optional aspect scores. Absent means the customer did not rate that aspect. */
  food?: number;
  serviceRating?: number;
  valueRating?: number;
  tags: string[];
  comment: string;
  /** Optional customer photo, already downsampled and uploaded. */
  photo?: string;
  /** Every attached photo. `photo` stays the first one for older renderers. */
  photos?: string[];
  createdAt: number;
  /** Set by the first edit. Public cards show only the date, never the history. */
  updatedAt?: number;
  /** How many times this review has been edited. Names the revision document. */
  editCount?: number;
  reply?: string;
  repliedAt?: number;
}

/**
 * A past version of a review, kept privately for moderation. Only the author
 * writes these and only admins read them, so nothing renders this in the app.
 */
export interface ReviewRevision {
  id: string;
  rating: number;
  food?: number;
  serviceRating?: number;
  valueRating?: number;
  tags: string[];
  comment: string;
  createdAt: number;
  savedAt: number;
}

/** The caller's pointer to a review they wrote, for the My Reviews list. */
export interface MyReviewRef {
  restaurantId: string;
  restaurantName: string;
  rating: number;
  createdAt: number;
  updatedAt: number;
}

export const REVIEW_TAGS = ['Affordable', 'Good food', 'Friendly', 'Clean', 'Convenient'];

/** Ionicon paired with each review tag chip. */
export const REVIEW_TAG_ICONS: Record<string, string> = {
  Affordable: 'thumbs-up-outline',
  'Good food': 'fast-food-outline',
  Friendly: 'happy-outline',
  Clean: 'sparkles-outline',
  Convenient: 'location-outline',
};

export function reviewTagIcon(tag: string): string {
  return REVIEW_TAG_ICONS[tag] ?? 'pricetag-outline';
}

/**
 * A restaurant document ID is its owner's UID, so the owner is the one case
 * where the author and restaurant IDs are identical.
 */
export function canReviewListing(
  restaurantId: string | null | undefined,
  uid: string | null | undefined,
): boolean {
  return !!restaurantId && !!uid && restaurantId !== uid;
}

/**
 * Review documents are keyed by the author's uid at
 * restaurants/{rid}/reviews/{uid}, so ownership needs plain equality rather than
 * the string matching a composite id would need. Mirrors the rules, so client and
 * server agree.
 */
export function isOwnReviewDocId(docId: string, uid: string): boolean {
  return !!uid && !!docId && docId === uid;
}

/** The document id of a review revision is the edit count it was archived under. */
export function reviewRevisionId(editCount: number): string {
  return String(Math.max(0, Math.floor(Number(editCount) || 0)));
}

export interface Promotion {
  id: string;
  title: string;
  discount: string;
  foodItem: string;
  terms: string;
  startAt: number;
  endAt: number;
}

export interface ReviewDraft {
  rating: number;
  /** 0 means the customer skipped this aspect, which is stored as absent. */
  food?: number;
  serviceRating?: number;
  valueRating?: number;
  tags: string[];
  comment: string;
}

/** Ratings are 1-5 stars; 0 means absent (legacy/malformed doc). */
export function clampRating(value: unknown): number {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(5, Math.max(1, Math.round(n)));
}

/** Firestore rules cap the photos list at the same number. */
export const MAX_REVIEW_PHOTOS = 6;

/**
 * Normalises anything photo-shaped into the stored list: a bare string (older
 * docs and single-photo callers), a list, or nothing. Values are clamped to the
 * 1024-character URL the rules allow and trimmed to the cap so a tampered client
 * cannot blow up a document.
 */
export function photoList(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : typeof input === 'string' && input ? [input] : [];
  return raw
    .filter((u): u is string => typeof u === 'string' && !!u.trim())
    .map(u => u.trim().slice(0, 1024))
    .slice(0, MAX_REVIEW_PHOTOS);
}

/** Every photo on a review, so one renderer covers old single-photo docs too. */
export function reviewPhotos(r: { photo?: string; photos?: string[] } | null | undefined): string[] {
  return photoList(r?.photos?.length ? r.photos : r?.photo);
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** A dish kept in users/{uid}/dishFavorites so it survives menu edits. */
export interface DishFavorite {
  key: string;
  restaurantId: string;
  restaurantName: string;
  itemId: string;
  name: string;
  photo: string;
  price: number;
}

export function dishFavoriteKey(restaurantId: string, itemId: string): string {
  return `${restaurantId}_${itemId}`;
}

export const REPORT_REASONS = [
  'Wrong location',
  'Wrong menu',
  'Wrong price',
  'Restaurant closed',
  'Fake listing',
  'Inappropriate content',
] as const;

/**
 * Why a restaurant is reporting a customer's review. These describe the review
 * rather than the listing, so they are deliberately separate from REPORT_REASONS.
 */
export const REVIEW_REPORT_REASONS = [
  'Spam or advertising',
  'Abusive or hateful',
  'Private information',
  'Not about this restaurant',
  'Fake or misleading',
  'Copyrighted photo',
  'Other',
] as const;

export type ReviewReportReason = typeof REVIEW_REPORT_REASONS[number];

export interface ReviewReport {
  id: string;
  restaurantId: string;
  restaurantName: string;
  /** The review author's uid, which is also the review document id. */
  reviewId: string;
  authorId: string;
  authorName: string;
  reason: string;
  detail: string;
  status: 'open' | 'resolved';
  createdAt: number;
  resolvedAt?: number;
}

/**
 * One report per restaurant per review. The id shape means re-reporting overwrites
 * the restaurant's own report rather than adding a second queue entry, which also
 * lets the dashboard show a single "reported" state per review.
 */
export function reviewReportId(restaurantId: string, reviewId: string): string {
  return `${restaurantId}_${reviewId}`;
}

export function docToReviewReport(id: string, d: any): ReviewReport {
  return {
    id,
    restaurantId: d.restaurantId ?? '',
    restaurantName: d.restaurantName ?? '',
    reviewId: d.reviewId ?? '',
    authorId: d.authorId ?? '',
    authorName: d.authorName ?? 'Customer',
    reason: d.reason ?? '',
    detail: d.detail ?? '',
    status: d.status === 'resolved' ? 'resolved' : 'open',
    createdAt: toMillis(d.createdAt),
    resolvedAt: d.resolvedAt?.toMillis?.() ?? (typeof d.resolvedAt === 'number' ? d.resolvedAt : undefined),
  };
}

export interface UserPreferences {
  cravings: string[];
  maxPrice: number;
  maxDistance: number;
  openOnly: boolean;
  /** Set once the user finishes the welcome flow. */
  onboarded?: boolean;
  /** Set once the user completes the Decide flow and applies it to Discover. */
  decideCompleted?: boolean;
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  cravings: [],
  maxPrice: 0,
  maxDistance: 0,
  openOnly: false,
};

export interface Coords {
  lat: number;
  lng: number;
  /** Fix radius in meters; undefined when the platform does not report it. */
  accuracy?: number;
  /** True only for the hardcoded fallback centre, never for a real reading. */
  fallback?: boolean;
}

export interface MenuItem {
  id: string;
  name: string;
  description: string;
  price: number;
  category: string;
  available?: boolean;
  photo?: string;
  addons?: string[];
  allergens?: string[];
}

export interface Place {
  id: string;
  name: string;
  address: string;
  contact?: string;
  description: string;
  tags: string[];
  priceLevel: 1 | 2 | 3;
  /** Manual status is only a fallback for listings without a weekly schedule. */
  openNow: boolean;
  /** Weekly day ranges are the source of truth when present. */
  hours?: OpeningPeriod[];
  lat: number;
  lng: number;
  distanceM: number;
  rating?: number;
  ratingCount?: number;
  category?: string;
  logo?: string;
  coverPhoto?: string;
  promo?: string;
  createdAt?: number;
  /** Set by the admin console. Restaurants created before moderation existed are treated as approved. */
  status?: 'pending' | 'approved' | 'rejected' | 'suspended';
  verified?: boolean;
  /** Absent means the owner never turned reservations on, so the feature stays hidden. */
  reservationEnabled?: boolean;
}

export type PlaceInput = Omit<Place, 'id' | 'distanceM'>;

export const CRAVINGS = [
  'Filipino', 'Chicken', 'Burgers', 'Pizza', 'Noodles', 'Rice Meals', 'Steak',
  'Seafood', 'Coffee', 'Drinks', 'Dessert', 'Grill', 'Healthy',
  'Sisig', 'BBQ', 'Lechon', 'Silog', 'Merienda', 'Korean',
];

/** Ionicon per craving, used for the category tiles. */
export const CRAVING_ICON: Record<string, string> = {
  Filipino: 'filipino',
  Chicken: 'chicken',
  Burgers: 'fast-food-outline',
  Pizza: 'pizza-outline',
  Noodles: 'noodles',
  'Rice Meals': 'rice',
  Steak: 'steak',
  Seafood: 'fish-outline',
  Coffee: 'cafe-outline',
  Drinks: 'drinks',
  Dessert: 'ice-cream-outline',
  Grill: 'grill',
  Healthy: 'leaf-outline',
  Sisig: 'sisig',
  BBQ: 'bbq',
  Lechon: 'lechon',
  Silog: 'silog',
  Merienda: 'merienda',
  Korean: 'korean',
};

export const MENU_CATEGORIES = ['Featured', 'Meals', 'Burgers', 'Chicken', 'Drinks', 'Desserts', 'Others'];

export function docToPlace(id: string, d: any, distanceM = 0, now = new Date()): Place {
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
    lat: d.lat,
    lng: d.lng,
    distanceM,
    rating: clampRating(d.rating) || undefined,
    ratingCount: Math.max(0, Math.floor(Number(d.ratingCount) || 0)) || undefined,
    category: d.category ?? '',
    logo: d.logo ?? '',
    coverPhoto: d.coverPhoto ?? '',
    promo: d.promo ?? '',
    createdAt: d.createdAt?.toMillis?.() ?? (typeof d.createdAt === 'number' ? d.createdAt : undefined),
    status: d.status ?? 'approved',
    verified: !!d.verified,
    // Absent means off: no listing shows a Reserve button until its owner opts in.
    reservationEnabled: d.reservationEnabled === true,
  };
}

/** Turns a comma-separated owner field into a bounded Firestore array. */
export function splitList(value: string | null | undefined): string[] {
  if (!value) return [];
  return value
    .split(/[\n,]+/)
    .map(part => part.trim())
    .filter(Boolean)
    .slice(0, 20);
}

export function docToMenuItem(id: string, d: any): MenuItem {
  return {
    id,
    name: d.name ?? '',
    description: d.description ?? '',
    price: Number(d.price ?? 0),
    category: d.category ?? 'Meals',
    available: d.available !== false,
    photo: d.photo ?? '',
    addons: d.addons ?? [],
    allergens: d.allergens ?? [],
  };
}

export function docToReview(id: string, d: any): Review {
  const photos = photoList(d.photos?.length ? d.photos : d.photo);
  // An aspect the customer skipped stays undefined rather than falling back to the
  // overall rating. Defaulting it would invent a score nobody gave and would drag
  // the aspect average toward the overall one.
  const aspect = (value: unknown): number | undefined =>
    clampRating(value) || undefined;
  return {
    id,
    authorId: d.authorId ?? '',
    authorName: d.authorName ?? 'Customer',
    rating: clampRating(d.rating),
    food: aspect(d.food),
    serviceRating: aspect(d.serviceRating ?? d.service),
    valueRating: aspect(d.valueRating ?? d.value),
    tags: d.tags ?? [],
    comment: d.comment ?? '',
    photo: photos[0] ?? '',
    photos,
    createdAt: toMillis(d.createdAt),
    updatedAt: d.updatedAt?.toMillis?.() ?? (typeof d.updatedAt === 'number' ? d.updatedAt : undefined),
    editCount: Math.max(0, Math.floor(Number(d.editCount) || 0)),
    reply: d.reply ?? '',
    repliedAt: d.repliedAt?.toMillis?.() ?? (typeof d.repliedAt === 'number' ? d.repliedAt : undefined),
  };
}

export function docToMyReviewRef(id: string, d: any): MyReviewRef {
  return {
    restaurantId: id,
    restaurantName: d.restaurantName ?? '',
    rating: clampRating(d.rating),
    createdAt: toMillis(d.createdAt),
    updatedAt: toMillis(d.updatedAt ?? d.createdAt),
  };
}

export function docToReviewRevision(id: string, d: any): ReviewRevision {
  return {
    id,
    rating: clampRating(d.rating),
    food: clampRating(d.food) || undefined,
    serviceRating: clampRating(d.serviceRating) || undefined,
    valueRating: clampRating(d.valueRating) || undefined,
    tags: d.tags ?? [],
    comment: d.comment ?? '',
    createdAt: toMillis(d.createdAt),
    savedAt: toMillis(d.savedAt),
  };
}

function toMillis(value: unknown): number {
  const stamp = value as { toMillis?: () => number } | number | null | undefined;
  if (typeof stamp === 'number') return stamp;
  return typeof stamp?.toMillis === 'function' ? stamp.toMillis() : 0;
}

/**
 * An aspect is only worth showing once enough customers have rated it. Below the
 * floor a single 5-star review would otherwise read as a fact about the restaurant.
 * Owners see the true numbers regardless, since a two-review signal is useful to
 * them and useless to a diner.
 */
export const ASPECT_MIN_RATINGS = 3;

export interface ReviewAverages {
  overall: number;
  overallCount: number;
  food: number;
  foodCount: number;
  service: number;
  serviceCount: number;
  value: number;
  valueCount: number;
  count: number;
}

const ASPECTS = ['food', 'serviceRating', 'valueRating'] as const;

/**
 * The single source of rating truth: the listing aggregate, the profile summary and
 * the owner dashboard all read from here rather than averaging independently.
 *
 * Each aspect averages over only the reviews that actually carry that aspect, so
 * `foodCount` can be far lower than `count`. An aspect nobody rated stays 0.
 */
export function reviewAverages(reviews: Review[]): ReviewAverages {
  const valid = reviews.filter(r => r.rating >= 1);
  const out: ReviewAverages = {
    overall: 0, overallCount: 0,
    food: 0, foodCount: 0,
    service: 0, serviceCount: 0,
    value: 0, valueCount: 0,
    count: valid.length,
  };
  if (!valid.length) return out;

  out.overallCount = valid.length;
  out.overall = round1(valid.reduce((acc, r) => acc + r.rating, 0) / valid.length);

  for (const aspect of ASPECTS) {
    const scored = valid.filter(r => (r[aspect] ?? 0) >= 1);
    if (!scored.length) continue;
    out[`${aspect === 'serviceRating' ? 'service' : aspect === 'valueRating' ? 'value' : 'food'}Count`] = scored.length;
    out[aspect === 'serviceRating' ? 'service' : aspect === 'valueRating' ? 'value' : 'food'] =
      round1(scored.reduce((acc, r) => acc + (r[aspect] ?? 0), 0) / scored.length);
  }
  return out;
}

/** Whether an aspect average is backed by enough reviews to show to customers. */
export function aspectIsPublic(count: number): boolean {
  return count >= ASPECT_MIN_RATINGS;
}

export function docToPromotion(id: string, d: any): Promotion {
  return {
    id,
    title: d.title ?? '',
    discount: d.discount ?? '',
    foodItem: d.foodItem ?? '',
    terms: d.terms ?? '',
    startAt: d.startAt ?? 0,
    endAt: d.endAt ?? 0,
  };
}

// ------------------------------------------------------------------ reservations
//
// A request a customer sent to one restaurant. The document lives at
// restaurants/{rid}/reservations/{id}; the id is deterministic (see
// reservationDocId) so a double submit cannot become two pending requests.

export type ReservationStatus = 'pending' | 'approved' | 'declined' | 'cancelled' | 'completed';

/** Party size is clamped to the range the rules accept, never stored outside it. */
export const MIN_PARTY_SIZE = 1;
export const MAX_PARTY_SIZE = 20;

/** Default service window and its hard cap, mirrored by the rules. */
export const DEFAULT_SLOT_MINUTES = 90;
export const MAX_SLOT_MINUTES = 240;

/** How far ahead a table may be requested, mirrored by the sheet's date picker. */
export const RESERVATION_WINDOW_DAYS = 90;

export interface Reservation {
  id: string;
  /** The restaurant it was requested from. Never stored in the document: it is the path. */
  restaurantId: string;
  customerUid: string;
  customerName: string;
  contact: string;
  partySize: number;
  slotStart: number;
  slotEnd: number;
  status: ReservationStatus;
  note: string;
  createdAt: number;
  /** Set by the first transition; a fresh request carries none. */
  updatedAt?: number;
  /** Names the audit trail: a customer cancel advances it by one. */
  editCount: number;
}

/** The caller's pointer to a reservation, for the My Reservations list. */
export interface MyReservationRef {
  /** The real document id ({uid}_{slotStart}). Read from the document, never rebuilt. */
  id: string;
  restaurantId: string;
  restaurantName: string;
  partySize: number;
  slotStart: number;
  slotEnd: number;
  status: ReservationStatus;
  createdAt: number;
  updatedAt: number;
}

/**
 * Clamps a party size into the range the rules allow. Anything non-numeric becomes
 * the minimum rather than NaN, because a NaN would be refused by the rules and
 * surface as a bare permission-denied the customer cannot act on.
 */
export function clampPartySize(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return MIN_PARTY_SIZE;
  return Math.min(MAX_PARTY_SIZE, Math.max(MIN_PARTY_SIZE, n));
}

/**
 * The document id of a reservation is the customer and the slot, so one tap cannot
 * book the same slot twice: the second write is an update, which the rules refuse.
 */
export function reservationDocId(uid: string, slotStart: number): string {
  return `${uid}_${slotStart}`;
}

const RESERVATION_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const RESERVATION_TIME = /^(\d{2}):(\d{2})$/;

/**
 * Reads a picked date and time into epoch ms, or null when either is malformed.
 * Local time, because opening hours are local (hours.util.ts minutesSinceMidnight).
 */
export function reservationSlotStart(date: string, time: string): number | null {
  const d = RESERVATION_DATE.exec(date ?? '');
  const t = RESERVATION_TIME.exec(time ?? '');
  if (!d || !t) return null;
  const month = Number(d[2]);
  const day = Number(d[3]);
  const hour = Number(t[1]);
  const minute = Number(t[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  return new Date(Number(d[1]), month - 1, day, hour, minute).getTime();
}

/** The default service window: a slot lasts DEFAULT_SLOT_MINUTES unless capped. */
export function reservationSlotEnd(slotStart: number): number {
  return slotStart + DEFAULT_SLOT_MINUTES * 60_000;
}

export interface ReservationProblemInput {
  date: string;
  time: string;
  partySize: number;
  contact: string;
  hours: OpeningPeriod[];
  now: number;
}

/**
 * Why this slot cannot be requested yet, or null when it can. The order is the order
 * a customer fixes things in: pick a slot that exists, in the future, inside the
 * booking window, while the shop is open, then leave a way to be reached.
 */
export function reservationProblem(input: ReservationProblemInput): string | null {
  const slotStart = reservationSlotStart(input.date, input.time);
  if (slotStart === null) return 'Pick a date and a time.';
  if (slotStart < input.now) return 'That time is in the past.';
  if (slotStart > input.now + RESERVATION_WINDOW_DAYS * 86_400_000) {
    return `Book up to ${RESERVATION_WINDOW_DAYS} days ahead.`;
  }
  // No hours means the owner never set a schedule; skip the check rather than
  // refusing every request at a listing that never opted in.
  if (input.hours.length > 0 && !isOpenAt(input.hours, new Date(slotStart))) {
    return 'The restaurant is closed at that time — check its opening hours.';
  }
  if (reservationSlotEnd(slotStart) - slotStart > MAX_SLOT_MINUTES * 60_000) return 'That slot is too long.';
  if (!input.contact.trim()) return 'Add a contact so the restaurant can reach you.';
  return null;
}

export function docToReservation(id: string, d: any, restaurantId = ''): Reservation {
  return {
    id,
    restaurantId,
    customerUid: d.customerUid ?? '',
    customerName: d.customerName ?? 'Customer',
    contact: d.contact ?? '',
    partySize: clampPartySize(d.partySize),
    slotStart: toMillis(d.slotStart),
    slotEnd: toMillis(d.slotEnd),
    // An absent status reads as pending rather than inventing one the rules never set.
    status: (d.status ?? 'pending') as ReservationStatus,
    note: d.note ?? '',
    createdAt: toMillis(d.createdAt),
    updatedAt: toMillis(d.updatedAt) || undefined,
    editCount: Math.max(0, Math.floor(Number(d.editCount) || 0)),
  };
}

export function docToMyReservationRef(id: string, d: any): MyReservationRef {
  return {
    id,
    // Read from the document, never from the id: unlike a review pointer, the id
    // here is the customer and the slot, so it does not name the restaurant.
    restaurantId: d.restaurantId ?? '',
    restaurantName: d.restaurantName ?? '',
    partySize: clampPartySize(d.partySize),
    slotStart: toMillis(d.slotStart),
    slotEnd: toMillis(d.slotEnd),
    status: (d.status ?? 'pending') as ReservationStatus,
    createdAt: toMillis(d.createdAt),
    updatedAt: toMillis(d.updatedAt ?? d.createdAt),
  };
}

/**
 * One wording for a reservation status, shared by the customer's Saved list
 * and the owner's bookings panel so both sides never disagree on a booking.
 */
export function reservationStatusLabel(status: ReservationStatus): string {
  switch (status) {
    case 'pending': return 'Awaiting confirmation';
    case 'approved': return 'Confirmed';
    case 'declined': return 'Declined';
    case 'cancelled': return 'Cancelled';
    case 'completed': return 'Completed';
  }
}

/** Only a live booking can be acted on: pending or approved. */
export function canCancelReservation(r: { status: ReservationStatus }): boolean {
  return r.status === 'pending' || r.status === 'approved';
}

/** "Tue, Oct 20, 6:00 PM · 2 guests" — locale-aware, same on both sides. */
export function reservationSlotLabel(r: { slotStart: number; partySize: number }): string {
  return `${new Date(r.slotStart).toLocaleString(undefined, {
    weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  })} · ${r.partySize} guests`;
}
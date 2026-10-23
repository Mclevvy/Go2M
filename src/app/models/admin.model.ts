export type RestaurantStatus = 'pending' | 'approved' | 'rejected' | 'suspended';

import { isManualCloseActive, isOpenAt, normalizeOpeningHours } from './hours.util';

export interface AdminUser {
  uid: string;
  email: string;
  fullName: string;
  role: 'customer' | 'restaurant' | 'admin';
  disabled: boolean;
  createdAt: number;
  joined: string;
}

export interface AdminRestaurant {
  id: string;
  name: string;
  address: string;
  ownerEmail: string;
  ownerName: string;
  status: RestaurantStatus;
  verified: boolean;
  openNow: boolean;
  rating: number;
  ratingCount: number;
  itemCount: number;
  createdAt: number;
}

export interface ReportRecord {
  id: string;
  placeName: string;
  reason: string;
  details: string;
  reporter: string;
  createdAt: number;
  status: 'open' | 'resolved';
}

export interface AdminReview {
  id: string;
  restaurantId: string;
  restaurantName: string;
  /** Full document path. Dish reviews nest under menu/{itemId}, so the restaurant
   *  id cannot be rebuilt from restaurantId + id alone. */
  path: string;
  authorName: string;
  rating: number;
  comment: string;
  reply: string;
  createdAt: number;
}

export interface CategoryRecord {
  id: string;
  name: string;
  kind: 'food' | 'restaurant';
  order: number;
}

export interface SystemConfig {
  maintenance: boolean;
  announcement: string;
  allowRegistrations: boolean;
}

export const DEFAULT_CONFIG: SystemConfig = {
  maintenance: false,
  announcement: '',
  allowRegistrations: true,
};

export const REASON_LABELS: Record<string, string> = {
  closed_permanently: 'Closed permanently',
  wrong_information: 'Wrong information',
  duplicate_listing: 'Duplicate listing',
  inappropriate_content: 'Inappropriate content',
  fake_review: 'Fake review',
  other: 'Other',
};

function ms(value: unknown): number {
  const d = (value ?? {}) as { toMillis?: () => number; seconds?: number };
  if (typeof d.toMillis === 'function') return d.toMillis();
  if (typeof d.seconds === 'number') return d.seconds * 1000;
  return 0;
}

export function docToAdminUser(id: string, d: any): AdminUser {
  return {
    uid: id,
    email: d.email ?? '',
    fullName: d.fullName ?? '',
    role: d.role ?? 'customer',
    disabled: !!d.disabled,
    createdAt: ms(d.createdAt),
    joined: d.createdAt ? new Date(ms(d.createdAt)).toLocaleDateString() : '—',
  };
}

export function docToAdminRestaurant(id: string, d: any, now = new Date()): AdminRestaurant {
  const hours = normalizeOpeningHours(d.hours);
  return {
    id,
    name: d.name ?? 'Untitled',
    address: d.address ?? '',
    ownerEmail: d.ownerEmail ?? '',
    ownerName: d.ownerName ?? '',
    // Docs created before moderation shipped have no status field and were already live.
    status: (d.status ?? 'approved') as RestaurantStatus,
    verified: !!d.verified,
    openNow: isManualCloseActive(d.manuallyClosedUntil, now) ? false : (hours.length > 0 ? isOpenAt(hours, now) : !!d.openNow),
    rating: Number(d.rating ?? 0),
    ratingCount: Number(d.ratingCount ?? 0),
    itemCount: Number(d.itemCount ?? 0),
    createdAt: ms(d.createdAt),
  };
}

export function docToReport(id: string, d: any): ReportRecord {
  return {
    id,
    placeName: d.restaurantName ?? d.placeName ?? 'Unknown listing',
    reason: REASON_LABELS[d.reason] ?? d.reason ?? 'Other',
    details: d.details ?? '',
    reporter: d.reporterId ?? 'anonymous',
    createdAt: ms(d.createdAt),
    status: d.status ?? 'open',
  };
}

export function docToAdminReview(id: string, d: any, restaurantId: string, name: string, path: string): AdminReview {
  return {
    id,
    restaurantId,
    restaurantName: name,
    path,
    authorName: d.authorName ?? 'Customer',
    rating: Number(d.rating ?? 0),
    comment: d.comment ?? '',
    reply: d.reply ?? '',
    createdAt: ms(d.createdAt),
  };
}

export function docToCategory(id: string, d: any): CategoryRecord {
  return {
    id,
    name: d.name ?? '',
    kind: d.kind ?? 'food',
    order: Number(d.order ?? 0),
  };
}

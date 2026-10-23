/**
 * Mirrors the allowlist in firestore.rules (match /notifications) and in
 * workers/push/src/index.ts. 'report' was dropped from all three: no caller ever
 * created one, and the rules already rejected it, so the Worker could never have
 * an inbox doc behind a 'report' push. Re-adding it means a rules change and a
 * producer, not a type entry.
 */
export type NotificationKind = 'review' | 'reply' | 'listing' | 'promotion' | 'system' | 'reservation' | 'message';

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  link: string;
  read: boolean;
  createdAt: number;
}

export const KIND_ICONS: Record<NotificationKind, string> = {
  review: 'star-outline',
  reply: 'chatbubble-ellipses-outline',
  listing: 'shield-checkmark-outline',
  promotion: 'pricetag-outline',
  reservation: 'calendar-outline',
  system: 'sparkles-outline',
  message: 'chatbubble-outline',
};

export const KIND_COLORS: Record<NotificationKind, string> = {
  review: 'warning',
  reply: 'primary',
  listing: 'success',
  promotion: 'tertiary',
  reservation: 'tertiary',
  system: 'secondary',
  message: 'primary',
};

export function docToNotification(id: string, d: any): AppNotification {
  const created = d.createdAt?.toMillis?.() ?? (typeof d.createdAt === 'number' ? d.createdAt : 0);
  return {
    id,
    kind: (d.kind ?? 'system') as NotificationKind,
    title: d.title ?? '',
    body: d.body ?? '',
    link: d.link ?? '',
    read: !!d.read,
    createdAt: created,
  };
}

/** "just now", "5m", "3h", "2d", then a date. */
export function timeAgo(ms: number): string {
  if (!ms) return '';
  const diff = Date.now() - ms;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`;
  return new Date(ms).toLocaleDateString();
}

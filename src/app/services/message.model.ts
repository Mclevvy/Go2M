export interface Conversation {
  id: string;                    // doc id = `${customerId}_${restaurantId}`
  customerId: string;
  restaurantId: string;
  participants: string[];        // [customerId, restaurantId]
  lastMessage: string;
  lastMessageAt: any;            // firebase.firestore.Timestamp
  updatedAt: any;                // firebase.firestore.Timestamp
  customerName?: string;         // denormalised by the customer; absent on older threads
  customerPhoto?: string;        // https public URL; '' when the profile has no photo
}

export interface Message {
  id: string;
  text: string;
  senderUid: string;
  senderRole: 'customer' | 'restaurant';
  createdAt: any;                // firebase.firestore.Timestamp
  read: boolean;
}

/**
 * Both shapes above carry the raw Firestore timestamp (the service copies the
 * document as it arrives), so the pages convert before formatting a relative
 * date. 0 means "no timestamp yet" — a thread created but never written to —
 * which timeAgo renders as nothing.
 */
export function messageTime(value: unknown): number {
  const stamp = value as { toMillis?: () => number } | number | null | undefined;
  if (typeof stamp === 'number') return stamp;
  return typeof stamp?.toMillis === 'function' ? stamp.toMillis() : 0;
}

/** Code-point aware: an emoji first character is one glyph, not half a pair. */
export function initialOf(name: string): string {
  return [...name.trim()][0]?.toUpperCase() ?? '?';
}

/** The notification link that points at one thread; the inbox fallback reads it back. */
export function conversationLink(conversationId: string): string {
  return `/tabs/messages/${conversationId}`;
}

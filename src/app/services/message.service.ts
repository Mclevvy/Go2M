import { Injectable, inject, signal } from '@angular/core';
import {
  addDoc, collection, doc, getDoc, getDocs, onSnapshot, orderBy, query, serverTimestamp, setDoc,
  updateDoc, where, writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { Conversation, Message, conversationLink } from './message.model';
import { AuthService } from './auth.service';
import { NotificationService } from './notification.service';
import { reviewAuthorName } from './restaurant.service';
import { environment } from '../../environments/environment';

/** firestore.rules caps the text at 1000 characters; the notification body is shortened to 120. */
const MAX_TEXT = 1000;
const MAX_BODY = 120;
/** The Worker accepts at most 20 ids per /identity call. */
const MAX_IDENTITIES = 20;

/**
 * Mirrors `allowedPhoto` in firestore.rules: our own bucket or a Google account
 * avatar. Kept in step by hand on purpose — the client drops anything else before
 * sending, because one refused key fails the whole identity write, name included.
 */
const ALLOWED_PHOTO =
  /^https:\/\/(uehhmoxxzdnyorgibwva\.supabase\.co\/storage\/v1\/object\/public\/go2m-photos\/|lh[0-9]\.googleusercontent\.com\/)/;

/**
 * Customer-to-restaurant threads at conversations/{customerId}_{restaurantId},
 * with the messages in its subcollection. The rules pin the id, both field
 * allowlists and who counts as a participant; this service writes only
 * conforming payloads — the rules stay the real guard.
 */
@Injectable({ providedIn: 'root' })
export class MessageService {
  readonly conversations = signal<Conversation[]>([]);
  readonly messages = signal<Message[]>([]);
  readonly loading = signal(false);
  readonly err = signal('');

  private auth = inject(AuthService);
  private notify = inject(NotificationService);

  private unsubMessages: (() => void) | null = null;

  /**
   * The customer's thread with one restaurant, created on first open. The id is
   * deterministic, so two devices racing each other settle on the same thread.
   * A refused create is a real failure: err() is set and the caller (place.page)
   * stays put instead of navigating to a dead thread.
   */
  async getOrCreateConversation(restaurantId: string): Promise<string> {
    const uid = this.auth.user()?.uid;
    // Programming error, not a user path: every caller sits behind the auth guard.
    if (!uid) throw new Error('NOT_SIGNED_IN');

    this.err.set('');
    const id = `${uid}_${restaurantId}`;
    const ref = doc(db, 'conversations', id);
    const snap = await getDoc(ref)
      .catch(e => {
        console.warn('[messages] could not read conversation', id, (e as { code?: string })?.code ?? 'unknown');
        return null;
      });
    if (snap?.exists()) return id;

    await setDoc(ref, {
      customerId: uid,
      restaurantId,
      participants: [uid, restaurantId],
      lastMessage: null,
      lastMessageAt: null,
      updatedAt: serverTimestamp(),
      customerName: this.myName(),
      customerPhoto: this.myPhoto(),
    }).catch(async e => {
      // A lost race finds the thread already there and is fine; anything else is
      // a refusal, so the caller must stay put instead of opening a dead thread.
      const exists = await getDoc(ref).then(snap => snap.exists(), () => false);
      if (!exists) {
        console.warn('[messages] could not create conversation', id, (e as { code?: string })?.code ?? 'unknown');
        this.err.set('Could not open the conversation.');
        return;
      }
      // The doc existed after all (cold cache/race). Never resend the create shape:
      // it would overwrite a live thread's summary with nulls. Only the identity
      // fields are safe to refresh, and a failure here is cosmetic.
      await this.ensureMyIdentity(id);
    });
    return id;
  }

  /**
   * Backfills the customer's denormalised name/photo — missing on threads created
   * before these fields existed, stale after a profile edit. Only the customer may
   * write them (users/{uid} is owner-only readable, so the restaurant side has no
   * other way to resolve them), which the id shape names: it starts with the
   * customer's uid, the same assumption notifyOther relies on. Cosmetic only, so a
   * failure is warned and never surfaces as the user's action.
   */
  async ensureMyIdentity(conversationId: string): Promise<void> {
    const uid = this.auth.user()?.uid;
    if (!uid || !conversationId.startsWith(`${uid}_`)) return;

    const name = this.myName();
    const photo = this.myPhoto();
    const ref = doc(db, 'conversations', conversationId);
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) return;
      const stored = snap.data() as Conversation;
      if (stored.customerName === name && stored.customerPhoto === photo) return;
      await updateDoc(ref, { customerName: name, customerPhoto: photo, updatedAt: serverTimestamp() });
    } catch (e) {
      console.warn('[messages] identity update failed', (e as { code?: string })?.code ?? 'unknown');
    }
  }

  /**
   * Owner side only: one Worker call that resolves the real name/photo of the
   * customers behind these threads and stores them on the docs. A thread whose
   * denormalised identity is missing predates the fields and the customer's own
   * device has never stamped it, so the service account does it from the
   * source: users/{uid} for the name, the Firebase Auth record for the photo.
   * Best-effort: {} on any failure — the inbox name fallback still applies.
   */
  async resolveCustomerIdentities(ids: string[]): Promise<Record<string, { name: string; photo: string }>> {
    try {
      if (!ids?.length) return {};
      const base = environment.pushWorkerUrl;
      if (!base) return {};
      const idToken = await this.auth.getIdToken();
      if (!idToken) return {};
      const res = await fetch(`${base}/identity`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: ids.slice(0, MAX_IDENTITIES) }),
      });
      // No body in the error: it is not a code, and the ids are not ours to log.
      if (!res.ok) throw { code: `identity_http_${res.status}` };
      // The Worker response is untrusted input: keep only keys we asked about,
      // shaped the way the caller renders them, and clamped like the rules.
      const data = (await res.json()) as Record<string, unknown>;
      const out: Record<string, { name: string; photo: string }> = {};
      for (const [id, value] of Object.entries(data ?? {})) {
        if (!ids.includes(id)) continue;
        const entry = value as { name?: unknown; photo?: unknown };
        if (typeof entry?.name === 'string' && typeof entry?.photo === 'string') {
          out[id] = { name: entry.name.slice(0, 80), photo: entry.photo.slice(0, 800) };
        }
      }
      return out;
    } catch (e) {
      const err = e as { code?: string; status?: number };
      console.warn('[messages] identity lookup failed', err?.code ?? err?.status ?? 'unknown');
      return {};
    }
  }

  /**
   * The restaurant greets the customer in their thread right after a booking.
   * The rules pin a message's senderUid to the signed-in client, so a
   * restaurant-authored greeting can only be written server-side (the push
   * Worker's service account). Best-effort: never throws, never sets err().
   */
  async ackReservation(restaurantId: string, reservationId: string): Promise<void> {
    try {
      const base = environment.pushWorkerUrl;
      if (!base) return;
      const idToken = await this.auth.getIdToken();
      if (!idToken) return;
      const res = await fetch(`${base}/reservation-ack`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ restaurantId, reservationId }),
      });
      // No body in the error: it is not a code, and the ids are not ours to log.
      if (!res.ok) throw { code: `reservation_ack_http_${res.status}` };
    } catch (e) {
      const err = e as { code?: string; status?: number };
      console.warn('[messages] reservation greeting failed', err?.code ?? err?.status ?? 'unknown');
    }
  }

  /**
   * Writes the message, stamps the thread summary, then notifies the other side.
   * Only a failed message write is a failed send: once the message is stored, a
   * failed summary or notification must not read as "not sent".
   */
  async sendMessage(conversationId: string, text: string): Promise<void> {
    const uid = this.auth.user()?.uid;
    if (!uid) {
      this.err.set('Sign in to send a message.');
      return;
    }
    const trimmed = (text ?? '').trim();
    if (!trimmed) {
      this.err.set('Message cannot be empty.');
      return;
    }
    if (trimmed.length > MAX_TEXT) {
      this.err.set(`Message cannot be longer than ${MAX_TEXT} characters.`);
      return;
    }

    this.err.set('');
    try {
      await addDoc(collection(db, 'conversations', conversationId, 'messages'), {
        text: trimmed,
        senderUid: uid,
        // The rules accept only these two values.
        senderRole: this.auth.role() === 'restaurant' ? 'restaurant' : 'customer',
        createdAt: serverTimestamp(),
        read: false,
      });
    } catch (e) {
      console.warn('[messages] could not send to', conversationId, (e as { code?: string })?.code ?? 'unknown');
      this.err.set('Could not send the message.');
      return;
    }

    await updateDoc(doc(db, 'conversations', conversationId), {
      lastMessage: trimmed,
      lastMessageAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }).catch(e => console.warn(
      '[messages] summary update failed', (e as { code?: string })?.code ?? 'unknown',
    ));
    await this.notifyOther(conversationId, uid, trimmed);
  }

  /**
   * Live listener for one thread, oldest message first. Replaces any previous
   * listener so two threads never feed the same signal.
   */
  async loadMessages(conversationId: string): Promise<void> {
    this.unsubscribeMessages();
    this.messages.set([]);
    this.loading.set(true);
    this.err.set('');
    this.unsubMessages = onSnapshot(
      query(collection(db, 'conversations', conversationId, 'messages'), orderBy('createdAt', 'asc')),
      snap => {
        this.messages.set(snap.docs.map(d => ({ id: d.id, ...d.data() } as Message)));
        this.loading.set(false);
      },
      e => {
        console.warn('[messages] listen failed', (e as { code?: string })?.code ?? 'unknown');
        this.err.set('Could not load messages.');
        this.loading.set(false);
      },
    );
  }

  /** Cancels the listener loadMessages opened, when leaving the thread. */
  unsubscribeMessages(): void {
    this.unsubMessages?.();
    this.unsubMessages = null;
  }

  /**
   * The caller's threads, newest activity first. Empty on refusal; the tab
   * renders its own state.
   */
  async loadConversations(uid: string): Promise<void> {
    this.loading.set(true);
    this.err.set('');
    try {
      const snap = await getDocs(query(
        collection(db, 'conversations'),
        where('participants', 'array-contains', uid),
        orderBy('lastMessageAt', 'desc'),
      ));
      this.conversations.set(snap.docs.map(d => ({ id: d.id, ...d.data() } as Conversation)));
    } catch (e) {
      console.warn('[messages] could not list conversations', (e as { code?: string })?.code ?? 'unknown');
      this.err.set('Could not load conversations.');
    }
    this.loading.set(false);
  }

  /**
   * One thread by id, for the chat header on the restaurant side (which reads the
   * customer's denormalised name/photo from here). Null on a missing or refused
   * read; the header keeps its own fallback.
   */
  async getConversation(conversationId: string): Promise<Conversation | null> {
    try {
      const snap = await getDoc(doc(db, 'conversations', conversationId));
      return snap.exists() ? ({ id: snap.id, ...snap.data() } as Conversation) : null;
    } catch (e) {
      console.warn('[messages] could not read conversation', conversationId, (e as { code?: string })?.code ?? 'unknown');
      return null;
    }
  }

  /**
   * Read receipts for everything the other side sent. Flips the open thread
   * locally first, then stores the same set.
   */
  async markRead(conversationId: string): Promise<void> {
    const uid = this.auth.user()?.uid;
    if (!uid) return;
    const unread = this.messages().filter(m => !m.read && m.senderUid !== uid);
    if (!unread.length) return;
    this.messages.update(list => list.map(m => (!m.read && m.senderUid !== uid ? { ...m, read: true } : m)));
    try {
      // shortcut: one batch caps at 500 messages; upgrade to chunked batches only if a thread ever grows past that.
      const batch = writeBatch(db);
      unread.forEach(m => batch.update(doc(db, 'conversations', conversationId, 'messages', m.id), { read: true }));
      await batch.commit();
    } catch (e) {
      console.warn('[messages] could not mark read', (e as { code?: string })?.code ?? 'unknown');
    }
  }

  /**
   * The customer's own name for the thread. Deliberately not displayName(): its
   * last resort is the account email, and these two fields sit on a doc the
   * restaurant account reads, so that fallback would copy PII out of users/{uid}.
   * An empty name is allowed (the rules cap it at 80) and reads as "Customer".
   */
  private myName(): string {
    return reviewAuthorName(this.auth.fullName() || this.auth.user()?.displayName || '');
  }

  /** '' when the URL is not one the rules accept, so the name still gets written. */
  private myPhoto(): string {
    const url = this.auth.user()?.photoURL ?? '';
    return ALLOWED_PHOTO.test(url) ? url : '';
  }

  /**
   * Notifies whichever participant did not send. Best-effort: notify() already
   * swallows its own failures.
   */
  private async notifyOther(conversationId: string, uid: string, text: string) {
    // Firebase uids contain no '_', and the id is pinned to customerId_restaurantId,
    // so the segment that is not the sender is the recipient.
    const recipient = conversationId.split('_').find(part => part !== uid);
    if (!recipient) return;
    const body = text.length > MAX_BODY ? text.slice(0, MAX_BODY) : text;
    try {
      await this.notify.notify(
        recipient, 'message', `New message from ${this.auth.displayName()}`, body,
        conversationLink(conversationId),
      );
    } catch (e) {
      console.warn('[messages] notification failed', (e as { code?: string })?.code ?? 'unknown');
    }
  }
}

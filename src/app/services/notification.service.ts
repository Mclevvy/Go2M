import { Injectable, computed, inject, signal } from '@angular/core';
import {
  collection, deleteDoc, doc, getDocs, limit, orderBy, query, serverTimestamp, setDoc,
  updateDoc, writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { AppNotification, NotificationKind, docToNotification } from '../models/notification.model';
import { AuthService } from './auth.service';
import { PushService } from './push.service';
import { environment } from '../../environments/environment';

const LIMIT = 40;

/**
 * In-app notifications stored at users/{uid}/notifications.
 *
 * These are written by OTHER clients (a reviewer writes to the owner's box), so
 * the rules must allow create when the payload names you as the recipient.
 * Real push delivery still needs a Cloud Function with FCM.
 */
@Injectable({ providedIn: 'root' })
export class NotificationService {
  readonly items = signal<AppNotification[]>([]);
  readonly loading = signal(false);

  private auth = inject(AuthService);
  private push = inject(PushService);

  readonly unreadCount = computed(() => this.items().filter(n => !n.read).length);

  private get uid(): string | null {
    return this.auth.user()?.uid ?? null;
  }

  async load() {
    const uid = this.uid;
    if (!uid) {
      this.items.set([]);
      return;
    }
    this.loading.set(true);
    try {
      const snap = await getDocs(
        query(collection(db, 'users', uid, 'notifications'), orderBy('createdAt', 'desc'), limit(LIMIT)),
      );
      const list = snap.docs.map(d => docToNotification(d.id, d.data()));
      this.items.set(list);
    } catch (e) {
      console.warn('[notifications] load failed', e);
    }
    this.loading.set(false);
  }

  /** Fire-and-forget: never let a failed notification break the action that caused it. */
  async notify(recipientId: string, kind: NotificationKind, title: string, body: string, link = '') {
    if (!recipientId || recipientId === this.uid) return;
    try {
      await setDoc(doc(collection(db, 'users', recipientId, 'notifications')), {
        to: recipientId,
        kind,
        title,
        body,
        link,
        read: false,
        createdAt: serverTimestamp(),
      });
    } catch (e: any) {
      // Code only: the raw error carries the path, and the path names the recipient.
      console.warn('[notifications] could not notify', e?.code);
      return;
    }
    // The Worker 400s without the inbox doc above, so the POST always follows
    // the write — and a failed push never fails the write or touches the UI.
    try {
      this.pushDelivery(recipientId, kind, title, body, link).catch((e: any) => {
        console.warn('[push] delivery failed', e?.code ?? e?.status ?? 'unknown');
      });
    } catch (e: any) {
      console.warn('[push] delivery failed', e?.code ?? 'unknown');
    }
  }

  /**
   * Best-effort push after the inbox write. Never awaited by notify(); every
   * failure lands in the .catch above as a code/status only — never a token,
   * title, body or recipient.
   */
  private async pushDelivery(
    recipientId: string, kind: NotificationKind, title: string, body: string, link: string,
  ): Promise<void> {
    const base = environment.pushWorkerUrl;
    if (!base || this.push.bellOnly()) return;
    const idToken = await this.auth.getIdToken();
    if (!idToken) return;
    const res = await fetch(`${base}/push`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: recipientId, kind, title, body, link }),
    });
    if (!res.ok) throw { code: `push_http_${res.status}` };
  }

  async markRead(id: string) {
    const target = this.items().find(n => n.id === id);
    if (!target || target.read) return;
    this.items.update(list => list.map(n => (n.id === id ? { ...n, read: true } : n)));
    try {
      await updateDoc(doc(db, 'users', this.uid!, 'notifications', id), { read: true });
    } catch {
      await this.load();
    }
  }

  async markAllRead() {
    const unread = this.items().filter(n => !n.read);
    if (!unread.length) return;
    this.items.update(list => list.map(n => ({ ...n, read: true })));
    try {
      const batch = writeBatch(db);
      unread.forEach(n => batch.update(doc(db, 'users', this.uid!, 'notifications', n.id), { read: true }));
      await batch.commit();
    } catch {
      await this.load();
    }
  }

  async clearAll() {
    const previous = this.items();
    this.items.set([]);
    try {
      const batch = writeBatch(db);
      previous.forEach(n => batch.delete(doc(db, 'users', this.uid!, 'notifications', n.id)));
      await batch.commit();
    } catch {
      await this.load();
    }
  }

  async remove(id: string) {
    this.items.update(list => list.filter(n => n.id !== id));
    try {
      await deleteDoc(doc(db, 'users', this.uid!, 'notifications', id));
    } catch {
      await this.load();
    }
  }
}

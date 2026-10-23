import { Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  IonContent, IonHeader, IonItem, IonLabel, IonList, IonNote, IonTitle, IonToolbar,
} from '@ionic/angular';

import { Conversation, conversationLink, initialOf, messageTime } from '../../services/message.model';
import { MessageService } from '../../services/message.service';
import { AuthService } from '../../services/auth.service';
import { NotificationService } from '../../services/notification.service';
import { RestaurantService } from '../../services/restaurant.service';
import { timeAgo } from '../../models/notification.model';
import { EmptyComponent } from '../../components/empty/empty.component';
import { LoaderComponent } from '../../components/loader/loader.component';

/**
 * The Messages tab, for both sides of the same collection: a customer sees the
 * restaurants they wrote to, an owner sees the customers who wrote to them.
 */
@Component({
  selector: 'app-messages',
  standalone: true,
  templateUrl: './messages.page.html',
  styleUrls: ['./messages.page.scss'],
  imports: [
    IonHeader, IonToolbar, IonTitle, IonContent, IonList, IonItem, IonLabel, IonNote,
    EmptyComponent, LoaderComponent,
  ],
})
export class MessagesPage {
  readonly messageService = inject(MessageService);
  private auth = inject(AuthService);
  private notifications = inject(NotificationService);
  private restaurants = inject(RestaurantService);
  private router = inject(Router);

  readonly isRestaurant = computed(() => this.auth.role() === 'restaurant');
  readonly uid = computed(() => this.auth.user()?.uid ?? null);
  readonly initialOf = initialOf;

  /**
   * Restaurant names for a customer's rows. A conversation carries no restaurant
   * name (firestore.rules allows no such key) and users/{uid} is readable only by
   * its owner, so the customer reads the public listing instead — and the owner's
   * rows now read the customer name denormalised onto the thread, keeping a
   * generic label for threads written before that field existed.
   */
  private readonly names = signal<Record<string, string>>({});
  private readonly logos = signal<Record<string, string>>({});
  /** The owner's notifications: a thread with no customerName still knows its sender there. */
  private readonly inboxNames = signal<Record<string, string>>({});
  /** Resolved by the Worker for threads the customer's device never stamped. */
  private readonly resolved = signal<Record<string, { name: string; photo: string }>>({});
  private askedForIdentity = false;

  async ionViewWillEnter(): Promise<void> {
    // The route is auth-guarded, so a missing uid means the profile is still
    // loading: there is nothing to query against yet.
    const uid = this.uid();
    if (!uid) return;
    await this.messageService.loadConversations(uid);
    await this.loadNames();
    // Only the customer can write the denormalised identity, and only this list sees
    // every thread at once: absent key == created before the fields existed.
    if (!this.isRestaurant()) {
      for (const c of this.messageService.conversations()) {
        if (c.customerName === undefined) void this.messageService.ensureMyIdentity(c.id);
      }
    }
    // The owner's half of the same gap: pre-denormalisation threads are only named
    // in the notification box, in one bulk read.
    if (this.isRestaurant()) {
      this.inboxNames.set(await this.notifications.messageSenderNames());
      // One call per page instance for the newest threads: the Worker stores what it
      // resolves on the docs, so the next load already has them.
      // shortcut: 20 threads per session, newest first; older ones resolve when the list is reopened.
      if (!this.askedForIdentity) {
        this.askedForIdentity = true;
        const ids = this.messageService.conversations().map(c => c.id).slice(0, 20);
        if (ids.length) {
          void this.messageService.resolveCustomerIdentities(ids).then(found => this.resolved.set(found), () => {});
        }
      }
    }
  }

  /**
   * The other party's label. The owner prefers the name denormalised onto the thread,
   * then the Worker's resolution, and falls back to the notification box for threads
   * written before either existed; the customer reads the public listing.
   */
  nameOf(c: Conversation): string {
    return this.isRestaurant()
      ? (c.customerName?.trim() || this.resolved()[c.id]?.name?.trim() || this.inboxNames()[conversationLink(c.id)] || 'Customer')
      : (this.names()[c.restaurantId] ?? 'Restaurant');
  }

  /** The other party's photo: the listing logo, or the customer's denormalised/resolved one. */
  avatarOf(c: Conversation): string {
    return this.isRestaurant()
      ? (c.customerPhoto?.trim() || this.resolved()[c.id]?.photo?.trim() || '')
      : (this.logos()[c.restaurantId] ?? '');
  }

  /** "just now" / "3h ago" / "12 Mar 2026", the wording the notifications use. */
  ago(lastMessageAt: unknown): string {
    return timeAgo(messageTime(lastMessageAt));
  }

  open(c: Conversation): void {
    void this.router.navigate(['/tabs/messages', c.id]);
  }

  /** Best effort: a listing that cannot be read keeps the generic label. */
  private async loadNames(): Promise<void> {
    if (this.isRestaurant()) return;
    const ids = [...new Set(this.messageService.conversations().map(c => c.restaurantId))];
    const found = await Promise.all(ids.map(id => this.restaurants.getById(id).catch(() => null)));
    this.names.set(Object.fromEntries(ids.map((id, i) => [id, found[i]?.name ?? 'Restaurant'])));
    this.logos.set(Object.fromEntries(ids.map((id, i) => [id, found[i]?.logo ?? ''])));
  }
}

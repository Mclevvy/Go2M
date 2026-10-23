import { Component, effect, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import {
  IonBackButton, IonButton, IonButtons, IonContent, IonFooter, IonHeader, IonInput, IonItem,
  IonList, IonTitle, IonToolbar,
} from '@ionic/angular';

import { Message, conversationLink, initialOf, messageTime } from '../../../services/message.model';
import { MessageService } from '../../../services/message.service';
import { AuthService } from '../../../services/auth.service';
import { NotificationService } from '../../../services/notification.service';
import { RestaurantService } from '../../../services/restaurant.service';
import { timeAgo } from '../../../models/notification.model';
import { EmptyComponent } from '../../../components/empty/empty.component';
import { LoaderComponent } from '../../../components/loader/loader.component';

/** One thread: the live message stream the service subscribes to, plus the composer. */
@Component({
  selector: 'app-chat',
  standalone: true,
  templateUrl: './chat.page.html',
  styleUrls: ['./chat.page.scss'],
  imports: [
    FormsModule, IonHeader, IonToolbar, IonTitle, IonButtons, IonBackButton, IonContent, IonFooter,
    IonList, IonItem, IonInput, IonButton, EmptyComponent, LoaderComponent,
  ],
})
export class ChatPage {
  private messageService = inject(MessageService);
  private auth = inject(AuthService);
  private notifications = inject(NotificationService);
  private restaurants = inject(RestaurantService);
  private route = inject(ActivatedRoute);

  readonly messages = this.messageService.messages;
  readonly loading = this.messageService.loading;
  readonly err = this.messageService.err;
  readonly newMessage = signal('');
  readonly sending = signal(false);
  readonly conversationId = this.route.snapshot.paramMap.get('conversationId') ?? '';
  readonly peerName = signal('');
  readonly peerPhoto = signal('');
  readonly initialOf = initialOf;

  private readonly content = viewChild(IonContent);

  constructor() {
    effect(() => {
      this.messages();
      // A new message has to land where the reader is looking. The effect runs after
      // the list is rendered, so scrollToBottom always has the bubble to reach.
      setTimeout(() => void this.content()?.scrollToBottom(250));
      // Reading the thread is what marks it read, and the listener's first snapshot
      // always lands after loadMessages resolves — so this, not the entry hook, is
      // where the other side's unread messages are actually flipped.
      void this.messageService.markRead(this.conversationId);
    });
  }

  async ionViewWillEnter(): Promise<void> {
    await this.messageService.loadMessages(this.conversationId);
    void this.loadPeer();
  }

  /** Who the thread is with: the listing for a customer, the denormalised thread doc for an owner. */
  private async loadPeer(): Promise<void> {
    const uid = this.auth.user()?.uid ?? '';
    // The id is customerId_restaurantId and uids carry no '_' (see message.service):
    // the segment that is not mine is the other party.
    const other = this.conversationId.split('_').find(part => part !== uid) ?? '';
    if (!other) return;
    if (this.auth.role() === 'restaurant') {
      const c = await this.messageService.getConversation(this.conversationId);
      let name = c?.customerName?.trim() || '';
      let photo = c?.customerPhoto?.trim() ?? '';
      if (!name || !photo) {
        // The customer's own device stamps this identity; a thread it never opened is
        // resolved from the profile instead, so the header is never a letter tile.
        const found = (await this.messageService.resolveCustomerIdentities([this.conversationId]))[this.conversationId];
        name = name || found?.name?.trim() || '';
        photo = photo || found?.photo?.trim() || '';
      }
      // Last resort: threads written before either source existed.
      const fromInbox = name ? '' : (await this.notifications.messageSenderNames())[conversationLink(this.conversationId)] ?? '';
      this.peerName.set(name || fromInbox || 'Customer');
      this.peerPhoto.set(photo);
      return;
    }
    // Only the customer can write the denormalised name/photo, so this is where an
    // older thread gets backfilled — a no-op on the owner's side.
    await this.messageService.ensureMyIdentity(this.conversationId);
    const r = await this.restaurants.getById(other).catch(() => null);
    this.peerName.set(r?.name ?? 'Restaurant');
    this.peerPhoto.set(r?.logo ?? '');
  }

  ionViewDidLeave(): void {
    // The listener must go with the page, or it keeps writing into a thread nobody sees.
    this.messageService.unsubscribeMessages();
  }

  mine(m: Message): boolean {
    return m.senderUid === this.auth.user()?.uid;
  }

  /** "just now" / "3h ago" / "12 Mar 2026", the wording the notifications use. */
  ago(createdAt: unknown): string {
    return timeAgo(messageTime(createdAt));
  }

  async send(): Promise<void> {
    const text = this.newMessage().trim();
    // An empty box is the one refusal the rules would also make, and the service
    // re-checks it: nothing to send, nothing to report.
    if (!text || this.sending()) return;
    this.sending.set(true);
    try {
      await this.messageService.sendMessage(this.conversationId, text);
    } finally {
      this.sending.set(false);
    }
    // sendMessage reports a refusal in err() instead of throwing, so the box keeps
    // the text whenever the message did not go through. It clears err() on entry.
    if (!this.err()) this.newMessage.set('');
  }
}

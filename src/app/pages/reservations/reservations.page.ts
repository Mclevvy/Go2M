import { Component, computed, inject, signal } from '@angular/core';
import {
  IonAlert, IonButton, IonChip, IonContent, IonHeader, IonItem, IonLabel, IonList,
  IonTitle, IonToolbar,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { calendarOutline } from 'ionicons/icons';

import {
  canCancelReservation, MyReservationRef, Reservation, ReservationStatus, reservationDocId,
  reservationSlotLabel, reservationStatusLabel,
} from '../../models/place.model';
import { AuthService } from '../../services/auth.service';
import { ReservationService } from '../../services/reservation.service';
import { UserDataService } from '../../services/user-data.service';
import { EmptyComponent } from '../../components/empty/empty.component';
import { LoaderComponent } from '../../components/loader/loader.component';

/**
 * The Reservations tab, for both sides of the same collection: a customer sees the
 * bookings they made, an owner sees the requests sent to their restaurant.
 */
@Component({
  selector: 'app-reservations',
  templateUrl: 'reservations.page.html',
  styleUrls: ['reservations.page.scss'],
  imports: [
    IonHeader, IonToolbar, IonTitle, IonContent, IonList, IonItem, IonLabel,
    IonButton, IonChip, IonAlert, EmptyComponent, LoaderComponent,
  ],
})
export class ReservationsPage {
  readonly userData = inject(UserDataService);
  private auth = inject(AuthService);
  private reservationSvc = inject(ReservationService);

  /** A restaurant document id IS its owner's uid, so one role check picks the list. */
  readonly isOwner = computed(() => this.auth.role() === 'restaurant');

  /** Refreshed on every entry, so a slot that has already started drops off the list. */
  private readonly now = signal(Date.now());

  readonly loading = signal(false);
  readonly ownerReservations = signal<Reservation[]>([]);
  readonly busy = signal<string | null>(null);
  readonly msg = signal('');
  readonly err = signal('');
  readonly cancelTarget = signal<MyReservationRef | null>(null);

  /**
   * Upcoming only. A slot that has already started is done business, and a cancelled
   * booking was withdrawn by one side, so neither belongs in a list of what is coming.
   */
  readonly upcoming = computed(() => this.live(this.userData.myReservations()));
  readonly requests = computed(() => this.live(this.ownerReservations()));

  private live<T extends { slotStart: number; status: ReservationStatus }>(list: T[]): T[] {
    return list.filter(r => r.slotStart >= this.now() && r.status !== 'cancelled');
  }

  /** The same wording and formatting the Saved list uses, so both never disagree. */
  readonly slotLabel = reservationSlotLabel;
  readonly statusLabel = reservationStatusLabel;
  readonly canCancel = canCancelReservation;

  readonly cancelButtons: { text: string; role?: string; handler?: () => boolean }[] = [
    { text: 'Keep reservation', role: 'cancel' },
    {
      text: 'Cancel reservation',
      role: 'destructive',
      // Ionic dismisses the alert only when the handler returns true; the choice has
      // to be acted on here, like the report alert on the place page.
      handler: () => {
        const t = this.cancelTarget();
        if (t) void this.cancelMine(t);
        return true;
      },
    },
  ];

  constructor() {
    addIcons({ calendarOutline });
  }

  async ionViewWillEnter(): Promise<void> {
    this.now.set(Date.now());
    this.msg.set('');
    this.err.set('');
    await this.userData.load();
    if (this.isOwner()) await this.loadRequests();
  }

  /** A refused read already comes back as an empty list from the service. */
  private async loadRequests(): Promise<void> {
    this.loading.set(true);
    try {
      this.ownerReservations.set(
        await this.reservationSvc.getForRestaurant(this.auth.user()?.uid ?? ''),
      );
    } finally {
      this.loading.set(false);
    }
  }

  approve(r: Reservation): Promise<void> {
    return this.settle(r, 'approved');
  }

  decline(r: Reservation): Promise<void> {
    return this.settle(r, 'declined');
  }

  /**
   * Owner decision on a request. Buttons only render on pending rows, and the guard
   * makes a double tap harmless: a late transition never overwrites a newer status,
   * and the rules refuse it independently.
   */
  private async settle(r: Reservation, to: 'approved' | 'declined'): Promise<void> {
    if (this.busy() === r.id || r.status !== 'pending') return;
    this.busy.set(r.id);
    this.msg.set('');
    this.err.set('');
    try {
      const uid = this.auth.user()?.uid ?? '';
      if (to === 'approved') await this.reservationSvc.approve(uid, r.id);
      else await this.reservationSvc.decline(uid, r.id);
      this.ownerReservations.update(list =>
        list.map(x => (x.id === r.id ? { ...x, status: to, updatedAt: Date.now() } : x)),
      );
      this.msg.set(to === 'approved' ? 'Reservation approved.' : 'Reservation declined.');
    } catch {
      // The server owns the state machine; a refusal means the booking moved on, so
      // the copy stays generic rather than naming a transition.
      this.err.set('Could not update that reservation. It may already have changed.');
    } finally {
      this.busy.set(null);
    }
  }

  openCancel(r: MyReservationRef): void {
    if (this.canCancel(r)) this.cancelTarget.set(r);
  }

  async cancelMine(r: MyReservationRef): Promise<void> {
    this.msg.set('');
    this.err.set('');
    try {
      // The pointer id is the customer and the slot, so the cancel needs no extra
      // field on the pointer — the same derivation the Saved list uses.
      await this.reservationSvc.cancel(
        r.restaurantId, reservationDocId(this.auth.user()?.uid ?? '', r.slotStart),
      );
      this.msg.set('Reservation cancelled.');
      await this.userData.load();
    } catch {
      this.err.set('Could not cancel that reservation. It may already have been closed by the restaurant.');
    }
  }

  /** Colour carries the outcome; the closed states stay neutral. */
  statusColor(status: ReservationStatus): string {
    if (status === 'pending') return 'warning';
    if (status === 'approved') return 'success';
    return status === 'declined' ? 'danger' : 'medium';
  }
}

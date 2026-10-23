import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import {
  IonAlert, IonButton, IonButtons, IonChip, IonContent, IonHeader, IonIcon, IonItem, IonLabel,
  IonList, IonSegment, IonSegmentButton, IonTitle, IonToolbar,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { calendarOutline, heartOutline, searchOutline, timeOutline, trashOutline } from 'ionicons/icons';

import { MyReservationRef, Place, DishFavorite, Reservation, ReservationStatus, canCancelReservation, reservationDocId, reservationSlotLabel, reservationStatusLabel } from '../../models/place.model';
import { UserDataService } from '../../services/user-data.service';
import { AuthService } from '../../services/auth.service';
import { ReservationService } from '../../services/reservation.service';
import { formatDistance } from '../../services/geo.util';
import { LoaderComponent } from '../../components/loader/loader.component';
import { EmptyComponent } from '../../components/empty/empty.component';

type ViewKey = 'favorites' | 'dishes' | 'recent' | 'searches' | 'reservations';

@Component({
  selector: 'app-saved',
  templateUrl: 'saved.page.html',
  styleUrls: ['saved.page.scss'],
  imports: [
    IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonIcon, IonContent,
    IonSegment, IonSegmentButton, IonList, IonItem, IonLabel, IonChip, IonAlert,
    LoaderComponent, EmptyComponent,
  ],
})
export class SavedPage implements OnInit {
  readonly userData = inject(UserDataService);
  private auth = inject(AuthService);
  private reservationSvc = inject(ReservationService);
  private route = inject(ActivatedRoute);
  readonly view = signal<ViewKey>('favorites');
  readonly formatDistance = formatDistance;
  /** Restaurant + unknown role (signed-in, profile loading) hide favorites/dishes until role resolves. */
  readonly isOwner = computed(() => {
    const role = this.auth.role();
    if (role) return role === 'restaurant';
    return !!this.auth.user();
  });

  /** The customer's bookings, earliest slot first. */
  readonly reservations = computed(() => this.userData.myReservations());

  /**
   * A restaurant account reads the other side of the same collection: the requests
   * customers sent to it. A restaurant document id IS its owner's uid.
   */
  readonly ownerMode = computed(() => this.isOwner() && this.auth.role() === 'restaurant');
  readonly ownerReservations = signal<Reservation[]>([]);
  readonly bookingBusy = signal<string | null>(null);
  readonly bookingMsg = signal('');
  readonly bookingErr = signal('');
  readonly cancelTarget = signal<MyReservationRef | null>(null);
  readonly cancelMsg = signal('');
  readonly cancelErr = signal('');
  readonly cancelButtons: { text: string; role?: string; handler?: () => boolean }[] = [
    { text: 'Keep reservation', role: 'cancel' },
    {
      text: 'Cancel reservation',
      role: 'destructive',
      handler: () => {
        const t = this.cancelTarget();
        // Ionic dismisses the alert only when the handler returns true; the
        // choice has to be acted on here, like the report alert on place page.
        if (t) void this.cancelReservation(t);
        return true;
      },
    },
  ];

  readonly items = computed<Place[]>(() => {
    const v = this.view();
    if (v === 'favorites') return this.userData.favorites();
    if (v === 'recent') return this.userData.recentlyViewed();
    return [];
  });

  initialOf(name: string) {
    return (name.trim().charAt(0) || 'G').toUpperCase();
  }

  readonly dishes = computed<DishFavorite[]>(() =>
    this.view() === 'dishes' ? this.userData.dishFavorites() : [],
  );

  private router = inject(Router);

  constructor() {
    addIcons({ calendarOutline, heartOutline, searchOutline, timeOutline, trashOutline });
  }

  ngOnInit() {
    this.readViewParam();
  }

  async ionViewWillEnter() {
    // Re-read on every entry: the Account row deep-links here with
    // ?view=reservations while this tab is already in the stack.
    this.readViewParam();
    await this.userData.load();
    await this.loadOwnerReservations();
  }

  /** A refused read already comes back as an empty list from the service. */
  private async loadOwnerReservations(): Promise<void> {
    if (!this.ownerMode()) return;
    this.ownerReservations.set(await this.reservationSvc.getForRestaurant(this.auth.user()?.uid ?? ''));
  }

  private readViewParam() {
    const v = this.route.snapshot.queryParamMap.get('view');
    if (v === 'favorites' || v === 'dishes' || v === 'recent' || v === 'searches' || v === 'reservations') {
      this.view.set(v);
    }
  }

  /** Only a live booking can be cancelled: pending or approved. */
  canCancel(r: MyReservationRef): boolean {
    return canCancelReservation(r);
  }

  /** The same words the owner reads, so both sides never disagree on a status. */
  statusLabel(status: ReservationStatus): string {
    return reservationStatusLabel(status);
  }

  // ---- owner side: the requests customers sent to this restaurant ----

  approveBooking(r: Reservation): Promise<void> {
    return this.settleBooking(r, 'approved');
  }

  declineBooking(r: Reservation): Promise<void> {
    return this.settleBooking(r, 'declined');
  }

  /**
   * Owner decision on a request. Buttons only render on pending rows, and the guards
   * make a double tap harmless: a late transition never overwrites a newer status,
   * and the rules refuse it independently.
   *
   * "Remove" is not offered as a third button: there is no delete API, and on the one
   * status that carries buttons (pending) a remove would be the decline write anyway.
   */
  private async settleBooking(r: Reservation, to: 'approved' | 'declined'): Promise<void> {
    if (this.bookingBusy() === r.id || r.status !== 'pending') return;
    this.bookingBusy.set(r.id);
    this.bookingMsg.set('');
    this.bookingErr.set('');
    try {
      const uid = this.auth.user()?.uid ?? '';
      if (to === 'approved') await this.reservationSvc.approve(uid, r.id);
      else await this.reservationSvc.decline(uid, r.id);
      this.ownerReservations.update(list =>
        list.map(x => (x.id === r.id ? { ...x, status: to, updatedAt: Date.now() } : x)),
      );
      this.bookingMsg.set(to === 'approved' ? 'Reservation approved.' : 'Reservation declined.');
    } catch {
      // The server owns the state machine; a refusal means the booking moved on, so
      // the copy stays generic rather than naming a transition.
      this.bookingErr.set('Could not update that reservation. It may already have changed.');
    } finally {
      this.bookingBusy.set(null);
    }
  }

  slotLabel(r: { slotStart: number; partySize: number }): string {
    return reservationSlotLabel(r);
  }

  openCancel(r: MyReservationRef): void {
    if (this.canCancel(r)) this.cancelTarget.set(r);
  }

  async cancelReservation(r: MyReservationRef): Promise<void> {
    this.cancelErr.set('');
    this.cancelMsg.set('');
    try {
      // The pointer id is the customer and the slot, so the cancel needs no
      // extra field on the pointer — the same derivation the purge uses.
      await this.reservationSvc.cancel(r.restaurantId, reservationDocId(this.auth.user()?.uid ?? '', r.slotStart));
      this.cancelMsg.set('Reservation cancelled.');
      await this.userData.load();
    } catch {
      // The server owns the state machine; a refusal means the booking moved
      // on (approved, declined, already cancelled), so the copy stays generic.
      this.cancelMsg.set('');
      this.cancelErr.set('Could not cancel that reservation. It may already have been closed by the restaurant.');
    }
  }

  setView(v: any) {
    this.view.set(v.detail.value as ViewKey);
  }

  open(p: Place) {
    this.router.navigate(['/place', p.id]);
  }

  openDish(d: DishFavorite) {
    this.router.navigate(['/place', d.restaurantId]);
  }

  async unsaveDish(d: DishFavorite) {
    await this.userData.toggleDishFavorite(d);
  }

  useSearch(term: string) {
    this.router.navigate(['/tabs/discover'], { queryParams: { q: term } });
  }

  async clear() {
    if (this.view() === 'searches') await this.userData.clearSearches();
    else await this.userData.clearHistory();
  }
}

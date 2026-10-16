import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { DashboardPage } from './dashboard.page';
import { AuthService } from '../../services/auth.service';
import { RestaurantService } from '../../services/restaurant.service';
import { ReservationService } from '../../services/reservation.service';
import { AnalyticsService } from '../../services/analytics.service';
import { ReviewReportService } from '../../services/review-report.service';
import { LocationService } from '../../services/location.service';
import { PhotoService } from '../../services/photo.service';
import { Reservation } from '../../models/place.model';

const listing = () => ({
  id: 'owner1', name: 'A', address: '', contact: '', description: '', priceLevel: 1,
  tags: [], hours: [], logo: '', coverPhoto: '', lat: 0, lng: 0,
  reservationEnabled: false, status: 'approved', verified: true,
});

/**
 * One spy covers both transitions: each test only exercises one of them, and
 * the in-flight test needs both to share the same never-resolving promise.
 */
async function setup(
  transition?: () => Promise<void>,
  setEnabled?: (uid: string, value: boolean) => Promise<void>,
) {
  const settle = transition ?? (() => Promise.resolve());
  await TestBed.configureTestingModule({
    imports: [DashboardPage],
    providers: [
      provideRouter([]),
      { provide: AuthService, useValue: {
        user: signal<any>({ uid: 'owner1' }),
        role: signal<'customer' | 'restaurant'>('restaurant'),
        logout: () => Promise.resolve(),
      } },
      { provide: RestaurantService, useValue: {
        getById: () => Promise.resolve(listing()),
        getMenu: () => Promise.resolve([]),
        getReviews: () => Promise.resolve([]),
        getPromotions: () => Promise.resolve([]),
        setReservationEnabled: setEnabled ?? (() => Promise.resolve()),
      } },
      { provide: ReservationService, useValue: {
        getForRestaurant: () => Promise.resolve([]),
        approve: settle,
        decline: settle,
      } },
      { provide: AnalyticsService, useValue: { stats: () => Promise.resolve(null) } },
      { provide: ReviewReportService, useValue: {} },
      { provide: LocationService, useValue: {} },
      { provide: PhotoService, useValue: {} },
    ],
  }).compileComponents();
  return TestBed.createComponent(DashboardPage).componentInstance;
}

describe('DashboardPage bookings', () => {
  const res = (over: Partial<Reservation> = {}): Reservation => ({
    id: 'r1', restaurantId: 'owner1', customerUid: 'u1', customerName: 'Ana', contact: '0917',
    partySize: 2, slotStart: Date.now() + 86_400_000, slotEnd: Date.now() + 91_800_000,
    status: 'pending', note: '', createdAt: 1, editCount: 0, ...over,
  });

  const page = () => TestBed.createComponent(DashboardPage).componentInstance;

  it('lists pending requests under the Pending chip only', async () => {
    await setup();
    const p = page();
    p.reservations.set([res({ id: 'a' }), res({ id: 'b', status: 'approved' })]);
    p.setReservationFilter('pending');
    expect(p.visibleReservations().map(r => r.id)).toEqual(['a']);
    expect(p.countForFilter('pending')).toBe(1);
  });

  it('keeps future approved slots under Upcoming and drops past ones', async () => {
    await setup();
    const p = page();
    p.reservations.set([
      res({ id: 'future', status: 'approved' }),
      res({ id: 'past', status: 'approved', slotStart: Date.now() - 86_400_000 }),
    ]);
    p.setReservationFilter('upcoming');
    expect(p.visibleReservations().map(r => r.id)).toEqual(['future']);
  });

  it('shows every status under All, sorted by slot', async () => {
    await setup();
    const p = page();
    p.reservations.set([res({ id: 'late', slotStart: Date.now() + 200_000_000 }),
                        res({ id: 'soon', slotStart: Date.now() + 86_400_000 })]);
    p.setReservationFilter('all');
    expect(p.visibleReservations().map(r => r.id)).toEqual(['soon', 'late']);
  });

  it('approves a request and shows the new status', async () => {
    const approve = vi.fn(() => Promise.resolve());
    const p = await setup(approve);
    const r = res();
    p.reservations.set([r]);
    await p.approveReservation(r);
    expect(approve).toHaveBeenCalledWith('owner1', 'r1');
    expect(p.reservations()[0].status).toBe('approved');
  });

  it('declines a request', async () => {
    const decline = vi.fn(() => Promise.resolve());
    const p = await setup(decline);
    await p.declineReservation(res());
    expect(decline).toHaveBeenCalledWith('owner1', 'r1');
  });

  it('does not fire a second transition while one is in flight', async () => {
    let calls = 0;
    await setup(() => { calls++; return new Promise(() => {}); });
    const p = TestBed.createComponent(DashboardPage).componentInstance;
    const r = res();
    p.reservations.set([r]);
    void p.approveReservation(r);
    void p.declineReservation(r);
    expect(calls).toBe(1);
  });

  it('reports a refusal instead of pretending the booking was approved', async () => {
    await setup(() => Promise.reject({ code: 'permission-denied' }));
    const p = TestBed.createComponent(DashboardPage).componentInstance;
    p.reservations.set([res()]);
    await p.approveReservation(res());
    expect(p.reservationMsg()).toBe('');
    expect(p.reservationErr()).not.toBe('');
  });

  it('writes the reservations toggle to the listing', async () => {
    const setEnabled = vi.fn(() => Promise.resolve());
    const p = await setup(undefined, setEnabled);
    await p.setReservationEnabled(false);
    expect(setEnabled).toHaveBeenCalledWith('owner1', false);
  });

  it('snaps the toggle back to the old value when the write fails', async () => {
    const setEnabled = vi.fn(() => Promise.reject({ code: 'unavailable' }));
    const p = await setup(undefined, setEnabled);
    p.reservationEnabled.set(true);
    await p.setReservationEnabled(false);
    expect(setEnabled).toHaveBeenCalledWith('owner1', false);
    expect(p.reservationEnabled()).toBe(true);
    expect(p.reservationErr()).not.toBe('');
  });

  it('shows the empty state instead of a blank panel', async () => {
    await setup();
    const fixture = TestBed.createComponent(DashboardPage);
    await fixture.componentInstance.ionViewWillEnter();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No reservations yet.');
  });
});

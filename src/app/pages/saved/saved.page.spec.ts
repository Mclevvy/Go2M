import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { SavedPage } from './saved.page';
import { UserDataService } from '../../services/user-data.service';
import { AuthService } from '../../services/auth.service';
import { ReservationService } from '../../services/reservation.service';
import { MyReservationRef, Place, Reservation, reservationDocId } from '../../models/place.model';

const place = (id: string, name: string): Place => ({
  id, name, address: 'Calapan', description: '', tags: ['Burgers'],
  priceLevel: 1, openNow: true, lat: 0, lng: 0, distanceM: 0,
});

const stub = () => ({
  favorites: signal<Place[]>([]),
  dishFavorites: signal<any[]>([]),
  myReservations: signal<MyReservationRef[]>([]),
  recentlyViewed: signal<Place[]>([]),
  searches: signal<string[]>([]),
  error: signal(''),
  ready: signal(true),
  load: () => Promise.resolve(),
  clearSearches: () => Promise.resolve(),
  clearHistory: () => Promise.resolve(),
});

describe('SavedPage', () => {
  const setup = async (data: ReturnType<typeof stub>, cancel?: () => Promise<void>) => {
    await TestBed.configureTestingModule({
      imports: [SavedPage],
      providers: [
        provideRouter([]),
        { provide: UserDataService, useValue: data },
        { provide: AuthService, useValue: { user: signal<any>({ uid: 'u1' }), role: signal<any>(null) } },
        { provide: ReservationService, useValue: { cancel: cancel ?? (() => Promise.resolve()) } },
      ],
    }).compileComponents();
    return TestBed.createComponent(SavedPage);
  };

  it('shows favorites by default', async () => {
    const data = stub();
    data.favorites.set([place('a', 'Juan\'s Burger')]);
    const fixture = await setup(data);
    fixture.detectChanges();
    expect(fixture.componentInstance.view()).toBe('favorites');
    expect(fixture.componentInstance.items().map(p => p.id)).toEqual(['a']);
  });

  it('switches to recently viewed and previous searches', async () => {
    const data = stub();
    data.recentlyViewed.set([place('b', 'Maria\'s Kitchen')]);
    data.searches.set(['chicken', 'pizza']);
    const fixture = await setup(data);
    const page = fixture.componentInstance;

    page.setView({ detail: { value: 'recent' } });
    expect(page.items().map(p => p.id)).toEqual(['b']);

    page.setView({ detail: { value: 'searches' } });
    expect(page.items()).toEqual([]);
  });

  it('clears searches when the searches view is active', async () => {
    const data = stub();
    data.searches.set(['chicken']);
    const fixture = await setup(data);
    const page = fixture.componentInstance;
    page.view.set('searches');

    const spy = vi.spyOn(data, 'clearSearches');
    await page.clear();
    expect(spy).toHaveBeenCalled();
  });
});

describe('SavedPage reservations', () => {
  const setup = async (data: ReturnType<typeof stub>, cancel?: () => Promise<void>) => {
    await TestBed.configureTestingModule({
      imports: [SavedPage],
      providers: [
        provideRouter([]),
        { provide: UserDataService, useValue: data },
        { provide: AuthService, useValue: { user: signal<any>({ uid: 'u1' }), role: signal<any>(null) } },
        { provide: ReservationService, useValue: { cancel: cancel ?? (() => Promise.resolve()) } },
      ],
    }).compileComponents();
    return TestBed.createComponent(SavedPage);
  };

  // The pointer carries the doc id it was written under; the customer-facing cancel
  // still derives its own path with reservationDocId, exactly as the page does.
  const ref = (over: Partial<MyReservationRef> = {}): MyReservationRef => ({
    id: 'u1_1000',
    restaurantId: 'r1', restaurantName: "Juan's Burger", partySize: 2,
    slotStart: 1_000, slotEnd: 541_000, status: 'pending', createdAt: 1, updatedAt: 1, ...over,
  });

  it('offers cancel only for pending and approved bookings', async () => {
    const fixture = await setup(stub());
    const p = fixture.componentInstance;
    expect(p.canCancel(ref({ status: 'pending' }))).toBe(true);
    expect(p.canCancel(ref({ status: 'approved' }))).toBe(true);
    expect(p.canCancel(ref({ status: 'declined' }))).toBe(false);
    expect(p.canCancel(ref({ status: 'cancelled' }))).toBe(false);
    expect(p.canCancel(ref({ status: 'completed' }))).toBe(false);
  });

  it('cancels through the alert and reports it', async () => {
    const cancel = vi.fn(() => Promise.resolve());
    const fixture = await setup(stub(), cancel);
    const p = fixture.componentInstance;
    const r = ref();
    p.cancelTarget.set(r);
    const destructive = p.cancelButtons.find(b => b.text === 'Cancel reservation') as { handler: () => boolean };
    expect(destructive.handler()).toBe(true);
    expect(cancel).toHaveBeenCalledWith('r1', reservationDocId('u1', 1_000));
    await fixture.whenStable();
    expect(p.cancelMsg()).toContain('cancelled');
  });

  it('keeps the booking when the cancellation is refused', async () => {
    const cancel = vi.fn(() => Promise.reject({ code: 'permission-denied' }));
    const fixture = await setup(stub(), cancel);
    const p = fixture.componentInstance;
    await p.cancelReservation(ref());
    expect(p.cancelMsg()).toBe('');
    expect(p.cancelErr()).not.toBe('');
  });

  it('shows the empty state when there are none', async () => {
    const fixture = await setup(stub());
    const p = fixture.componentInstance;
    p.view.set('reservations');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No reservations yet.');
  });
});

describe('SavedPage owner gating', () => {
  const setup = async (data: ReturnType<typeof stub>, svc: Record<string, unknown> = {}) => {
    await TestBed.configureTestingModule({
      imports: [SavedPage],
      providers: [
        provideRouter([]),
        { provide: UserDataService, useValue: data },
        { provide: AuthService, useValue: { user: signal<any>({ uid: 'u1' }), role: signal<any>('restaurant') } },
        { provide: ReservationService, useValue: { cancel: () => Promise.resolve(), ...svc } },
      ],
    }).compileComponents();
    return TestBed.createComponent(SavedPage);
  };

  // The owner reads the restaurant's own document, not the customer's pointer.
  const booking = (over: Partial<Reservation> = {}): Reservation => ({
    id: 'c1_1000', restaurantId: 'u1', customerUid: 'c1', customerName: 'Maria',
    contact: '0917', partySize: 2, slotStart: 1_000, slotEnd: 541_000,
    status: 'pending', note: '', createdAt: 1, editCount: 0, ...over,
  });

  it('hides favorites content from restaurant accounts', async () => {
    const data = stub();
    data.favorites.set([place('a', 'Juan\'s Burger')]);
    const fixture = await setup(data);
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Saving is for customers.');
    expect(text).not.toContain('Juan\'s Burger');
  });

  it('hides saved dishes from restaurant accounts', async () => {
    const data = stub();
    data.dishFavorites.set([{ key: 'r1_m1', restaurantId: 'r1', restaurantName: 'A', name: 'Adobo' }]);
    const fixture = await setup(data);
    fixture.componentInstance.view.set('dishes');
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Saving is for customers.');
    expect(text).not.toContain('Adobo');
  });

  it('keeps reservations visible for restaurant accounts', async () => {
    const fixture = await setup(stub());
    fixture.componentInstance.view.set('reservations');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No reservations yet.');
  });

  it('approves a request and swaps the buttons for the status chip', async () => {
    const approve = vi.fn(() => Promise.resolve());
    const fixture = await setup(stub(), { approve, decline: () => Promise.resolve() });
    const p = fixture.componentInstance;
    p.view.set('reservations');
    p.ownerReservations.set([booking()]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Maria');
    expect(fixture.nativeElement.textContent).toContain('Approve');

    await p.approveBooking(p.ownerReservations()[0]);
    expect(approve).toHaveBeenCalledWith('u1', 'c1_1000');
    expect(p.ownerReservations()[0].status).toBe('approved');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Confirmed');
    expect(fixture.nativeElement.textContent).not.toContain('Approve');
  });

  it('keeps the request pending when the decision is refused', async () => {
    const decline = vi.fn(() => Promise.reject({ code: 'permission-denied' }));
    const fixture = await setup(stub(), { decline, approve: () => Promise.resolve() });
    const p = fixture.componentInstance;
    p.view.set('reservations');
    p.ownerReservations.set([booking()]);

    await p.declineBooking(p.ownerReservations()[0]);
    expect(decline).toHaveBeenCalledWith('u1', 'c1_1000');
    expect(p.ownerReservations()[0].status).toBe('pending');
    expect(p.bookingErr()).not.toBe('');
  });

  it('loads the restaurant requests for an owner only', async () => {
    const getForRestaurant = vi.fn(() => Promise.resolve([booking()]));
    const fixture = await setup(stub(), { getForRestaurant });
    const p = fixture.componentInstance;

    await p.ionViewWillEnter();
    expect(getForRestaurant).toHaveBeenCalledWith('u1');
    expect(p.ownerReservations().length).toBe(1);
  });
});

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { ReservationsPage } from './reservations.page';
import { UserDataService } from '../../services/user-data.service';
import { AuthService } from '../../services/auth.service';
import { ReservationService } from '../../services/reservation.service';
import { MyReservationRef, Reservation, reservationDocId } from '../../models/place.model';

const FUTURE = Date.now() + 86_400_000;
const PAST = Date.now() - 86_400_000;

const dataStub = () => ({
  myReservations: signal<MyReservationRef[]>([]),
  ready: signal(true),
  load: () => Promise.resolve(),
});

const ref = (over: Partial<MyReservationRef> = {}): MyReservationRef => ({
  id: 'u1_1', restaurantId: 'r1', restaurantName: "Juan's Burger", partySize: 2,
  slotStart: FUTURE, slotEnd: FUTURE + 541_000, status: 'pending', createdAt: 1, updatedAt: 1, ...over,
});

// The owner reads the restaurant's own document, not the customer's pointer.
const booking = (over: Partial<Reservation> = {}): Reservation => ({
  id: 'c1_1', restaurantId: 'u1', customerUid: 'c1', customerName: 'Maria', contact: '0917',
  partySize: 2, slotStart: FUTURE, slotEnd: FUTURE + 541_000, status: 'pending',
  note: '', createdAt: 1, editCount: 0, ...over,
});

describe('ReservationsPage', () => {
  const setup = async (
    data: ReturnType<typeof dataStub>, role: 'customer' | 'restaurant', svc: Record<string, unknown> = {},
  ) => {
    await TestBed.configureTestingModule({
      imports: [ReservationsPage],
      providers: [
        provideRouter([]),
        { provide: UserDataService, useValue: data },
        { provide: AuthService, useValue: { user: signal<any>({ uid: 'u1' }), role: signal<any>(role) } },
        {
          provide: ReservationService,
          useValue: { getForRestaurant: () => Promise.resolve([]), ...svc },
        },
      ],
    }).compileComponents();
    return TestBed.createComponent(ReservationsPage);
  };

  it('lists only upcoming bookings, never past or cancelled ones', async () => {
    const data = dataStub();
    data.myReservations.set([
      ref({ id: 'past', slotStart: PAST }),
      ref({ id: 'cancelled', status: 'cancelled' }),
      ref({ id: 'live' }),
    ]);
    const fixture = await setup(data, 'customer');
    expect(fixture.componentInstance.upcoming().map(r => r.id)).toEqual(['live']);
  });

  it('reads the restaurant requests for an owner, upcoming only', async () => {
    const getForRestaurant = vi.fn(() =>
      Promise.resolve([booking({ id: 'next' }), booking({ id: 'past', slotStart: PAST })]));
    const fixture = await setup(dataStub(), 'restaurant', { getForRestaurant });
    const p = fixture.componentInstance;

    await p.ionViewWillEnter();
    expect(getForRestaurant).toHaveBeenCalledWith('u1');
    expect(p.requests().map(r => r.id)).toEqual(['next']);
  });

  it('approves a pending request and reports it', async () => {
    const approve = vi.fn(() => Promise.resolve());
    const fixture = await setup(dataStub(), 'restaurant', { approve });
    const p = fixture.componentInstance;
    p.ownerReservations.set([booking()]);

    await p.approve(booking());
    expect(approve).toHaveBeenCalledWith('u1', 'c1_1');
    expect(p.ownerReservations()[0].status).toBe('approved');
    expect(p.msg()).toContain('approved');
  });

  it('cancels through the alert and reports it', async () => {
    const cancel = vi.fn(() => Promise.resolve());
    const fixture = await setup(dataStub(), 'customer', { cancel });
    const p = fixture.componentInstance;
    p.cancelTarget.set(ref());
    const destructive = p.cancelButtons.find(b => b.text === 'Cancel reservation') as { handler: () => boolean };

    expect(destructive.handler()).toBe(true);
    expect(cancel).toHaveBeenCalledWith('r1', reservationDocId('u1', FUTURE));
    await fixture.whenStable();
    expect(p.msg()).toContain('cancelled');
  });
});

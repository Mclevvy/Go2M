import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { PlacePage, initialReservationDraft, reservePostError, reviewPostError, reviewsLoadError, RESERVE_CLOSE_DELAY_MS } from './place.page';
import { Share } from '@capacitor/share';

vi.mock('@capacitor/share', () => ({ Share: { share: vi.fn() } }));

const shareFn = () => Share.share as unknown as ReturnType<typeof vi.fn>;
import { AuthService } from '../../services/auth.service';
import { AnalyticsService } from '../../services/analytics.service';
import { LocationService } from '../../services/location.service';
import { PhotoService } from '../../services/photo.service';
import { RestaurantService } from '../../services/restaurant.service';
import { ReservationService } from '../../services/reservation.service';
import { UserDataService } from '../../services/user-data.service';
import { ASPECT_MIN_RATINGS, reservationProblem, reservationSlotEnd, reservationSlotStart } from '../../models/place.model';

const authStub = () => ({
  user: signal<any>({ uid: 'u1' }),
  role: signal<'customer' | 'restaurant'>('customer'),
  fullName: signal('Ana'),
  displayName: signal('Ana'),
  initials: signal('A'),
  // submitReserve reads these like submitReview does; healthy default: usable profile.
  needsProfile: signal(false),
  disabled: signal(false),
  whenReady: () => Promise.resolve(),
  logout: () => Promise.resolve(),
});

/** A review of the whole visit: one overall rating, optional aspects, no dish. */
const review = (over: any = {}) => ({
  id: 'r1', authorId: 'u', authorName: 'Ana', rating: 4,
  tags: [], comment: '', photo: '', createdAt: 1, editCount: 0, ...over,
});

/** A myReservations pointer for the overlap-guard tests. */
const myRef = (over: any = {}) => ({
  id: 'u1_1', restaurantId: 'r1', restaurantName: 'A', partySize: 2,
  slotStart: 1_000, slotEnd: 2_000, status: 'pending', createdAt: 1, updatedAt: 1, ...over,
});

/** A listing whose stored aggregate is ahead of its review documents. */
const staleAggregatePlace = (over: any = {}) => ({
  id: 'r1', name: 'A', address: 'Somewhere', description: '', tags: [], priceLevel: 1,
  openNow: true, lat: 0, lng: 0, distanceM: 0, rating: 4.9, ratingCount: 4, ...over,
});

function configure(serviceOverrides: Record<string, unknown> = {}, userOverrides: Record<string, unknown> = {}) {
  return TestBed.configureTestingModule({
    imports: [PlacePage],
    providers: [
      provideRouter([]),
      { provide: AuthService, useValue: authStub() },
      { provide: RestaurantService, useValue: {
        getById: () => Promise.resolve(undefined),
        getMenu: () => Promise.resolve([]),
        getReviews: () => Promise.resolve([]),
        setReservationEnabled: () => Promise.resolve(),
        ...serviceOverrides,
      } },
      { provide: ReservationService, useValue: {
        create: (serviceOverrides as Record<string, any>)['create'] ?? (() => Promise.resolve({} as any)),
        cancel: () => Promise.resolve(),
        listMine: (serviceOverrides as Record<string, any>)['listMine'] ?? (() => Promise.resolve([])),
      } },
      { provide: LocationService, useValue: { getPosition: () => Promise.resolve({ lat: 0, lng: 0 }) } },
      { provide: PhotoService, useValue: { uploadReviewPhotos: () => Promise.resolve([]) } },
      // ngOnInit records a view on every loaded listing, so the stub needs it.
      { provide: UserDataService, useValue: {
        isFavorite: () => false, isDishFavorite: () => false, recordView: () => Promise.resolve(),
        ...userOverrides,
      } },
      { provide: AnalyticsService, useValue: { recordView: () => Promise.resolve() } },
    ],
  }).compileComponents();
}

describe('reviewPostError', () => {
  it('names a rules problem instead of blaming the connection', () => {
    const msg = reviewPostError({ code: 'permission-denied' });
    expect(msg).toContain('Firestore refused');
    expect(msg).not.toContain('connection');
  });

  it('separates an offline client from a rules problem', () => {
    expect(reviewPostError({ code: 'unavailable' })).toContain('connection');
    expect(reviewPostError({ code: 'permission-denied' })).not.toContain('connection');
  });

  it('appends the write diagnosis when the service attached one', () => {
    const msg = reviewPostError({ code: 'permission-denied', detail: 'owners cannot review' });
    expect(msg).toContain('Firestore refused');
    expect(msg).toContain('owners cannot review');
  });

  it('reports client-side validation failures', () => {
    expect(reviewPostError(new Error('BAD_RATING'))).toContain('1 and 5');
    expect(reviewPostError(new Error('OWN_REVIEW'))).toContain('cannot review');
  });

  it('still surfaces an unknown code rather than hiding it', () => {
    expect(reviewPostError({ code: 'weird-code' })).toContain('weird-code');
    expect(reviewPostError(new Error('boom'))).toContain('Could not post');
  });
});

describe('reservePostError', () => {
  it('maps a rules refusal to friendly copy without leaking the code', () => {
    const msg = reservePostError({ code: 'permission-denied' });
    expect(msg).not.toContain('permission-denied');
    expect(msg).not.toContain('(');
    expect(msg).toContain('request');
  });

  it('names a lost connection or an expired session without codes', () => {
    expect(reservePostError({ code: 'unavailable' })).toContain('connection');
    expect(reservePostError({ code: 'unauthenticated' })).toContain('Sign in');
  });

  it('maps client-side slot failures to the fix instead of a generic failure', () => {
    expect(reservePostError(new Error('PAST_SLOT'))).toContain('later slot');
    expect(reservePostError(new Error('OWN_BOOKING'))).toContain('own restaurant');
  });

  it('never surfaces a raw code for unknown failures', () => {
    const msg = reservePostError({ code: 'weird-code' });
    expect(msg).not.toContain('weird-code');
    expect(msg).toContain('Could not send');
  });
});

describe('PlacePage review averages', () => {
  beforeEach(async () => { await configure(); });

  const page = () => TestBed.createComponent(PlacePage).componentInstance;

  it('hides an aspect that fewer than three customers rated', () => {
    // One 5-star food rating would otherwise read as a fact about the restaurant.
    const p = page();
    p.reviews.set([
      review({ id: 'a', food: 5 }),
      review({ id: 'b', food: 4 }),
    ]);
    expect(p.aspectRows().map(r => r.key)).toEqual([]);
  });

  it('shows an aspect once it reaches the floor, with its own count', () => {
    const p = page();
    p.reviews.set([
      review({ id: 'a', food: 5 }),
      review({ id: 'b', food: 4 }),
      review({ id: 'c', food: 3 }),
      review({ id: 'd', rating: 5 }),
    ]);
    const row = p.aspectRows().find(r => r.key === 'food');
    expect(row).toBeDefined();
    expect(row!.count).toBe(ASPECT_MIN_RATINGS);
    expect(row!.average).toBe(4);
    // Only food cleared the floor; service and value did not.
    expect(p.aspectRows()).toHaveLength(1);
  });

  it('keeps the overall count independent of how many aspects were rated', () => {
    const p = page();
    p.reviews.set([review({ id: 'a' }), review({ id: 'b' }), review({ id: 'c', food: 5 })]);
    expect(p.averages().count).toBe(3);
    expect(p.averages().foodCount).toBe(1);
  });

  it('falls back to the stored aggregate when no review carries a rating', () => {
    const p = page();
    p.place.set({ id: 'r1', name: 'A', rating: 4.4, ratingCount: 12 } as any);
    p.reviews.set([review({ id: 'a', rating: 0 })]);
    expect(p.displayRating()).toBe(4.4);
    expect(p.displayRatingCount()).toBe(12);
  });
});

describe('PlacePage optional aspect input', () => {
  beforeEach(async () => { await configure(); });

  const page = () => TestBed.createComponent(PlacePage).componentInstance;

  it('starts every aspect unset rather than at five stars', () => {
    // A customer who never considered service must not post a 5 for it.
    expect(page().draft()).toMatchObject({ rating: 5 });
    expect(page().aspectValue('food')).toBe(0);
    expect(page().aspectValue('serviceRating')).toBe(0);
    expect(page().aspectValue('valueRating')).toBe(0);
  });

  it('clears an aspect when the same star is tapped again', () => {
    const p = page();
    p.setAspect('food', 4);
    expect(p.aspectValue('food')).toBe(4);
    p.setAspect('food', 4);
    expect(p.aspectValue('food')).toBe(0);
  });

  it('leaves the other aspects alone when one is cleared', () => {
    const p = page();
    p.setAspect('food', 4);
    p.setAspect('valueRating', 2);
    p.setAspect('food', 4);
    expect(p.aspectValue('valueRating')).toBe(2);
  });
});

describe('PlacePage my review', () => {
  beforeEach(async () => { await configure(); });

  const page = () => TestBed.createComponent(PlacePage).componentInstance;

  it('finds the signed-in customers review with no dish selection to make', () => {
    const p = page();
    p.reviews.set([
      review({ id: 'theirs', authorId: 'u2', rating: 1 }),
      review({ id: 'mine', authorId: 'u1', rating: 5 }),
    ]);
    expect(p.myReview()?.id).toBe('mine');
  });

  it('is null when this customer has not reviewed the restaurant', () => {
    const p = page();
    p.reviews.set([review({ id: 'theirs', authorId: 'u2' })]);
    expect(p.myReview()).toBeNull();
  });

  it('loads an existing review into the form, leaving unrated aspects unset', () => {
    const p = page();
    p.startEditing(review({ id: 'mine', authorId: 'u1', rating: 3, food: 5, comment: 'was wrong' }));

    expect(p.draft()).toMatchObject({ rating: 3, food: 5, comment: 'was wrong' });
    // Never rated, so it must not come back as a guess.
    expect(p.aspectValue('serviceRating')).toBe(0);
    expect(p.editingReviewId()).toBe('u1');
  });

  it('jumps to the reviews tab so the editor is actually on screen', () => {
    const p = page();
    p.setTab('menu');
    p.startEditing(review({ authorId: 'u1' }));
    expect(p.tab()).toBe('reviews');
  });

  it('leaves the form alone when Keep as is is chosen', () => {
    const p = page();
    p.reviews.set([review({ id: 'mine', authorId: 'u1' })]);
    const cancel = p.editButtons.find(b => b.text === 'Keep as is') as { role?: string };
    expect(cancel.role).toBe('cancel');
    expect(p.editingReviewId()).toBeNull();
  });

  it('opens the existing review from the confirm prompt', () => {
    const p = page();
    p.reviews.set([review({ id: 'mine', authorId: 'u1' })]);
    const confirm = p.editButtons.find(b => b.text === 'Edit my review') as { handler: () => boolean };
    expect(confirm.handler()).toBe(true);
    expect(p.editingReviewId()).toBe('u1');
  });
});

describe('PlacePage edited label', () => {
  beforeEach(async () => { await configure(); });

  const page = () => TestBed.createComponent(PlacePage).componentInstance;

  it('marks a review the customer revised', () => {
    expect(page().isEdited(review({ editCount: 1, updatedAt: 5 }))).toBe(true);
  });

  it('leaves an untouched review unmarked', () => {
    expect(page().isEdited(review({ editCount: 0 }))).toBe(false);
    expect(page().isEdited(review({ editCount: 2 }))).toBe(false);
  });

  it('names the date the customer edited it, not the date they first posted', () => {
    const label = page().editedLabel(review({ createdAt: Date.UTC(2020, 0, 1), updatedAt: Date.UTC(2025, 5, 2) }));
    expect(label).toContain('Edited');
    expect(label).toMatch(/2025/);
  });
});

describe('PlacePage review dates', () => {
  beforeEach(async () => { await configure(); });

  const page = () => TestBed.createComponent(PlacePage).componentInstance;

  it('renders a review with no timestamp without producing a bogus date', () => {
    expect(page().timeAgo(0)).toBe('');
  });

  it('labels a recent review in relative terms', () => {
    expect(page().timeAgo(Date.now() - 2 * 3_600_000)).toBe('2h ago');
  });

  it('exposes a machine-readable value for the time element', () => {
    expect(page().isoDate(0)).toBe(new Date(0).toISOString());
  });

  it('gives the tooltip a fuller date than the relative label', () => {
    const ms = Date.UTC(2025, 2, 12, 9, 30);
    const p = page();
    expect(p.fullDate(ms)).toMatch(/\d{4}/);
    expect(p.fullDate(ms)).not.toBe(p.timeAgo(ms));
  });
});

describe('reviewsLoadError', () => {
  it('names a rules refusal, since that is what a stale ruleset produces', () => {
    expect(reviewsLoadError({ code: 'permission-denied' })).toContain('firestore.rules');
  });

  it('does not blame the rules for an offline client', () => {
    expect(reviewsLoadError({ code: 'unavailable' })).toContain('connection');
    expect(reviewsLoadError({ code: 'unavailable' })).not.toContain('firestore.rules');
  });

  it('still surfaces an unknown code rather than hiding it', () => {
    expect(reviewsLoadError({ code: 'weird-code' })).toContain('weird-code');
    expect(reviewsLoadError(new Error('boom'))).toContain('could not be loaded');
  });
});

describe('PlacePage review list loading', () => {
  it('reports a refused read instead of presenting an empty restaurant', async () => {
    await configure({
      getById: () => Promise.resolve(staleAggregatePlace()),
      getReviews: () => Promise.reject({ code: 'permission-denied' }),
    });
    const p = TestBed.createComponent(PlacePage).componentInstance;
    await p.ngOnInit();

    expect(p.reviews()).toEqual([]);
    // The bug: this used to be swallowed, so a stored count sat above an empty tab.
    expect(p.reviewsLoadErr()).toContain('firestore.rules');
  });

  it('stays quiet about the count when the read succeeds and there are none', async () => {
    await configure({
      getById: () => Promise.resolve(staleAggregatePlace()),
      getReviews: () => Promise.resolve([]),
    });
    const p = TestBed.createComponent(PlacePage).componentInstance;
    await p.ngOnInit();

    expect(p.reviewsLoadErr()).toBe('');
    expect(p.reviews()).toEqual([]);
  });

  it('keeps the reviews it did read', async () => {
    await configure({
      getById: () => Promise.resolve(staleAggregatePlace()),
      getReviews: () => Promise.resolve([review({ id: 'a' })]),
    });
    const p = TestBed.createComponent(PlacePage).componentInstance;
    await p.ngOnInit();

    expect(p.reviewsLoadErr()).toBe('');
    expect(p.reviews()).toHaveLength(1);
  });

  it('shows the empty state instead of a bare score summary the list cannot back', async () => {
    // This is the reported bug: the stored aggregate said 4.9 across 4 reviews, so
    // the panel rendered that summary and then no cards and no empty state at all.
    await configure({
      getById: () => Promise.resolve(staleAggregatePlace()),
      getReviews: () => Promise.resolve([]),
    });
    const fixture = TestBed.createComponent(PlacePage);
    const p = fixture.componentInstance;
    await p.ngOnInit();
    p.tab.set('reviews');
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('No reviews yet.');
    expect(p.displayRating()).toBe(4.9);
    expect(fixture.nativeElement.querySelector('.score')).toBeNull();
  });

  it('shows the refusal instead of claiming the restaurant has no reviews', async () => {
    await configure({
      getById: () => Promise.resolve(staleAggregatePlace()),
      getReviews: () => Promise.reject({ code: 'permission-denied' }),
    });
    const fixture = TestBed.createComponent(PlacePage);
    const p = fixture.componentInstance;
    await p.ngOnInit();
    p.tab.set('reviews');
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Firestore refused the read');
    expect(text).not.toContain('No reviews yet.');
  });

  it('still renders the cards when the read succeeds', async () => {
    await configure({
      getById: () => Promise.resolve(staleAggregatePlace()),
      getReviews: () => Promise.resolve([review({ id: 'a', authorName: 'Ana' })]),
    });
    const fixture = TestBed.createComponent(PlacePage);
    const p = fixture.componentInstance;
    await p.ngOnInit();
    p.tab.set('reviews');
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelectorAll('article.review')).toHaveLength(1);
  });
});

describe('PlacePage save gating', () => {
  beforeEach(async () => { await configure(); });

  const page = () => TestBed.createComponent(PlacePage).componentInstance;
  const roleOf = () => TestBed.inject(AuthService).role as { set: (r: any) => void };
  const userOf = () => TestBed.inject(AuthService).user as { set: (u: any) => void };

  it('lets customers and signed-out visitors save', () => {
    expect(page().canSave()).toBe(true);
    userOf().set(null);
    roleOf().set(null);
    expect(page().canSave()).toBe(true);
  });

  it('hides save affordances while a signed-in role is still loading', () => {
    roleOf().set(null);
    expect(page().canSave()).toBe(false);
  });

  it('blocks saves for restaurant accounts', () => {
    roleOf().set('restaurant');
    expect(page().canSave()).toBe(false);
  });

  it('renders the header heart for customers', async () => {
    await configure();
    const fixture = TestBed.createComponent(PlacePage);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-label="Save to favorites"]')).not.toBeNull();
  });

  it('renders no header heart for restaurant accounts', async () => {
    await configure();
    roleOf().set('restaurant');
    const fixture = TestBed.createComponent(PlacePage);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-label="Save to favorites"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-label="Remove from favorites"]')).toBeNull();
  });

  it('renders the dish save button for customers', async () => {
    await configure();
    const fixture = TestBed.createComponent(PlacePage);
    const p = fixture.componentInstance;
    p.place.set(staleAggregatePlace() as any);
    p.selectedDish.set({ id: 'm1', name: 'Adobo', price: 100 } as any);
    p.loading.set(false);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.dish-actions')).not.toBeNull();
  });

  it('hides the dish save button for restaurant accounts', async () => {
    await configure();
    roleOf().set('restaurant');
    const fixture = TestBed.createComponent(PlacePage);
    const p = fixture.componentInstance;
    p.place.set(staleAggregatePlace() as any);
    p.selectedDish.set({ id: 'm1', name: 'Adobo', price: 100 } as any);
    p.loading.set(false);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.dish-actions')).toBeNull();
  });

  it('ignores toggles from restaurant accounts', async () => {
    const toggleFavorite = vi.fn(() => Promise.resolve());
    const toggleDishFavorite = vi.fn(() => Promise.resolve());
    await configure({}, { toggleFavorite, toggleDishFavorite });
    const p = TestBed.createComponent(PlacePage).componentInstance;
    roleOf().set('restaurant');
    p.place.set(staleAggregatePlace() as any);
    p.toggleFavorite();
    await p.toggleDishFavorite({ id: 'm1' } as any);
    expect(toggleFavorite).not.toHaveBeenCalled();
    expect(toggleDishFavorite).not.toHaveBeenCalled();
  });
});

describe('PlacePage reservation sheet', () => {
  beforeEach(async () => { await configure({ create: () => Promise.resolve({} as any) }); });

  const page = () => TestBed.createComponent(PlacePage).componentInstance;

  const dateKey = (ms: number) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  // Derived from today, never hardcoded: a fixed future date ages into a past
  // slot or out of the 90-day window and the suite goes red on its own.
  const plusDays = (n: number) => dateKey(Date.now() + n * 86_400_000);
  // The Monday-only listing below is shut every Sunday; the next one at noon is
  // always a future closed-day slot no matter when the suite runs.
  const nextSunday = () => {
    const delta = (7 - new Date().getDay()) % 7;
    return plusDays(delta === 0 ? 7 : delta);
  };

  it('starts on a bookable default: tomorrow, 18:00, two people, contact prefilled', () => {
    const d = initialReservationDraft('ana@example.com');
    expect(d.time).toBe('18:00');
    expect(d.partySize).toBe(2);
    expect(d.contact).toBe('ana@example.com');
    expect(reservationProblem({ ...d, hours: [], now: new Date(2026, 9, 14, 12).getTime() })).toBeNull();
  });

  it('keeps submit blocked for a slot that already started', () => {
    const p = page();
    p.reserve.set({ date: '2026-10-14', time: '10:00', partySize: 2, contact: '09', note: '' });
    expect(p.reserveProblem()).toContain('past');
  });

  it('blocks a day more than 90 days out', () => {
    const p = page();
    p.reserve.set({ date: plusDays(91), time: '18:00', partySize: 2, contact: '09', note: '' });
    expect(p.reserveProblem()).toContain('90');
  });

  it('blocks a day the restaurant is closed', () => {
    const p = page();
    p.place.set({ id: 'r1', name: 'A', hours: [{ startDay: 1, endDay: 1, opensAt: '09:00', closesAt: '17:00' }] } as any);
    p.reserve.set({ date: nextSunday(), time: '12:00', partySize: 2, contact: '09', note: '' });
    expect(p.reserveProblem()).toContain('closed');
  });

  it('clamps the party stepper at 1 and 20', () => {
    const p = page();
    p.patchReserve({ partySize: 25 });
    expect(p.reserve().partySize).toBe(20);
    p.patchReserve({ partySize: 0 });
    expect(p.reserve().partySize).toBe(1);
  });

  it('hides the Reserve button unless the owner turned reservations on', () => {
    const p = page();
    p.place.set({ id: 'r1', name: 'A' } as any);
    expect(p.canReserve()).toBe(false);
    p.place.set({ id: 'r1', name: 'A', reservationEnabled: true } as any);
    expect(p.canReserve()).toBe(true);
  });

  it('never offers a reservation on your own listing', () => {
    const p = page();
    p.place.set({ id: 'u1', name: 'Mine', reservationEnabled: true } as any);
    expect(p.canReserve()).toBe(false);
  });

  it('keeps a second submit from posting twice', async () => {
    let calls = 0;
    await configure({ create: () => { calls++; return new Promise(() => {}); } });
    const p = TestBed.createComponent(PlacePage).componentInstance;
    p.place.set({ id: 'r1', name: 'A', reservationEnabled: true } as any);
    p.reserve.set({ date: plusDays(3), time: '18:00', partySize: 2, contact: '09', note: '' });
    void p.submitReserve();
    await p.submitReserve();
    expect(calls).toBe(1);
  });

  it('confirms with one line and reports a refusal instead of a success', async () => {
    await configure({ create: () => Promise.reject({ code: 'permission-denied' }) });
    const p = TestBed.createComponent(PlacePage).componentInstance;
    p.place.set({ id: 'r1', name: 'A', reservationEnabled: true } as any);
    p.reserve.set({ date: plusDays(3), time: '18:00', partySize: 2, contact: '09', note: '' });
    await p.submitReserve();
    expect(p.reserveOk()).toBe('');
    expect(p.reserveErr()).not.toBe('');
    // A customer cannot act on a Firestore code, so it must not leak into the copy.
    expect(p.reserveErr()).not.toContain('permission-denied');
    expect(p.reserveErr()).not.toContain('(');
  });

  it('shows the confirmation briefly, then closes the sheet on its own', async () => {
    const fixture = TestBed.createComponent(PlacePage);
    const p = fixture.componentInstance;
    await p.ngOnInit();
    p.place.set(staleAggregatePlace({ reservationEnabled: true }) as any);
    p.reserve.set({ date: plusDays(3), time: '18:00', partySize: 2, contact: '09', note: '' });
    p.reserveOpen.set(true);
    await p.submitReserve();
    // closeReserve() closes through setTimeout: without flushing that macrotask
    // this spec would pass even with the close restored on the success path.
    await new Promise(r => setTimeout(r));
    expect(p.reserveOk()).toContain('Request sent');
    expect(p.reserveOpen()).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.reserve-content .ok')?.textContent).toContain('Request sent');
    // The auto-close fires RESERVE_CLOSE_DELAY_MS later; with it removed this
    // final assertion fails (the sheet stays open), so the test is not vacuous.
    await new Promise(r => setTimeout(r, RESERVE_CLOSE_DELAY_MS + 150));
    await new Promise(r => setTimeout(r));
    expect(p.reserveOpen()).toBe(false);
  });

  it('refuses a slot overlapping a live booking at the same restaurant', async () => {
    let calls = 0;
    const date = plusDays(3);
    const start = reservationSlotStart(date, '18:00')!;
    await configure({
      create: () => { calls++; return Promise.resolve({} as any); },
      listMine: () => Promise.resolve([myRef({
        slotStart: start + 30 * 60_000, slotEnd: start + 120 * 60_000, status: 'pending',
      })]),
    });
    const p = TestBed.createComponent(PlacePage).componentInstance;
    p.place.set({ id: 'r1', name: 'A', reservationEnabled: true } as any);
    p.reserve.set({ date, time: '18:00', partySize: 2, contact: '09', note: '' });
    p.reserveOpen.set(true);
    await p.submitReserve();
    expect(calls).toBe(0);
    expect(p.reserveOk()).toBe('');
    // Friendly copy: no Firestore code may leak into it.
    expect(p.reserveErr()).toContain('already have a booking');
    expect(p.reserveErr()).not.toContain('(');
    expect(p.reserveOpen()).toBe(true);
  });

  it('ignores finished bookings and other restaurants when checking overlap', async () => {
    let calls = 0;
    const date = plusDays(3);
    const start = reservationSlotStart(date, '18:00')!;
    const end = reservationSlotEnd(start);
    await configure({
      create: () => { calls++; return Promise.resolve({} as any); },
      listMine: () => Promise.resolve([
        myRef({ slotStart: start, slotEnd: end, status: 'completed' }),
        myRef({ slotStart: start, slotEnd: end, status: 'cancelled' }),
        myRef({ slotStart: start, slotEnd: end, status: 'declined' }),
        myRef({ restaurantId: 'r2', slotStart: start, slotEnd: end, status: 'approved' }),
      ]),
    });
    const p = TestBed.createComponent(PlacePage).componentInstance;
    p.place.set({ id: 'r1', name: 'A', reservationEnabled: true } as any);
    p.reserve.set({ date, time: '18:00', partySize: 2, contact: '09', note: '' });
    await p.submitReserve();
    expect(calls).toBe(1);
    expect(p.reserveOk()).toContain('Request sent');
  });

  it('allows back-to-back slots that only touch at the edge', async () => {
    let calls = 0;
    const date = plusDays(3);
    const start = reservationSlotStart(date, '18:00')!;
    const end = reservationSlotEnd(start);
    await configure({
      create: () => { calls++; return Promise.resolve({} as any); },
      listMine: () => Promise.resolve([
        // Ends exactly when the new slot starts; starts exactly when it ends.
        myRef({ slotStart: start - 90 * 60_000, slotEnd: start, status: 'approved' }),
        myRef({ slotStart: end, slotEnd: end + 90 * 60_000, status: 'pending' }),
      ]),
    });
    const p = TestBed.createComponent(PlacePage).componentInstance;
    p.place.set({ id: 'r1', name: 'A', reservationEnabled: true } as any);
    p.reserve.set({ date, time: '18:00', partySize: 2, contact: '09', note: '' });
    await p.submitReserve();
    expect(calls).toBe(1);
    expect(p.reserveOk()).toContain('Request sent');
  });
});

describe('PlacePage share', () => {
  beforeEach(async () => { await configure(); });

  const page = () => TestBed.createComponent(PlacePage).componentInstance;

  afterEach(() => { vi.clearAllMocks(); });

  it('shares title, text, url and an Android dialog title on native', async () => {
    shareFn().mockResolvedValue({});
    const p = page();
    p.place.set(staleAggregatePlace({ name: 'A', tags: ['sisig'] }) as any);
    await p.share();
    expect(shareFn()).toHaveBeenCalledWith(expect.objectContaining({
      title: 'A',
      text: expect.stringContaining('sisig'),
      url: expect.stringContaining('/tabs/place/r1'),
      dialogTitle: 'A',
    }));
  });

  it('shares text only when the listing has no id to link', async () => {
    shareFn().mockResolvedValue({});
    const p = page();
    p.place.set(staleAggregatePlace({ id: '', name: 'A' }) as any);
    await p.share();
    const arg = shareFn().mock.calls[0][0] as Record<string, unknown>;
    expect(arg['url']).toBeUndefined();
    expect(arg['text']).toContain('A');
  });

  it('falls back instead of crashing when native share is unavailable', async () => {
    shareFn().mockRejectedValue(new Error('not available'));
    const p = page();
    p.place.set(staleAggregatePlace() as any);
    await expect(p.share()).resolves.toBeUndefined();
  });
});
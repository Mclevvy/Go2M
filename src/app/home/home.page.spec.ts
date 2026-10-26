import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { HomePage } from './home.page';
import { AuthService } from '../services/auth.service';
import { LocationService } from '../services/location.service';
import { RestaurantService } from '../services/restaurant.service';

const authStub = () => ({
  user: signal(null),
  role: signal<'customer' | 'restaurant'>('customer'),
  fullName: signal(''),
  displayName: signal('Customer'),
  initials: signal('C'),
  whenReady: () => Promise.resolve(),
  logout: () => Promise.resolve(),
});

describe('HomePage', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HomePage],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: authStub() },
        { provide: LocationService, useValue: { getPosition: () => Promise.resolve({ lat: 13.3117, lng: 121.4478 }) } },
        { provide: RestaurantService, useValue: { getNearby: () => Promise.resolve([]) } },
      ],
    }).compileComponents();
  });

  it('should create', () => {
    const fixture = TestBed.createComponent(HomePage);
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('filters by craving and budget', () => {
    const page = TestBed.createComponent(HomePage).componentInstance;
    page.allPlaces.set([
      { id: 'a', name: 'Adobo', address: '', description: '', tags: ['Filipino'], priceLevel: 1, openNow: true, lat: 0, lng: 0, distanceM: 100 },
      { id: 'b', name: 'Truffle', address: '', description: '', tags: ['Grill'], priceLevel: 3, openNow: true, lat: 0, lng: 0, distanceM: 50 },
    ]);

    page.toggleCraving('Filipino');
    expect(page.shown().map(p => p.id)).toEqual(['a']);

    page.activeCravings.set(new Set());
    page.maxPrice.set(1);
    (page as any).applyFilters();
    expect(page.shown().map(p => p.id)).toEqual(['a']);

    page.maxPrice.set(0);
    page.term.set('truf');
    (page as any).applyFilters();
    expect(page.shown().map(p => p.id)).toEqual(['b']);
  });

  const place = (over: any) => ({
    id: 'x', name: 'X', address: '', description: '', tags: [],
    priceLevel: 1, openNow: true, lat: 0, lng: 0, distanceM: 100, ...over,
  });

  it('filters by distance and open now', () => {
    const page = TestBed.createComponent(HomePage).componentInstance;
    page.allPlaces.set([
      place({ id: 'near', distanceM: 200 }),
      place({ id: 'far', distanceM: 2000 }),
      place({ id: 'shut', distanceM: 300, openNow: false }),
    ]);

    page.maxDistance.set(1000);
    (page as any).applyFilters();
    expect(page.shown().map(p => p.id)).toEqual(['near', 'shut']);

    page.maxDistance.set(0);
    page.openOnly.set(true);
    (page as any).applyFilters();
    expect(page.shown().map(p => p.id)).toEqual(['near', 'far']);
  });

  it('maps radius slider index to metres including 30km', () => {
    const page = TestBed.createComponent(HomePage).componentInstance;
    page.allPlaces.set([
      place({ id: 'near', distanceM: 200 }),
      place({ id: 'far', distanceM: 25000 }),
    ]);

    page.onRadiusInput({ detail: { value: 6 } });
    expect(page.maxDistance()).toBe(30000);
    expect(page.distIndex()).toBe(6);
    expect(page.distLabel()).toBe('Within 30 km');
    expect(page.shown().map(p => p.id)).toEqual(['near', 'far']);

    page.onRadiusInput({ detail: { value: 1 } });
    expect(page.maxDistance()).toBe(1000);
    expect(page.distIndex()).toBe(1);
    expect(page.distLabel()).toBe('Within 1 km');
    expect(page.shown().map(p => p.id)).toEqual(['near']);

    page.onRadiusInput({ detail: { value: 0 } });
    expect(page.maxDistance()).toBe(0);
    expect(page.distIndex()).toBe(0);
    expect(page.distLabel()).toBe('Any distance');
  });

  it('sorts by rating and matches searched menu items', () => {
    const page = TestBed.createComponent(HomePage).componentInstance;
    page.allPlaces.set([
      place({ id: 'a', name: 'Adobo', rating: 4.2, distanceM: 900 }),
      place({ id: 'b', name: 'Truffle', rating: 4.9, distanceM: 100 }),
    ]);

    page.sort.set('rating');
    (page as any).applyFilters();
    expect(page.shown().map(p => p.id)).toEqual(['b', 'a']);

    page.sort.set('distance');
    page.term.set('cheeseburger');
    page.foodMatches.set(new Set(['a']));
    (page as any).applyFilters();
    expect(page.shown().map(p => p.id)).toEqual(['a']);
  });

  it('groups results into home sections when nothing is filtered', () => {
    const page = TestBed.createComponent(HomePage).componentInstance;
    page.allPlaces.set([
      place({ id: 'a', name: 'Adobo', rating: 4.5, createdAt: 5, distanceM: 100, tags: ['Filipino'] }),
      place({ id: 'b', name: 'Truffle', rating: 4, createdAt: 4, distanceM: 200, tags: ['Filipino'] }),
      place({ id: 'c', name: 'Sisig', rating: 4.8, openNow: false, createdAt: 3, distanceM: 300 }),
      place({ id: 'd', name: 'Halaya', openNow: false, createdAt: 6, distanceM: 400 }),
      place({ id: 'e', name: 'Kape', createdAt: 1, distanceM: 500 }),
    ]);
    (page as any).applyFilters();

    expect(page.sections().map(s => s.title))
      .toEqual(['Open now', 'Popular near you', 'New restaurants']);

    page.activeCravings.set(new Set(['Filipino']));
    (page as any).applyFilters();
    expect(page.sections().map(s => s.title)).toEqual(['Recommended for you']);
  });

  it('starts in list view and only accepts map or list', () => {
    const page = TestBed.createComponent(HomePage).componentInstance;
    expect(page.view()).toBe('list');

    page.setView('map');
    expect(page.view()).toBe('map');

    page.setView('grid');
    expect(page.view()).toBe('map');
  });

  it('leads with the first open-now place, then the nearest result', () => {
    const page = TestBed.createComponent(HomePage).componentInstance;
    page.allPlaces.set([
      place({ id: 'a', name: 'Adobo', rating: 4.5, distanceM: 100 }),
      place({ id: 'b', name: 'Truffle', rating: 4, distanceM: 200 }),
      place({ id: 'c', name: 'Sisig', openNow: false, distanceM: 300 }),
      place({ id: 'd', name: 'Halaya', openNow: false, distanceM: 400 }),
      place({ id: 'e', name: 'Kape', distanceM: 500 }),
    ]);
    (page as any).applyFilters();

    expect(page.sections()[0].title).toBe('Open now');
    expect(page.pick()?.id).toBe('a');

    // Filters flatten the sections but keep a lead.
    page.openOnly.set(true);
    (page as any).applyFilters();
    expect(page.sections()).toEqual([]);
    expect(page.pick()?.id).toBe('a');

    page.openOnly.set(false);
    page.term.set('zzz');
    (page as any).applyFilters();
    expect(page.shown()).toEqual([]);
    expect(page.pick()).toBeNull();
  });

  it('counts only the open places for the map bar', () => {
    const page = TestBed.createComponent(HomePage).componentInstance;
    page.allPlaces.set([
      place({ id: 'open', distanceM: 100 }),
      place({ id: 'shut', openNow: false, distanceM: 200 }),
    ]);
    (page as any).applyFilters();

    expect(page.openCount()).toBe(1);
  });

  it('splices offers into the numbered feed and hides it from owners', () => {
    const page = TestBed.createComponent(HomePage).componentInstance;
    page.allPlaces.set([
      place({ id: 'a', name: 'Adobo', rating: 4.5, createdAt: 5, distanceM: 100, tags: ['Filipino'], promo: '20% off' }),
      place({ id: 'b', name: 'Truffle', rating: 4, createdAt: 4, distanceM: 200, tags: ['Filipino'] }),
      place({ id: 'c', name: 'Sisig', rating: 4.8, openNow: false, createdAt: 3, distanceM: 300 }),
      place({ id: 'd', name: 'Halaya', openNow: false, createdAt: 6, distanceM: 400 }),
      place({ id: 'e', name: 'Kape', createdAt: 1, distanceM: 500 }),
    ]);
    (page as any).applyFilters();

    expect(page.feed().map(s => s.title))
      .toEqual(['Open now', 'Offers', 'Popular near you', 'New restaurants']);
    expect(page.feed()[1]).toEqual({ title: 'Offers', places: [], offers: true });

    // One group only: offers still go second, which is the end of the feed.
    page.activeCravings.set(new Set(['Filipino']));
    (page as any).applyFilters();
    expect(page.feed().map(s => s.title)).toEqual(['Recommended for you', 'Offers']);

    // A filtered flat list keeps the offers section, ahead of the results.
    page.activeCravings.set(new Set());
    page.term.set('adobo');
    (page as any).applyFilters();
    expect(page.sections()).toEqual([]);
    expect(page.feed().map(s => s.title)).toEqual(['Offers', 'All places']);

    (page.auth as any).role.set('restaurant');
    expect(page.feed()).toEqual([]);
    expect(page.pick()).toBeNull();
  });
});
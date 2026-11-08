import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { HomePage } from './home.page';
import { AuthService } from '../services/auth.service';
import { DEFAULT_CENTER, LocationService } from '../services/location.service';
import { RestaurantService } from '../services/restaurant.service';

// Leaflet only matters here for "did the map get created"; a handful of
// chainable stubs keeps the test independent of the browser layout engine.
const leaflet = vi.hoisted(() => {
  const layer = () => {
    const l: any = {};
    for (const k of ['addTo', 'bindTooltip', 'unbindTooltip', 'on', 'clearLayers', 'setLatLng']) l[k] = () => l;
    return l;
  };
  const map: any = {
    attributionControl: { setPrefix: () => undefined },
    invalidateSize: () => undefined,
    remove: () => undefined,
    removeLayer: () => undefined,
    getContainer: () => null,
  };
  map.setView = () => map;
  return { map, layer, createMap: vi.fn(() => map) };
});

vi.mock('leaflet', () => ({
  map: leaflet.createMap,
  tileLayer: () => leaflet.layer(),
  layerGroup: () => leaflet.layer(),
  circleMarker: () => leaflet.layer(),
  divIcon: () => ({}),
  marker: () => leaflet.layer(),
}));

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

  it('counts only the open places for the results count', () => {
    const page = TestBed.createComponent(HomePage).componentInstance;
    page.allPlaces.set([
      place({ id: 'open', distanceM: 100 }),
      place({ id: 'shut', openNow: false, distanceM: 200 }),
    ]);
    (page as any).applyFilters();

    expect(page.openCount()).toBe(1);
  });

  it('keeps the newest nearby response when an older one lands last', async () => {
    const svc = TestBed.inject(RestaurantService);
    const resolvers: Array<(v: unknown) => void> = [];
    (svc as any).getNearby = () => new Promise(r => resolvers.push(r));

    const page = TestBed.createComponent(HomePage).componentInstance;
    page.center.set({ lat: 1, lng: 1 });
    const first = (page as any).refresh();
    page.center.set({ lat: 2, lng: 2 });
    const second = (page as any).refresh();

    resolvers[1]([place({ id: 'new' })]);
    resolvers[0]([place({ id: 'old' })]);
    await Promise.all([first, second]);

    expect(page.shown().map(p => p.id)).toEqual(['new']);
  });

  it('paints the map before the OS answers the location request', async () => {    // Real bug: a permission promise that never settles left the map blank.
    const loc = TestBed.inject(LocationService);
    (loc as any).getPosition = () => new Promise(() => {});

    const fixture = TestBed.createComponent(HomePage);
    const page = fixture.componentInstance;
    page.mapEl = { nativeElement: fixture.nativeElement.querySelector('#map') };

    await (page as any).start();

    expect(leaflet.createMap).toHaveBeenCalled();
    expect(page.center()).toEqual(DEFAULT_CENTER);
  });

  it('recenters to the known centre before the OS answers', () => {
    const page = TestBed.createComponent(HomePage).componentInstance;
    const setView = vi.fn();
    (page as any).map = { setView, invalidateSize: () => undefined };
    page.center.set({ lat: 13.4146, lng: 121.1795, fallback: true });
    // A device with no GPS never answers, so the tap itself must move the map.
    (page as any).loc = { getPosition: () => new Promise(() => {}) };

    void page.recenter();

    expect(setView).toHaveBeenCalledWith([13.4146, 121.1795], 15);
    expect(page.locating()).toBe(true);
  });
});

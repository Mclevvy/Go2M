import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { SavedPage } from './saved.page';
import { UserDataService } from '../../services/user-data.service';
import { Place } from '../../models/place.model';

const place = (id: string, name: string): Place => ({
  id, name, address: 'Calapan', description: '', tags: ['Burgers'],
  priceLevel: 1, openNow: true, lat: 0, lng: 0, distanceM: 0,
});

const stub = () => ({
  favorites: signal<Place[]>([]),
  recentlyViewed: signal<Place[]>([]),
  searches: signal<string[]>([]),
  error: signal(''),
  ready: signal(true),
  load: () => Promise.resolve(),
  clearSearches: () => Promise.resolve(),
  clearHistory: () => Promise.resolve(),
});

describe('SavedPage', () => {
  const setup = async (data: ReturnType<typeof stub>) => {
    await TestBed.configureTestingModule({
      imports: [SavedPage],
      providers: [provideRouter([]), { provide: UserDataService, useValue: data }],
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

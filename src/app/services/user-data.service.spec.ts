import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { AnalyticsService } from './analytics.service';
import { AuthService } from './auth.service';
import { UserDataService } from './user-data.service';
import { Place } from '../models/place.model';

const analytics = { recordSave: vi.fn().mockResolvedValue(undefined) };

TestBed.configureTestingModule({
  providers: [
    { provide: AuthService, useValue: { user: signal<any>({ uid: 'u1' }), role: signal<'restaurant'>('restaurant') } },
    { provide: AnalyticsService, useValue: analytics },
  ],
});

const data = TestBed.inject(UserDataService);
const place: Place = {
  id: 'r1', name: 'Adobo House', address: '', description: '',
  tags: [], priceLevel: 1, openNow: false, lat: 0, lng: 0, distanceM: 0,
};

describe('owner favorite writes', () => {
  it('leaves firestore and the signals untouched for a restaurant account', async () => {
    await data.toggleFavorite(place);
    await data.toggleDishFavorite({ restaurantId: 'r1', restaurantName: 'Adobo House', itemId: 'm1', name: 'Adobo', photo: '', price: 100 });
    expect(analytics.recordSave).not.toHaveBeenCalled();
    expect(data.favorites()).toEqual([]);
    expect(data.dishFavorites()).toEqual([]);
    expect(data.error()).toBe('');
  });
});

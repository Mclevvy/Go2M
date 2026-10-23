import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TabsPage } from './tabs.page';
import { AuthService } from '../services/auth.service';

const authStub = (role: 'customer' | 'restaurant') => ({
  user: signal({ email: 'owner@example.com' }),
  role: signal(role),
  fullName: signal('Ada'),
  displayName: signal('Ada'),
  initials: signal('A'),
  whenReady: () => Promise.resolve(),
  logout: () => Promise.resolve(),
});

describe('TabsPage', () => {
  const setup = async (role: 'customer' | 'restaurant') => {
    await TestBed.configureTestingModule({
      imports: [TabsPage],
      providers: [provideRouter([]), { provide: AuthService, useValue: authStub(role) }],
    }).compileComponents();
    return TestBed.createComponent(TabsPage);
  };

  it('shows Discover, Saved, Reservations and Account for a customer', async () => {
    const fixture = await setup('customer');
    fixture.detectChanges();
    const tabs = [...fixture.nativeElement.querySelectorAll('ion-tab-button')].map((b: any) => b.getAttribute('tab'));
    expect(tabs).toEqual(['discover', 'saved', 'reservations', 'account']);
    expect(fixture.componentInstance.isRestaurant()).toBe(false);
  });

  it('keeps the tab bar free of sidebar links', async () => {
    const fixture = await setup('restaurant');
    fixture.detectChanges();
    const bar = fixture.nativeElement.querySelector('ion-tab-bar');
    expect(bar.querySelectorAll('a').length).toBe(0);
  });

  it('hides Saved and adds the Manage tab for a restaurant', async () => {
    const fixture = await setup('restaurant');
    fixture.detectChanges();
    const tabs = [...fixture.nativeElement.querySelectorAll('ion-tab-button')].map((b: any) => b.getAttribute('tab'));
    expect(tabs).toEqual(['discover', 'manage', 'reservations', 'account']);
    expect(fixture.componentInstance.isRestaurant()).toBe(true);
  });
});
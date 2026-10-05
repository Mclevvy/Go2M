import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { AuthService } from '../../services/auth.service';
import { AdminPage } from './admin.page';
import { AdminService, AdminStats } from '../../services/admin.service';
import { AdminRestaurant, AdminUser, CategoryRecord, ReportRecord } from '../../models/admin.model';

class AdminStub {
  loading = signal(false);
  error = signal('');
  stats = async (): Promise<AdminStats> => ({
    users: 3, restaurants: 2, pending: 1, reports: 1, reviews: 4, categories: 13,
  });
  listUsers = async (): Promise<AdminUser[]> => [
    { uid: 'u1', email: 'a@b.c', fullName: 'Ann', role: 'customer', disabled: false, createdAt: 2, joined: 'Jan 2' },
  ];
  listRestaurants = async (): Promise<AdminRestaurant[]> => [
    {
      id: 'r1', name: 'Adobo House', address: 'Manila', ownerEmail: 'o@b.c',
      ownerName: '', status: 'pending', verified: false, openNow: true, rating: 4.5,
      ratingCount: 10, itemCount: 6, createdAt: 5,
    },
  ];
  listReports = async (): Promise<ReportRecord[]> => [
    { id: 'p1', placeName: 'Adobo House', reason: 'Closed permanently', details: 'Shut down', reporter: 'u1', createdAt: 9, status: 'open' },
  ];
  listReviews = async () => [];
  listCategories = async (): Promise<CategoryRecord[]> => [
    { id: 'c1', name: 'Fast Food', kind: 'food', order: 0 },
  ];
  seedCategoriesIfEmpty = async () => undefined;
  getConfig = async () => ({ maintenance: false, announcement: '', allowRegistrations: true });
  setUserDisabled = async () => undefined;
  setUserRole = async () => undefined;
  setRestaurantStatus = async () => undefined;
  resolveReport = async () => undefined;
  deleteReview = async () => undefined;
  saveCategory = async () => undefined;
  deleteCategory = async () => undefined;
  saveConfig = async () => undefined;
}

class AuthStub {
  user = signal({ uid: 'admin1', email: 'admin@go2m.app' });
  role = signal<'admin'>('admin');
  fullName = signal('Admin');
  initials = signal('A');
  displayName = signal('Admin');
  logout = async () => undefined;
}

describe('AdminPage', () => {
  let fixture: ComponentFixture<AdminPage>;
  let component: AdminPage;
  let admin: AdminStub;

  beforeEach(async () => {
    admin = new AdminStub();
    await TestBed.configureTestingModule({
      imports: [AdminPage],
      providers: [
        provideRouter([]),
        { provide: AdminService, useValue: admin },
        { provide: AuthService, useValue: new AuthStub() },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AdminPage);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  });

  it('starts on the dashboard with live counts', () => {
    expect(component.section()).toBe('dashboard');
    expect(component.stats()?.users).toBe(3);
    expect(component.stats()?.pending).toBe(1);
  });

  it('lists restaurants with a moderation status', async () => {
    await component.open('restaurants');
    expect(component.restaurants().length).toBe(1);
    expect(component.restaurants()[0].status).toBe('pending');
  });

  it('applies a moderation decision and keeps the row under the All filter', async () => {
    await component.open('restaurants');
    await component.setStatus(component.restaurants()[0], 'approved');
    expect(component.restaurants().length).toBe(1);
    expect(component.restaurants()[0].status).toBe('approved');
    expect(component.note()).toContain('approved');
  });

  it('drops the row once it no longer matches the active status filter', async () => {
    await component.applyStatusFilter('pending');
    await component.setStatus(component.restaurants()[0], 'approved');
    expect(component.restaurants().length).toBe(0);
  });

  it('shows open reports and removes them once resolved', async () => {
    await component.open('reports');
    expect(component.reports().length).toBe(1);
    await component.resolve(component.reports()[0]);
    expect(component.reports().length).toBe(0);
  });

  it('disables a user and keeps the change locally', async () => {
    await component.open('users');
    const user = component.users()[0];
    await component.toggleUser(user, true);
    expect(component.users()[0].disabled).toBe(true);
  });

  it('rejects an empty category name', async () => {
    await component.open('categories');
    await component.addCategory();
    expect(component.problem()).toContain('category name');
  });

  it('lists every admin section in the sidebar', () => {
    expect(component.sections.map(s => s.id)).toEqual([
      'dashboard', 'restaurants', 'users', 'reports', 'reviews', 'categories', 'system',
    ]);
  });
});

import { Routes } from '@angular/router';
import { adminGuard, authGuard, guestGuard, restaurantGuard } from './guards/auth.guards';

export const routes: Routes = [
  {
    path: 'login',
    canActivate: [guestGuard],
    loadComponent: () => import('./pages/auth/auth.page').then(m => m.AuthPage),
  },
  {
    path: 'tabs',
    canActivate: [authGuard],
    loadComponent: () => import('./tabs/tabs.page').then(m => m.TabsPage),
    children: [
      {
        path: 'discover',
        loadComponent: () => import('./home/home.page').then(m => m.HomePage),
      },
      {
        path: 'manage',
        canActivate: [restaurantGuard],
        loadComponent: () => import('./pages/dashboard/dashboard.page').then(m => m.DashboardPage),
      },
      {
        path: 'saved',
        loadComponent: () => import('./pages/saved/saved.page').then(m => m.SavedPage),
      },
      {
        path: 'account',
        loadComponent: () => import('./pages/account/account.page').then(m => m.AccountPage),
      },
      {
        path: 'place/:id',
        canActivate: [authGuard],
        loadComponent: () => import('./pages/place/place.page').then(m => m.PlacePage),
      },
      { path: '', redirectTo: 'discover', pathMatch: 'full' },
    ],
  },
  {
    path: 'preferences',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/preferences/preferences.page').then(m => m.PreferencesPage),
  },
  {
    path: 'reset-password',
    loadComponent: () => import('./pages/reset-password/reset-password.page').then(m => m.ResetPasswordPage),
  },
  {
    path: 'settings',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/settings/settings.page').then(m => m.SettingsPage),
  },
  {
    path: 'notifications',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/notifications/notifications.page').then(m => m.NotificationsPage),
  },
  {
    path: 'decide',
    canActivate: [authGuard],
    loadComponent: () => import('./decide/decide.page').then(m => m.DecidePage),
  },
  {
    path: 'welcome',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/welcome/welcome.page').then(m => m.WelcomePage),
  },
  {
    path: 'admin',
    canActivate: [authGuard, adminGuard],
    loadComponent: () => import('./pages/admin/admin.page').then(m => m.AdminPage),
  },
  {
    path: 'my-reviews',
    canActivate: [authGuard],
    loadComponent: () => import('./pages/my-reviews/my-reviews.page').then(m => m.MyReviewsPage),
  },

  // old links keep working
  { path: 'home', redirectTo: '/tabs/discover', pathMatch: 'full' },
  { path: 'dashboard', redirectTo: '/tabs/manage', pathMatch: 'full' },

  // place/:id moved under tabs so the bottom bar renders on the restaurant page.
  // Notifications already stored in Firestore carry a bare "/place/<id>" link, and
  // shared links do too, so keep this redirect rather than rewriting stored data.
  { path: 'place/:id', redirectTo: '/tabs/place/:id', pathMatch: 'full' },

  { path: '', redirectTo: 'tabs', pathMatch: 'full' },
  { path: '**', redirectTo: 'tabs' },
];
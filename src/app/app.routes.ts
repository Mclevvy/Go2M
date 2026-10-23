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
        // Signed-in only, for both roles: the page renders the customer's bookings
        // or the restaurant's incoming requests from the same collection.
        path: 'reservations',
        canActivate: [authGuard],
        loadComponent: () => import('./pages/reservations/reservations.page').then(m => m.ReservationsPage),
      },
      {
        // Signed-in only, for both roles: one thread per customer+restaurant pair.
        path: 'messages',
        canActivate: [authGuard],
        loadComponent: () => import('./pages/messages/messages.page').then(m => m.MessagesPage),
      },
      {
        // Sibling of 'messages', not a child of it: a nested route needs its own
        // ion-router-outlet in the list page, which would render the thread inside
        // the list page's DOM with the list header still above it. A sibling gets
        // the full page and keeps the Messages tab selected (the tab matches on the
        // URL's first segment after /tabs), the same way place/:id works.
        path: 'messages/:conversationId',
        canActivate: [authGuard],
        loadComponent: () => import('./pages/messages/chat/chat.page').then(m => m.ChatPage),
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
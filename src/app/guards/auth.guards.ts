import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../services/auth.service';

/** Any signed-in user. */
export const authGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.whenReady();
  return auth.user() ? true : router.createUrlTree(['/login']);
};

/** Restaurant accounts only. */
export const restaurantGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.whenReady();
  if (!auth.user()) return router.createUrlTree(['/login']);
  return auth.role() === 'restaurant' ? true : router.createUrlTree(['/tabs/discover']);
};

/** Admin accounts only. Roles are granted out-of-band, never through sign-up. */
export const adminGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.whenReady();
  if (!auth.user()) return router.createUrlTree(['/login']);
  return auth.role() === 'admin' ? true : router.createUrlTree(['/tabs/discover']);
};

/** Login page: skip it if already signed in. */
export const guestGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.whenReady();
  if (!auth.user()) return true;
  // The only "finish setting up" card lives on /login, so a signed-in account
  // whose users/{uid} write never landed must be allowed back to it.
  if (auth.needsProfile()) return true;
  if (auth.role() === 'restaurant') return router.createUrlTree(['/tabs/manage']);
  if (auth.role() === 'admin') return router.createUrlTree(['/admin']);
  return router.createUrlTree(['/tabs/discover']);
};
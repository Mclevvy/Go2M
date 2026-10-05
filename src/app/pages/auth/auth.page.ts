import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import {
  IonContent, IonInput, IonInputPasswordToggle, IonButton, IonIcon, IonSegment, IonSegmentButton,
  IonLabel, IonSpinner,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { restaurantOutline, storefrontOutline } from 'ionicons/icons';
import { AuthService } from '../../services/auth.service';
import { Role } from '../../models/place.model';

type PasswordAutocomplete = 'current-password' | 'new-password';

const ERRORS: Record<string, string> = {
  // Firebase Auth
  'auth/invalid-credential': 'Wrong email or password.',
  'auth/user-not-found': 'No account with that email. Try Sign up.',
  'auth/wrong-password': 'Wrong email or password.',
  'auth/invalid-email': 'That email address looks wrong.',
  'auth/email-already-in-use': 'That email already has an account. Try logging in.',
  'auth/weak-password': 'Password must be at least 6 characters.',
  'auth/missing-password': 'Enter your password.',
  'auth/too-many-requests': 'Too many attempts. Wait a minute and try again.',
  'auth/network-request-failed': 'No internet connection.',
  'auth/unauthorized-domain':
    'This address is not allowed by Firebase. Add it under Authentication → Settings → Authorized domains, then retry.',
  'auth/operation-not-allowed':
    'Email/password sign-in is switched off. Enable it in Firebase console → Authentication → Sign-in method.',
  'auth/internal-error': 'Firebase had an internal error. Try again in a moment.',
  'auth/requires-recent-login': 'Please log in again.',

  // Firestore
  'permission-denied':
    'Firestore rules blocked this write. Make sure the rules you published are live in the Rules tab.',
  unauthenticated: 'Your session expired. Log in again.',
  unavailable: 'Firestore is unreachable. Check your connection.',
  'failed-precondition':
    'Firestore is not ready yet. Create the database in the Firebase console first.',
  not_found: 'Firestore database not found. Create it in the Firebase console.',
  'deadline-exceeded': 'The request timed out. Try again.',

  PROFILE_MISSING: 'Your account profile is missing. Please contact support.',
};

@Component({
  selector: 'app-auth',
  templateUrl: 'auth.page.html',
  styleUrls: ['auth.page.scss'],
  imports: [FormsModule, IonContent, IonInput, IonInputPasswordToggle, IonButton, IonIcon, IonSegment, IonSegmentButton, IonLabel, IonSpinner],
})
export class AuthPage {
  constructor() {
    addIcons({ restaurantOutline, storefrontOutline });
  }

  readonly mode = signal<'login' | 'register'>('login');
  readonly role = signal<Role>('customer');
  readonly name = signal('');
  readonly email = signal('');
  readonly password = signal('');
  readonly error = signal('');
  readonly busy = signal(false);

  readonly auth = inject(AuthService);
  readonly passwordAutocomplete = computed<PasswordAutocomplete>(() =>
    this.mode() === 'login' ? 'current-password' : 'new-password',
  );

  private router = inject(Router);

  setMode(value: string) {
    this.mode.set(value === 'register' ? 'register' : 'login');
    this.error.set('');
  }

  setRole(value: string) {
    this.role.set(value === 'restaurant' ? 'restaurant' : 'customer');
  }

  forgotPassword() {
    void this.router.navigateByUrl('/reset-password');
  }

  /** Fire when Firebase Auth works but users/{uid} is missing. */
  async repairProfile() {
    if (this.busy()) return;
    this.error.set('');
    this.busy.set(true);
    try {
      await this.auth.createProfile(this.name().trim() || this.auth.displayName(), this.role());
      await this.finish();
    } catch (e: any) {
      this.report(e);
    } finally {
      this.busy.set(false);
    }
  }

  async submit() {
    if (this.busy()) return;

    const email = this.email().trim();
    if (!email || !this.password()) {
      this.error.set('Enter your email and password.');
      return;
    }
    if (this.mode() === 'register' && !this.name().trim()) {
      this.error.set('Enter your name.');
      return;
    }

    this.error.set('');
    this.busy.set(true);
    try {
      if (this.mode() === 'register') {
        await this.auth.register(email, this.password(), this.name().trim(), this.role());
      } else {
        await this.auth.login(email, this.password());
      }
      await this.finish();
    } catch (e: any) {
      this.report(e);
    } finally {
      this.busy.set(false);
    }
  }

  /** Navigates on, or shows the repair step if the profile is missing. */
  private async finish() {
    if (this.auth.needsProfile()) return;
    const landing = this.auth.role() === 'restaurant' ? '/tabs/manage' : '/tabs/discover';
    await this.router.navigateByUrl(landing, { replaceUrl: true });
  }

  private report(e: any) {
    console.error('[auth]', e?.code ?? e?.message ?? e, e);
    const known = ERRORS[e?.code] ?? ERRORS[e?.message];
    this.error.set(known ? `${known} (${e?.code ?? e?.message})` : `Something went wrong: ${e?.code ?? e?.message ?? 'unknown error'}`);
  }
}
import { Injectable, computed, inject, signal } from '@angular/core';
import {
  checkActionCode, confirmPasswordReset, createUserWithEmailAndPassword, EmailAuthProvider,
  GoogleAuthProvider, onAuthStateChanged, reauthenticateWithCredential, reload,
  sendPasswordResetEmail, signInWithCredential, signInWithEmailAndPassword, signInWithPopup,
  signOut, updatePassword, updateProfile, User,
} from 'firebase/auth';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import { Capacitor } from '@capacitor/core';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { Role } from '../models/place.model';
import { PushService } from './push.service';

@Injectable({ providedIn: 'root' })
export class AuthService {
  readonly user = signal<User | null>(null);
  readonly role = signal<Role | null>(null);
  readonly fullName = signal('');
  /** True when Firebase Auth knows the account but users/{uid} is missing or unreadable. */
  readonly needsProfile = signal(false);
  /** True when the profile exists but an admin suspended the account. isEnabled() then denies every write. */
  readonly disabled = signal(false);

  readonly displayName = computed(
    () => this.fullName() || this.user()?.displayName || this.user()?.email || 'Guest',
  );
  readonly initials = computed(() => this.displayName().charAt(0).toUpperCase());

  private ready: Promise<void>;

  // PushService injects nothing, so AuthService -> PushService is one-way and
  // cannot cycle (NotificationService -> AuthService -> PushService).
  private push = inject(PushService);

  constructor() {
    this.ready = new Promise<void>(resolve => {
      onAuthStateChanged(auth, async u => {
        this.user.set(u);
        if (!u) {
          this.role.set(null);
          this.fullName.set('');
          this.needsProfile.set(false);
          this.disabled.set(false);
        } else {
          await this.loadProfile(u.uid);
        }
        resolve();
      });
    });
  }

  /** Resolves once Firebase reports the auth state (or after 4s, so guards never hang). */
  whenReady() {
    return Promise.race([
      this.ready,
      new Promise<void>(resolve => setTimeout(resolve, 4000)),
    ]);
  }

  private async loadProfile(uid: string): Promise<Role | null> {
    try {
      const snap = await getDoc(doc(db, 'users', uid));
      const data = snap.data();
      const role = data?.['role'];
      const valid: Role | null =
        role === 'restaurant' || role === 'customer' || role === 'admin' ? role : null;
      if (valid) {
        this.role.set(valid);
        this.fullName.set(data?.['fullName'] ?? '');
        this.needsProfile.set(false);
        this.disabled.set(data?.['disabled'] === true);
      } else {
        // Covers both cases: the doc exists but has no usable role, and the doc
        // is missing entirely. Without the missing-doc branch a signed-in user
        // with no users/{uid} keeps needsProfile=false, sails past the repair
        // guard, and every isEnabled() write fails as permission-denied.
        this.needsProfile.set(true); // missing doc, or doc with no usable role
      }
      // Best-effort device registration on every sign-in: denied stays
      // bell-only for the session, failure warns once inside PushService.
      // Fired without awaiting (it can take up to 15s), so a slow or failing
      // push plugin can never delay or fail sign-in.
      void this.push.register(uid).catch(() => { /* push is optional */ });
      return valid;
    } catch (e) {
      // Offline or rules blocked the read. Keep the user signed in and offer to repair.
      this.needsProfile.set(true);
      this.disabled.set(false);
      console.warn('[auth] could not read users/' + uid, e);
      // Fired without awaiting (it can take up to 15s), so a slow or failing
      // push plugin can never delay or fail sign-in.
      void this.push.register(uid).catch(() => { /* push is optional */ });
      return null;
    }
  }

  async register(email: string, password: string, fullName: string, role: Role) {
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    await this.writeProfile(cred.user.uid, fullName, role, cred.user.email ?? '');
  }

  /** Creates users/{uid}. The rules allow this once per account. */
  async createProfile(fullName: string, role: Role) {
    const uid = this.user()?.uid;
    if (!uid) throw new Error('PROFILE_MISSING');
    await this.writeProfile(uid, fullName, role, this.user()?.email ?? '');
  }

  private async writeProfile(uid: string, fullName: string, role: Role, email: string) {
    try {
      await setDoc(doc(db, 'users', uid), {
        role,
        fullName,
        // Stored so the admin console can find an account by address.
        email,
        createdAt: serverTimestamp(),
      });
      this.role.set(role);
      this.fullName.set(fullName);
      this.needsProfile.set(false);
    } catch (e: any) {
      // The Auth user exists, but its profile does not. Offer to repair instead of dead-ending.
      this.needsProfile.set(true);
      throw e;
    }
  }

  async login(email: string, password: string): Promise<Role | null> {
    const cred = await signInWithEmailAndPassword(auth, email, password);
    return this.loadProfile(cred.user.uid);
  }

  /**
   * Google sign-in. The browser uses the Firebase popup; Android signs in with
   * the native plugin and then exchanges its ID token for a JS-SDK credential,
   * because Firestore rules read the JS session, not the native one.
   */
  async loginWithGoogle(): Promise<Role | null> {
    if (Capacitor.isNativePlatform()) {
      try {
        const result = await FirebaseAuthentication.signInWithGoogle();
        const idToken = result.credential?.idToken;
        if (!idToken) throw Object.assign(new Error('GOOGLE_NO_TOKEN'), { code: 'GOOGLE_NO_TOKEN' });
        const cred = await signInWithCredential(auth, GoogleAuthProvider.credential(idToken));
        return await this.loadProfile(cred.user.uid);
      } catch (e) {
        // A successful native sign-in minus a failed exchange would otherwise
        // leave the previous account live for the next Google tap.
        await FirebaseAuthentication.signOut().catch(() => undefined);
        throw e;
      }
    }
    const cred = await signInWithPopup(auth, new GoogleAuthProvider());
    return this.loadProfile(cred.user.uid);
  }

  /**
   * Fresh Firebase ID token for Worker calls. Null when signed out or the
   * refresh fails — callers skip the push, never the inbox write.
   */
  async getIdToken(): Promise<string | null> {
    try {
      return (await this.user()?.getIdToken()) ?? null;
    } catch {
      return null;
    }
  }

  /** Sends the Firebase reset email. Safe to call when the address does not exist. */
  async sendPasswordReset(email: string) {
    // Without actionCodeSettings the emailed link only works when the Firebase
    // console Action URL was hand-set; otherwise the button silently does nothing.
    await sendPasswordResetEmail(auth, email.trim(), {
      url: `${location.origin}/reset-password`,
      handleCodeInApp: false,
    });
  }

  /**
   * Checks the one-time code from the emailed link and returns the address it
   * belongs to, so the new-password form can be shown only for a valid code.
   */
  async verifyResetCode(oobCode: string): Promise<string> {
    const info = await checkActionCode(auth, oobCode);
    return info.data.email ?? '';
  }

  /** Completes the flow started by the emailed link. */
  async applyPasswordReset(oobCode: string, newPassword: string) {
    await confirmPasswordReset(auth, oobCode, newPassword);
  }

  /** Proves the current password again. Required before sensitive changes. */
  async reauthenticate(current: string) {
    const user = this.user();
    if (!user) throw new Error('You must be signed in.');
    const credential = EmailAuthProvider.credential(user.email!, current);
    await reauthenticateWithCredential(user, credential);
  }

  /** Re-authenticates with the current password, then sets the new one. */
  async changePassword(current: string, next: string) {
    const user = this.user();
    if (!user) throw new Error('You must be signed in to change your password.');
    await this.reauthenticate(current);
    await updatePassword(user, next);
  }

  /**
   * Stores the profile photo on the Firebase Auth user record itself, so it
   * works without a Firestore rules deploy and syncs across devices.
   */
  async updatePhotoURL(url: string) {
    const user = this.user() ?? auth.currentUser;
    if (!user) throw new Error('You must be signed in.');
    await updateProfile(user, { photoURL: url });
    await reload(user);
    this.user.set(auth.currentUser);
  }

  async logout() {
    const uid = this.user()?.uid;
    // Delete this device's push doc BEFORE signOut: users/{uid}/devices is
    // owner-writable, so a signed-out caller can no longer remove it and the
    // previous account's pushes would keep landing on this device.
    // Bounded: an offline delete must never strand the user on a half-signed-out app.
    if (uid) {
      await Promise.race([
        this.push.logout(uid).catch(() => undefined),
        new Promise<void>(resolve => setTimeout(resolve, 2000)),
      ]);
    }
    // Clear the plugin's native session too, or the next Google tap can silently
    // reuse the previous account.
    if (Capacitor.isNativePlatform()) {
      await FirebaseAuthentication.signOut().catch(() => undefined);
    }
    await signOut(auth);
    this.role.set(null);
    this.fullName.set('');
    this.needsProfile.set(false);
    this.disabled.set(false);
  }
}
import { Injectable, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { deleteDoc, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase';

// FCM never registers without google-services.json, and a waiter that never
// settles would hang whoever awaits register().
const REGISTRATION_TIMEOUT_MS = 15_000;

/**
 * Why the app asks for notifications, shown ahead of the Android 13+ system
 * prompt so the ask never lands cold: what you get, and that the inbox bell
 * keeps everything either way.
 */
export const PUSH_PERMISSION_RATIONALE =
  'Get a heads-up for reservations, replies and fresh promos. ' +
  'Everything still lands in your inbox bell if you skip.';

/**
 * FCM device tokens for the current user, stored at users/{uid}/devices/{token}.
 *
 * The bell (users/{uid}/notifications) carries every notification either way, so
 * every method here is best-effort: a failure warns once and never throws.
 */
@Injectable({ providedIn: 'root' })
export class PushService {
  /** Denied this session: the bell carries everything and the prompt never returns. */
  readonly bellOnly = signal(false);

  private token: string | null = null;
  private uid: string | null = null;
  private waiters: ((token: string | null) => void)[] = [];

  constructor() {
    // The plugin reports first registration and token rotation through the same
    // listener, so one listener serves both. The web stub rejects (and some
    // runtimes throw): the bell carries everything there, so never fail loudly.
    try {
      const registered = PushNotifications.addListener('registration', ({ value }) => {
        // FCM re-issues the token on rotation and keeps the old one alive for a
        // while, so the previous doc is deleted here — not left for a prune that
        // only runs when FCM rejects it.
        const prev = this.token;
        const rotated = prev !== null && prev !== value;
        this.token = value;
        this.waiters.splice(0).forEach(resolve => resolve(value));
        if (rotated && prev && this.uid) {
          void this.remove(prev, this.uid);
          void this.refresh(value, this.uid);
        }
      });
      registered.catch(() => {});
    } catch {
      /* Non-native runtime without the plugin: bell-only. */
    }
  }

  /** Prompt once (Android 13+), then store the token the plugin hands over. */
  async register(uid: string): Promise<void> {
    if ((await this.requestPermission()) !== 'granted') return;
    const token = await this.registration();
    if (!token) return;
    this.uid = uid;
    await this.write(token, uid);
  }

  /** FCM issued a new token: rewrite the device doc so pushes follow the device. */
  async refresh(token: string, uid: string): Promise<void> {
    if (this.bellOnly()) return;
    await this.write(token, uid);
  }

  /** Sign out: drop this device's doc so the next account never inherits it. */
  async logout(uid: string): Promise<void> {
    this.bellOnly.set(false);
    const token = this.token;
    this.token = null;
    this.uid = null;
    if (!token) return;
    await this.remove(token, uid);
  }

  /** Delete one device doc; a leftover only costs one failed send, so warn once. */
  private async remove(token: string, uid: string): Promise<void> {
    try {
      await deleteDoc(doc(db, 'users', uid, 'devices', token));
    } catch (e: any) {
      console.warn('[push] could not delete the device doc', e?.code);
    }
  }

  async requestPermission(): Promise<'granted' | 'denied'> {
    // Web has no FCM, and a denial is final for the session: never ask twice.
    if (!Capacitor.isNativePlatform() || this.bellOnly()) return 'denied';
    const { receive } = await PushNotifications.requestPermissions();
    if (receive === 'granted') return 'granted';
    this.bellOnly.set(true);
    console.warn('[push] notifications denied, staying bell-only');
    return 'denied';
  }

  private registration(): Promise<string | null> {
    if (this.token) return Promise.resolve(this.token);
    return new Promise(resolve => {
      this.waiters.push(resolve);
      setTimeout(() => resolve(null), REGISTRATION_TIMEOUT_MS);
    });
  }

  private async write(token: string, uid: string): Promise<void> {
    try {
      await setDoc(doc(db, 'users', uid, 'devices', token), {
        token,
        platform: 'android',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (e: any) {
      // Logged by code only: a Firestore error carries the path, and the path ends
      // in the token.
      console.warn('[push] could not store the device doc', e?.code);
    }
  }
}
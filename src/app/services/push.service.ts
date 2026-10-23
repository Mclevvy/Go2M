import { Injectable, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { deleteDoc, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { hmsGetToken } from './hms-push';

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
 * Push device tokens for the current user, stored at users/{uid}/devices/{token}.
 *
 * FCM is tried first; on Huawei devices without Google Play Services it returns
 * no token, so HMS Push Kit is used as a fallback. The platform field tells the
 * Worker which push API to use per device.
 *
 * The bell (users/{uid}/notifications) carries every notification either way, so
 * every method here is best-effort: a failure warns once and never throws.
 */
type PushPlatform = 'android' | 'huawei';

@Injectable({ providedIn: 'root' })
export class PushService {
  /** Denied this session: the bell carries everything and the prompt never returns. */
  readonly bellOnly = signal(false);

  /** True once this device's token reached Firestore; false while not registered. */
  readonly registered = signal(false);

  /** Why the last register() failed, for the UI: 'permission-denied' | 'no-token'
   *  | 'write-failed' | 'failed'. Null when registration is fine. */
  readonly registerError = signal<string | null>(null);

  private token: string | null = null;
  private platform: PushPlatform | null = null;
  private uid: string | null = null;
  private waiters: ((token: string | null) => void)[] = [];

  constructor() {
    // The plugin reports first registration and token rotation through the same
    // listener, so one listener serves both. The web stub rejects (and some
    // runtimes throw): the bell carries everything there, so never fail loudly.
    try {
      const listener = PushNotifications.addListener('registration', ({ value }) => {
        // FCM re-issues the token on rotation and keeps the old one alive for a
        // while, so the previous doc is deleted here — not left for a prune that
        // only runs when FCM rejects it.
        const prev = this.token;
        const rotated = prev !== null && prev !== value;
        this.token = value;
        this.platform = 'android';
        this.waiters.splice(0).forEach(resolve => resolve(value));
        if (rotated && prev && this.uid) {
          void this.remove(prev, this.uid);
          void this.refresh(value, this.uid);
        }
      });
      listener.catch(() => {});
    } catch {
      /* Non-native runtime without the plugin: bell-only. */
    }
  }

  /** Prompt once (Android 13+), then store the token the plugin hands over.
   *  FCM first; on Huawei (no GMS) fall back to HMS Push Kit. Never throws — the
   *  outcome lands in `registered` / `registerError` / `bellOnly` for the UI. */
  async register(uid: string): Promise<void> {
    this.registerError.set(null);
    try {
      const permission = await this.requestPermission();
      if (permission !== 'granted') {
        this.registered.set(false);
        this.registerError.set('permission-denied');
        return;
      }

      // Tokens are never logged: the value can target the device.
      const fcm = (await this.registration()) ?? this.token;

      // No FCM token within the timeout — on Huawei/GBox builds FCM either never
      // fires or hands over an empty one. Permission is already granted, so HMS
      // is tried straight away, without asking the user again.
      const hms = fcm ? null : await hmsGetToken();

      const token = fcm || hms;
      if (!token) {
        this.registered.set(false);
        this.bellOnly.set(true);
        this.registerError.set('no-token');
        console.warn('[push] register: neither FCM nor HMS produced a token, staying bell-only');
        return;
      }

      this.uid = uid;
      this.token = token;
      this.platform = fcm ? 'android' : 'huawei';
      const stored = await this.write(token, uid);
      this.registered.set(stored);
      if (!stored) this.registerError.set('write-failed');
    } catch (e: any) {
      // requestPermissions can reject on a broken GMS stack; a void'd register()
      // would swallow it, so record it for the UI instead of throwing.
      console.warn('[push] register failed', e?.code ?? e?.message ?? e);
      this.registered.set(false);
      this.registerError.set('failed');
    }
  }

  /** Retry on app resume: clears the session lock and runs register() again.
   *  A token already in hand is kept and reused, so a Firestore write failure
   *  retries at once instead of waiting out a fresh registration timeout. */
  async reregister(uid: string): Promise<void> {
    this.bellOnly.set(false);
    await this.register(uid);
  }

  /** FCM or HMS issued a new token: rewrite the device doc so pushes follow the device. */
  async refresh(token: string, uid: string, plat: PushPlatform = 'android'): Promise<void> {
    if (this.bellOnly()) return;
    this.platform = plat;
    await this.write(token, uid);
  }

  /** Sign out: drop this device's doc so the next account never inherits it. */
  async logout(uid: string): Promise<void> {
    this.bellOnly.set(false);
    this.registered.set(false);
    this.registerError.set(null);
    const token = this.token;
    const plat = this.platform;
    this.token = null;
    this.platform = null;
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
    // Web has no FCM/HMS, and a denial is final for the session: never ask twice.
    if (!Capacitor.isNativePlatform() || this.bellOnly()) return 'denied';
    const { receive } = await PushNotifications.requestPermissions();
    if (receive === 'granted') return 'granted';
    this.bellOnly.set(true);
    console.warn('[push] notifications denied, staying bell-only');
    return 'denied';
  }

  private registration(): Promise<string | null> {
    // '' means the plugin already fired with no token: waiting cannot improve it,
    // so the HMS fallback gets its chance at once.
    if (this.token !== null) return Promise.resolve(this.token || null);
    return new Promise(resolve => {
      this.waiters.push(resolve);
      setTimeout(() => resolve(null), REGISTRATION_TIMEOUT_MS);
    });
  }

  /** Store one device doc. Returns false on failure; never throws. */
  private async write(token: string, uid: string): Promise<boolean> {
    try {
      await setDoc(doc(db, 'users', uid, 'devices', token), {
        token,
        platform: this.platform ?? 'android',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return true;
    } catch (e: any) {
      // Logged by code only: a Firestore error carries the path, and the path ends
      // in the token.
      console.warn('[push] could not store the device doc', e?.code);
      return false;
    }
  }
}

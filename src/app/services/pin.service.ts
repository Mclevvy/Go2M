import { Injectable, computed, signal } from '@angular/core';
import type { User } from 'firebase/auth';

export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 6;
export const PIN_MAX_ATTEMPTS = 5;
export const PIN_LOCKOUT_MS = 30 * 1000;
export const PIN_INACTIVITY_LOCK_MS = 5 * 60 * 1000;
/** Lockout growth stops here so the longest wait is 30s x 32 = 16 minutes. */
const PIN_LOCKOUT_MAX_DOUBLING = 5;

/**
 * Escalating lockout for consecutive failures.
 *
 * A flat lockout is not enough on its own: attempts are only cleared on success,
 * so a fixed window would let an attacker keep guessing once per window forever
 * and walk a 4-6 digit PIN space. Doubling per extra failure makes sustained
 * guessing cost far more than it saves.
 */
export function pinLockoutMs(attempts: number): number {
  if (attempts < PIN_MAX_ATTEMPTS) return 0;
  const doubling = Math.min(attempts - PIN_MAX_ATTEMPTS, PIN_LOCKOUT_MAX_DOUBLING);
  return PIN_LOCKOUT_MS * Math.pow(2, doubling);
}
const PIN_HASH_ITERATIONS = 100_000;
const PIN_RECORD_VERSION = 1;
const PIN_RECORD_PREFIX = 'go2m.pin.';
const ACTIVE_PIN_UID_KEY = 'go2m.pin.activeUid';
const PIN_ATTEMPTS_PREFIX = 'go2m.pin.attempts.';

interface PinAttempts {
  attempts: number;
  lockoutUntil: number;
}

export interface PinRecord {
  version: number;
  salt: string;
  hash: string;
  iterations: number;
  createdAt: string;
}

type PinStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The PIN is a device convenience gate, not a replacement for Firebase Auth. */
export function validatePin(pin: string | null | undefined): string | null {
  if (!pin) return 'Enter a 4 to 6 digit PIN.';
  if (!/^\d+$/.test(pin)) return 'Use digits only.';
  if (pin.length < PIN_MIN_LENGTH || pin.length > PIN_MAX_LENGTH) {
    return 'Use a 4 to 6 digit PIN.';
  }
  return null;
}

export function pinStorageKey(uid: string): string {
  return `${PIN_RECORD_PREFIX}${uid}`;
}

export function readPinRecord(store: PinStorage | null, uid: string): PinRecord | null {
  if (!store || !uid) return null;
  try {
    const raw = store.getItem(pinStorageKey(uid));
    if (!raw) return null;
    const record = JSON.parse(raw) as Partial<PinRecord>;
    const { version, salt, hash, iterations, createdAt } = record;
    if (
      version !== PIN_RECORD_VERSION ||
      typeof salt !== 'string' ||
      typeof hash !== 'string' ||
      typeof iterations !== 'number' ||
      !Number.isInteger(iterations) ||
      iterations <= 0 ||
      typeof createdAt !== 'string'
    ) {
      return null;
    }
    return { version, salt, hash, iterations, createdAt };
  } catch {
    return null;
  }
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(value: string): Uint8Array | null {
  if (!/^[0-9a-fA-F]+$/.test(value) || value.length % 2 !== 0) return null;
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function subtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('PIN_UNAVAILABLE');
  return subtle;
}

async function derivePinHash(pin: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const subtle = subtleCrypto();
  const key = await subtle.importKey(
    'raw',
    new TextEncoder().encode(`go2m-app-pin:${pin}`),
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    key,
    256,
  );
  return new Uint8Array(bits);
}

/** Stores a salted PBKDF2 hash. The raw PIN is never persisted. */
export async function createPinRecord(pin: string): Promise<PinRecord> {
  const problem = validatePin(pin);
  if (problem) throw new Error(problem);
  const salt = new Uint8Array(16);
  globalThis.crypto.getRandomValues(salt);
  const hash = await derivePinHash(pin, salt, PIN_HASH_ITERATIONS);
  return {
    version: PIN_RECORD_VERSION,
    salt: toHex(salt),
    hash: toHex(hash),
    iterations: PIN_HASH_ITERATIONS,
    createdAt: new Date().toISOString(),
  };
}

export async function verifyPinRecord(record: PinRecord, pin: string): Promise<boolean> {
  try {
    const salt = fromHex(record.salt);
    const expected = fromHex(record.hash);
    if (!salt || !expected) return false;
    const actual = await derivePinHash(pin, salt, record.iterations);
    if (actual.length !== expected.length) return false;
    let difference = 0;
    for (let i = 0; i < actual.length; i++) difference |= actual[i] ^ expected[i];
    return difference === 0;
  } catch {
    return false;
  }
}

@Injectable({ providedIn: 'root' })
export class PinService {
  readonly enabled = signal(false);
  readonly locked = signal(false);
  readonly failedAttempts = signal(0);
  readonly lockoutUntil = signal(0);
  readonly remainingAttempts = computed(() =>
    Math.max(0, PIN_MAX_ATTEMPTS - this.failedAttempts()),
  );

  private started = false;
  private currentUid: string | null = null;
  private unlockedSessions = new Set<string>();
  private lastActivity = Date.now();

  constructor() {
    // Cover the first paint when a previous session had PIN protection.
    const store = this.store();
    if (store?.getItem(ACTIVE_PIN_UID_KEY)) {
      this.locked.set(true);
    }
  }

  /** Called once Firebase has resolved the persisted auth state. */
  async initialize(user: User | null): Promise<void> {
    this.started = true;
    await this.refresh(user);
  }

  async refresh(user: User | null): Promise<void> {
    if (!this.started) return;
    const uid = user?.uid ?? null;
    const store = this.store();
    if (!uid) {
      this.currentUid = null;
      this.enabled.set(false);
      this.locked.set(false);
      this.failedAttempts.set(0);
      this.lockoutUntil.set(0);
      this.unlockedSessions.clear();
      try {
        store?.removeItem(ACTIVE_PIN_UID_KEY);
      } catch {
        // A missing storage entry is the safe state.
      }
      return;
    }

    if (this.currentUid !== uid) {
      this.currentUid = uid;
      // Restored rather than reset: an in-memory counter would let a reload
      // hand an attacker a fresh batch of guesses and defeat the lockout.
      const saved = this.readAttempts(uid);
      this.failedAttempts.set(saved.attempts);
      this.lockoutUntil.set(saved.lockoutUntil);
      this.lastActivity = Date.now();
    }
    const record = readPinRecord(store, uid);
    this.enabled.set(!!record);
    if (!record) {
      this.locked.set(false);
      try {
        if (store?.getItem(ACTIVE_PIN_UID_KEY) === uid) store.removeItem(ACTIVE_PIN_UID_KEY);
      } catch {
        // Keep the unlocked safe state.
      }
      return;
    }

    try {
      store?.setItem(ACTIVE_PIN_UID_KEY, uid);
    } catch {
      // PIN state remains enforced in memory for this session.
    }
    this.locked.set(!this.unlockedSessions.has(uid));
  }

  /** Explicit sign-out must clear unlock state but preserve the stored PIN. */
  handleSignedOut(): void {
    this.started = true;
    this.currentUid = null;
    this.enabled.set(false);
    this.locked.set(false);
    this.failedAttempts.set(0);
    this.lockoutUntil.set(0);
    this.unlockedSessions.clear();
    try {
      this.store()?.removeItem(ACTIVE_PIN_UID_KEY);
    } catch {
      // Storage removal is best-effort.
    }
  }

  async setup(uid: string, pin: string): Promise<void> {
    const store = this.store();
    if (!store || !uid) throw new Error('PIN_UNAVAILABLE');
    const record = await createPinRecord(pin);
    store.setItem(pinStorageKey(uid), JSON.stringify(record));
    store.setItem(ACTIVE_PIN_UID_KEY, uid);
    this.currentUid = uid;
    this.enabled.set(true);
    this.locked.set(false);
    this.failedAttempts.set(0);
    this.lockoutUntil.set(0);
    this.writeAttempts(uid, 0, 0);
    this.lastActivity = Date.now();
    this.unlockedSessions.add(uid);
  }

  disable(uid: string): void {
    const store = this.store();
    try {
      store?.removeItem(pinStorageKey(uid));
      if (store?.getItem(ACTIVE_PIN_UID_KEY) === uid) store.removeItem(ACTIVE_PIN_UID_KEY);
    } catch {
      // Removal is best-effort; in-memory state is cleared below.
    }
    this.enabled.set(false);
    this.locked.set(false);
    this.failedAttempts.set(0);
    this.lockoutUntil.set(0);
    this.writeAttempts(uid, 0, 0);
    if (this.currentUid === uid) this.currentUid = null;
    this.unlockedSessions.delete(uid);
  }

  lockoutRemainingMs(now = Date.now()): number {
    return Math.max(0, this.lockoutUntil() - now);
  }

  noteActivity(now = Date.now()): void {
    this.lastActivity = now;
  }

  shouldLockForInactivity(now = Date.now()): boolean {
    return this.enabled() &&
      !!this.currentUid &&
      !this.locked() &&
      now - this.lastActivity >= PIN_INACTIVITY_LOCK_MS;
  }

  lockForBackground(): void {
    if (!this.enabled() || !this.currentUid) return;
    if (this.currentUid) this.unlockedSessions.delete(this.currentUid);
    this.locked.set(true);
  }

  async unlock(pin: string, now = Date.now()): Promise<boolean> {
    const uid = this.currentUid;
    const store = this.store();
    const record = uid ? readPinRecord(store, uid) : null;
    if (!uid || !record) {
      this.enabled.set(false);
      this.locked.set(false);
      return false;
    }
    if (this.lockoutRemainingMs(now) > 0) return false;
    const ok = await verifyPinRecord(record, pin.trim());
    if (ok) {
      this.unlockedSessions.add(uid);
      this.locked.set(false);
      this.failedAttempts.set(0);
      this.lockoutUntil.set(0);
      this.writeAttempts(uid, 0, 0);
      this.lastActivity = now;
      return true;
    }
    const attempts = this.failedAttempts() + 1;
    this.failedAttempts.set(attempts);
    const lockout = pinLockoutMs(attempts);
    const until = lockout > 0 ? now + lockout : this.lockoutUntil();
    if (lockout > 0) this.lockoutUntil.set(until);
    this.writeAttempts(uid, attempts, until);
    return false;
  }

  private store(): Storage | null {
    try {
      return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      return null;
    }
  }

  /** Survives reloads so lockout escalation cannot be bypassed by refreshing. */
  private readAttempts(uid: string): PinAttempts {
    try {
      const raw = this.store()?.getItem(PIN_ATTEMPTS_PREFIX + uid);
      if (!raw) return { attempts: 0, lockoutUntil: 0 };
      const parsed = JSON.parse(raw) as Partial<PinAttempts>;
      return {
        attempts: Number(parsed.attempts) || 0,
        lockoutUntil: Number(parsed.lockoutUntil) || 0,
      };
    } catch {
      return { attempts: 0, lockoutUntil: 0 };
    }
  }

  private writeAttempts(uid: string, attempts: number, lockoutUntil: number) {
    try {
      const store = this.store();
      if (!store) return;
      if (!attempts && !lockoutUntil) {
        store.removeItem(PIN_ATTEMPTS_PREFIX + uid);
        return;
      }
      store.setItem(PIN_ATTEMPTS_PREFIX + uid, JSON.stringify({ attempts, lockoutUntil }));
    } catch {
      // Best effort: the in-memory counter still throttles this session.
    }
  }
}

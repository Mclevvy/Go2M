import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';

// Two sign-in paths, one JS-SDK session: the browser pops up, Android must
// exchange the native plugin's ID token or Firestore rules see no user.
const env = vi.hoisted(() => ({
  native: false,
  popup: vi.fn(),
  credential: vi.fn(),
  signInWithCredential: vi.fn(),
  googleSignIn: vi.fn(),
  nativeSignOut: vi.fn(async () => undefined),
  register: vi.fn(async () => undefined),
}));

vi.mock('firebase/firestore', async importOriginal => {
  // Real SDK underneath so ../firebase.ts initializes a real app/db; only the
  // profile read is replaced.
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    doc: (_db: unknown, ...p: string[]) => p.join('/'),
    getDoc: async () => ({ data: () => ({ role: 'customer', fullName: 'Ada' }) }),
    serverTimestamp: () => 0,
    setDoc: async () => undefined,
  };
});

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => env.native },
}));

// PushService is only injected, never exercised here; keep its plugin off the graph.
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: {} }));

vi.mock('@capacitor-firebase/authentication', () => ({
  FirebaseAuthentication: {
    signInWithGoogle: () => env.googleSignIn(),
    signOut: () => env.nativeSignOut(),
  },
}));

vi.mock('firebase/auth', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/auth')>();
  return {
    ...actual,
    onAuthStateChanged: () => () => undefined,
    signInWithPopup: (...args: unknown[]) => env.popup(...args),
    signInWithCredential: (...args: unknown[]) => env.signInWithCredential(...args),
    GoogleAuthProvider: class {
      static credential(idToken: string) {
        return env.credential(idToken);
      }
    },
  };
});

async function newService() {
  const { PushService } = await import('./push.service');
  const { AuthService } = await import('./auth.service');
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [{ provide: PushService, useValue: { register: env.register, logout: vi.fn() } }],
  });
  return TestBed.runInInjectionContext(() => new AuthService());
}

describe('AuthService.loginWithGoogle', () => {
  beforeEach(() => {
    vi.resetModules();
    env.native = false;
    env.popup.mockReset().mockResolvedValue({ user: { uid: 'google-uid' } });
    env.credential.mockReset().mockImplementation((idToken: string) => ({ providerId: 'google.com', idToken }));
    env.signInWithCredential.mockReset().mockResolvedValue({ user: { uid: 'google-uid' } });
    env.googleSignIn.mockReset().mockResolvedValue({ credential: { idToken: 'native-id-token' } });
    env.nativeSignOut.mockClear();
    env.register.mockClear();
  });

  it('uses the Firebase popup on the web', async () => {
    const service = await newService();

    const role = await service.loginWithGoogle();

    expect(env.popup).toHaveBeenCalledTimes(1);
    expect(env.googleSignIn).not.toHaveBeenCalled();
    expect(role).toBe('customer');
    expect(service.role()).toBe('customer');
    expect(env.register).toHaveBeenCalledWith('google-uid');
  });

  it('exchanges the native Google ID token for a JS SDK session', async () => {
    env.native = true;
    const service = await newService();

    await service.loginWithGoogle();

    expect(env.googleSignIn).toHaveBeenCalledTimes(1);
    expect(env.credential).toHaveBeenCalledWith('native-id-token');
    expect(env.signInWithCredential.mock.calls[0][1]).toEqual({
      providerId: 'google.com',
      idToken: 'native-id-token',
    });
    expect(env.popup).not.toHaveBeenCalled();
  });

  it('fails instead of signing in natively when the ID token is missing', async () => {
    env.native = true;
    env.googleSignIn.mockResolvedValue({ credential: { idToken: null } });
    const service = await newService();

    await expect(service.loginWithGoogle()).rejects.toMatchObject({ code: 'GOOGLE_NO_TOKEN' });
    expect(env.signInWithCredential).not.toHaveBeenCalled();
    expect(env.nativeSignOut).toHaveBeenCalledTimes(1);
  });
});

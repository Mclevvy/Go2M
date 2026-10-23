import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory Firestore in the reservation.service.spec.ts style: paths are strings
// and serverTimestamp() is a moving counter, so "updatedAt moved forward" is provable.
const fs = vi.hoisted(() => ({
  store: new Map<string, any>(),
  clock: 0,
  failWrites: false,
}));

vi.mock('firebase/firestore', async importOriginal => {
  // Real SDK underneath so ../firebase keeps a real db (see account.service.spec.ts).
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    doc: (_db: unknown, ...p: string[]) => p.join('/'),
    serverTimestamp: () => ++fs.clock,
    setDoc: async (path: string, data: any) => {
      if (fs.failWrites) throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
      fs.store.set(path, data);
    },
    deleteDoc: async (path: string) => void fs.store.delete(path),
  };
});

const plugin = vi.hoisted(() => ({
  isNative: true,
  granted: true,
  hms: false,
  hmsToken: '',
  requestPermissions: vi.fn(),
  listeners: {} as Record<string, (arg: any) => void>,
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => plugin.isNative },
  registerPlugin: () => ({
    isAvailable: async () => ({ value: plugin.hms }),
    getToken: async () => ({ token: plugin.hmsToken }),
  }),
}));
vi.mock('@capacitor/push-notifications', () => ({
  PushNotifications: {
    requestPermissions: plugin.requestPermissions,
    addListener: (event: string, cb: (arg: any) => void) => {
      plugin.listeners[event] = cb;
      return Promise.resolve({ remove: vi.fn() });
    },
  },
}));

const TOKEN = 'fcm-token-1';

describe('PushService', () => {
  // `ng test` runs specs non-isolated, so a spec loaded before this one owns the
  // cached @capacitor/* and firebase modules; reset the registry and import per test.
  async function newService() {
    const { PushService } = await import('./push.service');
    return new PushService();
  }

  /** register() resolves only once the plugin hands over a token, so drive it. */
  async function registerWithToken(uid: string, token = TOKEN) {
    const push = await newService();
    const done = push.register(uid);
    plugin.listeners['registration']({ value: token });
    await done;
    return push;
  }

  beforeEach(() => {
    vi.resetModules();
    fs.store.clear();
    fs.clock = 0;
    fs.failWrites = false;
    plugin.isNative = true;
    plugin.granted = true;
    plugin.hms = false;
    plugin.hmsToken = '';
    plugin.listeners = {};
    plugin.requestPermissions.mockReset();
    plugin.requestPermissions.mockImplementation(async () => ({ receive: plugin.granted ? 'granted' : 'denied' }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('writes the device doc with the exact shape when permission is granted', async () => {
    const push = await registerWithToken('u1');

    expect([...fs.store.keys()]).toEqual([`users/u1/devices/${TOKEN}`]);
    expect(fs.store.get(`users/u1/devices/${TOKEN}`)).toEqual({
      token: TOKEN,
      platform: 'android',
      createdAt: 1,
      updatedAt: 2,
    });
    expect(push.bellOnly()).toBe(false);
  });

  it('denied permission writes nothing, sets bellOnly, warns once and never retries', async () => {
    plugin.granted = false;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const push = await newService();

    await push.register('u1');
    // A second login must not re-prompt (no second request) or warn again.
    await push.register('u1');

    expect(fs.store.size).toBe(0);
    expect(push.bellOnly()).toBe(true);
    expect(plugin.requestPermissions).toHaveBeenCalledTimes(1);
    const said = warn.mock.calls.filter(c => String(c[0]).includes('[push]'));
    expect(said.length).toBe(1);
    expect(warn.mock.calls.flat().join(' ')).not.toContain(TOKEN);
  });

  it('refresh rewrites the same doc id with a later updatedAt', async () => {
    const push = await registerWithToken('u1');
    const first = fs.store.get(`users/u1/devices/${TOKEN}`) as any;

    await push.refresh(TOKEN, 'u1');

    expect([...fs.store.keys()]).toEqual([`users/u1/devices/${TOKEN}`]);
    const second = fs.store.get(`users/u1/devices/${TOKEN}`) as any;
    expect(second.updatedAt).toBeGreaterThan(first.updatedAt);
  });

  it('logout deletes the device doc and clears bellOnly', async () => {
    const push = await registerWithToken('u1');
    push.bellOnly.set(true);

    await push.logout('u1');

    expect(fs.store.size).toBe(0);
    expect(push.bellOnly()).toBe(false);
  });

  it('stores a rotated token without a second permission prompt, and drops the old doc', async () => {
    const push = await registerWithToken('u1', 'fcm-token-1');
    const first = fs.store.get('users/u1/devices/fcm-token-1') as any;

    plugin.listeners['registration']({ value: 'fcm-token-2' });
    await vi.waitFor(() => expect(fs.store.has('users/u1/devices/fcm-token-2')).toBe(true));

    expect(plugin.requestPermissions).toHaveBeenCalledTimes(1);
    const rotated = fs.store.get('users/u1/devices/fcm-token-2') as any;
    expect(rotated.token).toBe('fcm-token-2');
    expect(rotated.updatedAt).toBeGreaterThan(first.updatedAt);
    // Rotation deletes the previous doc at once; FCM keeps the old token alive
    // for a while, so waiting for a prune would keep pushing to it.
    expect(fs.store.has('users/u1/devices/fcm-token-1')).toBe(false);
    // Logout wipes the token this device now holds.
    await push.logout('u1');
    expect(fs.store.has('users/u1/devices/fcm-token-2')).toBe(false);
  });

  it('falls back to HMS when FCM never delivers, without a second permission ask', async () => {
    plugin.hms = true;
    plugin.hmsToken = 'hms-token-1';
    const push = await newService();
    vi.useFakeTimers();

    const done = push.register('u1');
    await vi.advanceTimersByTimeAsync(15_000);
    await done;

    expect(fs.store.has('users/u1/devices/hms-token-1')).toBe(true);
    expect((fs.store.get('users/u1/devices/hms-token-1') as any).platform).toBe('huawei');
    expect(push.registered()).toBe(true);
    expect(push.registerError()).toBeNull();
    expect(plugin.requestPermissions).toHaveBeenCalledTimes(1);
  });

  it('reregister retries a failed Firestore write at once and clears the error signal', async () => {
    fs.failWrites = true;
    const push = await registerWithToken('u1');

    expect(push.registered()).toBe(false);
    expect(push.registerError()).toBe('write-failed');
    expect(fs.store.size).toBe(0);

    fs.failWrites = false;
    await push.reregister('u1');

    expect(push.registered()).toBe(true);
    expect(push.registerError()).toBeNull();
    expect(fs.store.has(`users/u1/devices/${TOKEN}`)).toBe(true);
  });

  it('writes nothing and never prompts on the web, where there is no FCM', async () => {
    plugin.isNative = false;

    await (await newService()).register('u1');

    expect(fs.store.size).toBe(0);
    expect(plugin.requestPermissions).not.toHaveBeenCalled();
  });
});
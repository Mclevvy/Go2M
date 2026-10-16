import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Injector } from '@angular/core';

// In-memory Firestore in the reservation.service.spec.ts style: paths are
// strings, doc() with one arg mints an auto id (the notify() call shape), and
// setDoc records its turn so the inbox-before-push order is provable.
const fs = vi.hoisted(() => ({ store: new Map<string, any>(), seq: 0, events: [] as string[], failSet: false }));

// Hybrid Firestore mock: the real SDK underneath (so ../firebase keeps a real
// db instead of caching a fake one that would poison specs using the real
// doc()), with the call shapes notify() uses replaced by string paths.
vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    collection: (_db: unknown, ...p: string[]) => p.join('/'),
    doc: (...p: string[]) => (p.length === 1 ? `${p[0]}/auto-${++fs.seq}` : p.slice(1).join('/')),
    query: (c: string) => c,
    orderBy: () => ({}),
    limit: () => ({}),
    where: () => ({}),
    getDocs: async () => ({ docs: [] }),
    serverTimestamp: () => 1,
    setDoc: async (path: string, data: any) => {
      if (fs.failSet) throw Object.assign(new Error(`write denied at ${path}`), { code: 'permission-denied' });
      fs.events.push('inbox');
      fs.store.set(path, data);
    },
    updateDoc: async () => {},
    deleteDoc: async () => {},
    writeBatch: () => ({ set: () => {}, update: () => {}, delete: () => {}, commit: async () => {} }),
  };
});

// The Worker URL the service reads. The environment object is mutated per
// test and reset afterwards; empty means skip push silently.
const WORKER_URL = 'https://push.example';

const authFake = {
  user: () => ({ uid: 'sender-1' }),
  getIdToken: vi.fn(async () => 'id-token-1'),
};
const pushFake = { bellOnly: vi.fn(() => false) };
const fetchMock = vi.fn();

function inboxDocs(recipient: string): [string, any][] {
  return [...fs.store.entries()].filter(([k]) => k.startsWith(`users/${recipient}/notifications/`));
}

function pushWarns(warn: ReturnType<typeof vi.spyOn>) {
  return warn.mock.calls.filter((c: unknown[]) => String(c[0]).includes('[push]'));
}

// notify() kicks the push POST without awaiting it, so push side-effects land
// after notify() resolves. One macrotask drains every pending microtask.
const flush = () => new Promise<void>(r => setTimeout(r, 0));

describe('NotificationService.push', () => {
  // `ng test` shares the module registry across specs in a worker, so (like
  // push.service.spec.ts) reset it and import the service fresh per test. DI
  // goes through a throwaway Injector.create instead of the global TestBed,
  // so no testing-module state can leak into other files.
  async function newService() {
    const [{ NotificationService }, { AuthService }, { PushService }] = await Promise.all([
      import('./notification.service'),
      import('./auth.service'),
      import('./push.service'),
    ]);
    const injector = Injector.create({
      providers: [
        { provide: NotificationService, useClass: NotificationService },
        { provide: AuthService, useValue: authFake },
        { provide: PushService, useValue: pushFake },
      ],
    });
    return injector.get(NotificationService);
  }

  async function setWorkerUrl(url: string) {
    const mod = await import('../../environments/environment');
    mod.environment.pushWorkerUrl = url;
  }

  beforeEach(async () => {
    vi.resetModules();
    fs.store.clear();
    fs.seq = 0;
    fs.events.length = 0;
    fs.failSet = false;
    authFake.getIdToken.mockReset();
    authFake.getIdToken.mockResolvedValue('id-token-1');
    pushFake.bellOnly.mockReset();
    pushFake.bellOnly.mockReturnValue(false);
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    await setWorkerUrl(WORKER_URL);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('writes the inbox doc even when the Worker POST fails (network / 4xx / 5xx)', async () => {
    const failures = [
      () => Promise.reject(new TypeError('network down')),
      () => Promise.resolve({ ok: false, status: 500 }),
      () => Promise.resolve({ ok: false, status: 400 }),
    ];
    for (const fail of failures) {
      fs.store.clear();
      fs.events.length = 0;
      fetchMock.mockImplementationOnce(fail);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const svc = await newService();

      await svc.notify('u2', 'review', 'Tasty-title-xyz', 'Body-text-xyz', '/tabs/place/r1');
      await flush();

      expect(inboxDocs('u2').length).toBe(1);
      expect(pushWarns(warn).length).toBe(1);
      // One code/status only: never the token, title, body or recipient.
      const logged = warn.mock.calls.flat().join(' ');
      expect(logged).not.toContain('id-token-1');
      expect(logged).not.toContain('Tasty-title-xyz');
      expect(logged).not.toContain('Body-text-xyz');
      warn.mockRestore();
    }
  });

  it('logs only the error code when the inbox write itself fails (never the recipient)', async () => {
    fs.failSet = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await (await newService()).notify('secret-recipient-xyz', 'review', 'T', 'B', '/l');
    await flush();

    expect(inboxDocs('secret-recipient-xyz').length).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled(); // no push without a doc behind it
    const logged = warn.mock.calls.flat().map(a => (typeof a === 'string' ? a : String(a?.message ?? a))).join(' ');
    expect(logged).toContain('permission-denied');
    expect(logged).not.toContain('secret-recipient-xyz');
  });

  it('skips the Worker POST when push is denied (bellOnly) or pushWorkerUrl is empty', async () => {
    pushFake.bellOnly.mockReturnValue(true);
    await (await newService()).notify('u2', 'review', 'T', 'B', '/l');
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(authFake.getIdToken).not.toHaveBeenCalled();
    expect(inboxDocs('u2').length).toBe(1);

    pushFake.bellOnly.mockReturnValue(false);
    await setWorkerUrl('');
    await (await newService()).notify('u3', 'review', 'T', 'B', '/l');
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(inboxDocs('u3').length).toBe(1);
  });

  it('swallows a promo 429: inbox write still succeeds, error logged once', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 429 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await (await newService()).notify('u2', 'promotion', 'Promo-title-xyz', 'Promo-body-xyz', '/tabs/deals');
    await flush();

    expect(inboxDocs('u2').length).toBe(1);
    expect(inboxDocs('u2')[0][1].kind).toBe('promotion');
    expect(pushWarns(warn).length).toBe(1);
  });

  it('POSTs { to, kind, title, body, link } with Authorization: Bearer <id token> after the inbox write', async () => {
    fetchMock.mockImplementation(async () => {
      fs.events.push('push');
      return { ok: true, status: 200 };
    });

    await (await newService()).notify('u2', 'reservation', 'Booked', 'Table for 2', '/tabs/bookings');
    await flush();

    expect(authFake.getIdToken).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, any];
    expect(url).toBe(`${WORKER_URL}/push`);
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer id-token-1',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(init.body)).toEqual({
      to: 'u2',
      kind: 'reservation',
      title: 'Booked',
      body: 'Table for 2',
      link: '/tabs/bookings',
    });
    // Load-bearing order: the Worker 400s without the inbox doc, so the write
    // must land before the POST in every path.
    expect(fs.events).toEqual(['inbox', 'push']);
  });

  it('passes every inbox kind through with no client-side filter', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    const kinds = ['review', 'reply', 'listing', 'promotion', 'system', 'reservation'];
    const svc = await newService();

    for (const kind of kinds) await svc.notify('u2', kind as any, 'T', 'B', '/l');
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(kinds.length);
    const sent = fetchMock.mock.calls.map(c => JSON.parse((c[1] as any).body).kind).sort();
    expect(sent).toEqual([...kinds].sort());
    expect(inboxDocs('u2').length).toBe(kinds.length);
  });
});

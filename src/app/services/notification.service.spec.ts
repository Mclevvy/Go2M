import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Injector } from '@angular/core';

// In-memory Firestore in the reservation.service.spec.ts style: paths are
// strings, doc() with one arg mints an auto id (the notify() call shape), and
// setDoc records its turn so the inbox-before-push order is provable.
const fs = vi.hoisted(() => ({
  store: new Map<string, any>(), seq: 0, events: [] as string[], failSet: false,
  // messageSenderNames()'s read path: what getDocs serves, and any where()
  // clauses it was asked for (the method must filter kind in JS, not in the query).
  docs: [] as { id: string; data: () => any }[], failGet: false, gets: 0, wheres: [] as string[],
}));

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
    where: (field: string, op: string, value: unknown) => {
      fs.wheres.push(`${field} ${op} ${value}`);
      return {};
    },
    getDocs: async () => {
      fs.gets++;
      if (fs.failGet) throw Object.assign(new Error('read denied'), { code: 'permission-denied' });
      return { docs: fs.docs };
    },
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
  user: vi.fn((): { uid: string } | null => ({ uid: 'sender-1' })),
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

describe('NotificationService.push', () => {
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
    authFake.user.mockReset();
    authFake.user.mockReturnValue({ uid: 'sender-1' });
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

describe('NotificationService.messageSenderNames', () => {
  const LINK = '/tabs/messages/customer-1_restaurant-1';
  const LINK2 = '/tabs/messages/customer-2_restaurant-1';

  function notif(id: string, kind: string, title: string, createdAt: number, link?: string) {
    return { id, data: () => ({ kind, title, body: 'b', link, read: true, createdAt }) };
  }

  beforeEach(() => {
    vi.resetModules();
    fs.docs = [];
    fs.failGet = false;
    fs.gets = 0;
    fs.wheres.length = 0;
    authFake.user.mockReset();
    authFake.user.mockReturnValue({ uid: 'sender-1' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('maps each message link to its sender name', async () => {
    fs.docs = [
      notif('n1', 'message', 'New message from Alice', 200, LINK),
      notif('n2', 'message', 'New message from Bob', 100, LINK2),
    ];

    await expect((await newService()).messageSenderNames()).resolves.toEqual({
      [LINK]: 'Alice',
      [LINK2]: 'Bob',
    });
    expect(fs.gets).toBe(1);
    // Exactly one query, never a where(): kind == 'message' + orderBy would need
    // a composite index, so the kind filter lives in JS.
    expect(fs.wheres).toEqual([]);
  });

  it('keeps the newest name when the same link appears twice', async () => {
    // Newest-first order: the first entry seen for a link must win even when the
    // same link shows up again further down the limit.
    fs.docs = [
      notif('n1', 'message', 'New message from New-name', 300, LINK),
      notif('n2', 'message', 'New message from Old-name', 100, LINK),
    ];

    await expect((await newService()).messageSenderNames()).resolves.toEqual({ [LINK]: 'New-name' });
  });

  it('skips other kinds, titles without the prefix and notifications with no link', async () => {
    fs.docs = [
      notif('n1', 'message', 'New message from Alice', 200, LINK),
      // A newer 'review' carrying the prefix must not leak out of the box.
      notif('n2', 'review', 'New message from Mallory', 190, LINK2),
      // Prefix missing: no name is recoverable.
      notif('n3', 'message', 'Booking confirmed', 180, LINK2),
      // No link at all: skipped rather than keyed under undefined.
      { id: 'n4', data: () => ({ kind: 'message', title: 'New message from No-link', body: 'b', read: true, createdAt: 170 }) },
    ];

    await expect((await newService()).messageSenderNames()).resolves.toEqual({ [LINK]: 'Alice' });
  });

  it('returns {} without a query when there is no signed-in user', async () => {
    authFake.user.mockReturnValue(null);
    const svc = await newService();

    await expect(svc.messageSenderNames()).resolves.toEqual({});
    expect(fs.gets).toBe(0);
  });

  it('returns {} and warns with the code when the query is refused', async () => {
    fs.failGet = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect((await newService()).messageSenderNames()).resolves.toEqual({});
    expect(warn).toHaveBeenCalledWith('[notifications] sender names lookup failed', 'permission-denied');
  });
});

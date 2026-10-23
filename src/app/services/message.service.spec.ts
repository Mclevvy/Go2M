import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Injector } from '@angular/core';

// In-memory Firestore in the notification.service.spec.ts style: paths are
// strings, addDoc mints an id from fs.seq, and every write, order and listener
// is kept so the payloads (exactly the rule allowlists) and the listener
// lifecycle are provable without the real SDK.
const fs = vi.hoisted(() => ({
  store: new Map<string, any>(),
  seq: 0,
  updates: [] as [string, any][],
  orders: [] as [string, string][],
  listens: [] as [string, (snap: any) => void][],
  unsubs: 0,
  // One-shot refusal for the next setDoc: seed writes the doc first, standing in
  // for another device winning the race, then the write still fails.
  setFail: null as { code: string; seed?: boolean } | null,
  // Paths getDoc read (proves a no-op read nothing) and a one-shot getDoc refusal.
  gets: [] as string[],
  getFail: null as { code: string } | null,
}));

vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    collection: (_db: unknown, ...p: string[]) => p.join('/'),
    doc: (...p: string[]) => (p.length === 1 ? `${p[0]}/auto-${++fs.seq}` : p.slice(1).join('/')),
    query: (c: string) => c,
    where: () => ({}),
    orderBy: (field: string, dir: string) => { fs.orders.push([field, dir]); return {}; },
    serverTimestamp: () => 1,
    getDoc: async (path: string) => {
      fs.gets.push(path);
      const fail = fs.getFail;
      fs.getFail = null;
      if (fail) throw fail;
      return {
        id: path.split('/').pop(),
        exists: () => fs.store.has(path),
        data: () => fs.store.get(path),
      };
    },
    getDocs: async () => ({ docs: [] }),
    addDoc: async (path: string, data: any) => {
      fs.store.set(`${path}/m${++fs.seq}`, data);
      return { id: `m${fs.seq}` };
    },
    setDoc: async (path: string, data: any) => {
      const fail = fs.setFail;
      fs.setFail = null;
      if (fail?.seed) fs.store.set(path, data);
      if (fail) throw fail;
      fs.store.set(path, data);
    },
    updateDoc: async (path: string, data: any) => { fs.updates.push([path, data]); },
    writeBatch: () => ({
      update: (path: string, data: any) => fs.updates.push([path, data]),
      commit: async () => {},
    }),
    onSnapshot: (q: unknown, next: (snap: any) => void) => {
      fs.listens.push([q as string, next]);
      return () => { fs.unsubs++; };
    },
  };
});

type Uid = { uid: string; displayName?: string | null; email?: string | null; photoURL?: string | null } | null;

/** An avatar URL of the shape the rules accept (our Supabase bucket). */
const PHOTO = 'https://uehhmoxxzdnyorgibwva.supabase.co/storage/v1/object/public/go2m-photos/restaurants/c1/profile/avatar-1.jpg';

const authFake = {
  user: (): Uid => ({ uid: 'c1', displayName: 'Ana' }),
  role: (): string | null => 'customer',
  // displayName() is deliberately NOT the name source any more: its email fallback
  // must stay out of the thread doc (see myName in message.service).
  fullName: () => '',
  displayName: () => 'Ana',
  getIdToken: vi.fn(async (): Promise<string | null> => 'id-token-1'),
};
const notifyFake = { notify: vi.fn(async () => {}) };
const fetchMock = vi.fn();

describe('MessageService', () => {
  // `ng test` shares the module registry across specs in a worker, so (like
  // notification.service.spec.ts) reset it and import the service fresh per
  // test. DI goes through a throwaway Injector.create instead of TestBed.
  async function newService() {
    vi.resetModules();
    const [{ MessageService }, { AuthService }, { NotificationService }] = await Promise.all([
      import('./message.service'),
      import('./auth.service'),
      import('./notification.service'),
    ]);
    const injector = Injector.create({
      providers: [
        { provide: MessageService, useClass: MessageService },
        { provide: AuthService, useValue: authFake },
        { provide: NotificationService, useValue: notifyFake },
      ],
    });
    return injector.get(MessageService);
  }

  // The first import pays the transform of the whole firebase/capacitor chain;
  // warm it here so no test's 5s timeout is spent on module setup.
  beforeAll(async () => { await newService(); });

  beforeEach(() => {
    fs.store.clear();
    fs.seq = 0;
    fs.updates.length = 0;
    fs.orders.length = 0;
    fs.listens.length = 0;
    fs.unsubs = 0;
    fs.setFail = null;
    fs.getFail = null;
    fs.gets.length = 0;
    authFake.user = () => ({ uid: 'c1', displayName: 'Ana' });
    authFake.role = () => 'customer';
    authFake.fullName = () => '';
    authFake.getIdToken.mockReset();
    authFake.getIdToken.mockResolvedValue('id-token-1');
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    notifyFake.notify.mockReset();
    notifyFake.notify.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('getOrCreateConversation', () => {
    it('refuses to open a thread without a signed-in customer', async () => {
      authFake.user = () => null;
      const svc = await newService();
      await expect(svc.getOrCreateConversation('r1')).rejects.toThrow('NOT_SIGNED_IN');
    });

    it('creates the deterministic id with exactly the fields the create rule allows', async () => {
      const svc = await newService();
      expect(await svc.getOrCreateConversation('r1')).toBe('c1_r1');
      expect(fs.store.get('conversations/c1_r1')).toEqual({
        customerId: 'c1',
        restaurantId: 'r1',
        participants: ['c1', 'r1'],
        lastMessage: null,
        lastMessageAt: null,
        updatedAt: 1,
        customerName: 'Ana',
        customerPhoto: '',
      });
    });

    it('denormalises the caller identity, clamping the name to 80 characters', async () => {
      authFake.user = () => ({ uid: 'c1', displayName: `  ${'n'.repeat(90)}  `, photoURL: PHOTO });
      const svc = await newService();
      await svc.getOrCreateConversation('r1');
      const doc = fs.store.get('conversations/c1_r1');
      expect(doc.customerName).toBe('n'.repeat(80));
      expect(doc.customerPhoto).toBe(PHOTO);
    });

    it('drops a photo URL the rules would refuse, so the name still gets written', async () => {
      authFake.user = () => ({ uid: 'c1', displayName: 'Ana', photoURL: 'https://evil.tld/pixel.gif' });
      const svc = await newService();
      await svc.getOrCreateConversation('r1');
      const doc = fs.store.get('conversations/c1_r1');
      expect(doc.customerName).toBe('Ana');
      expect(doc.customerPhoto).toBe('');
    });

    it('keeps the account email out of the shared thread', async () => {
      // Both name sources are empty, so displayName() would have fallen back to the
      // email — and the restaurant account can read this doc.
      authFake.user = () => ({ uid: 'c1', email: 'ana@example.com', displayName: null });
      const svc = await newService();
      await svc.getOrCreateConversation('r1');
      expect(fs.store.get('conversations/c1_r1').customerName).toBe('');
    });

    it('prefers the profile full name over the auth display name', async () => {
      authFake.fullName = () => 'Ana P.';
      const svc = await newService();
      await svc.getOrCreateConversation('r1');
      expect(fs.store.get('conversations/c1_r1').customerName).toBe('Ana P.');
    });

    it('returns an existing thread without rewriting it', async () => {
      fs.store.set('conversations/c1_r1', { sentinel: true });
      const svc = await newService();
      expect(await svc.getOrCreateConversation('r1')).toBe('c1_r1');
      expect(fs.store.get('conversations/c1_r1')).toEqual({ sentinel: true });
    });

    it('surfaces a refused create and leaves no thread behind', async () => {
      fs.setFail = { code: 'permission-denied' };
      const svc = await newService();
      expect(await svc.getOrCreateConversation('r1')).toBe('c1_r1');
      expect(svc.err()).not.toBe('');
      expect(fs.store.has('conversations/c1_r1')).toBe(false);
    });

    it('accepts a lost race where the thread already exists', async () => {
      fs.setFail = { code: 'permission-denied', seed: true };
      const svc = await newService();
      expect(await svc.getOrCreateConversation('r1')).toBe('c1_r1');
      expect(svc.err()).toBe('');
    });
  });

  describe('ensureMyIdentity', () => {
    it('does not read or write when the caller is not the customer', async () => {
      authFake.user = () => ({ uid: 'r1' });
      fs.store.set('conversations/c1_r1', {});
      const svc = await newService();
      await svc.ensureMyIdentity('c1_r1');
      authFake.user = () => null;
      await svc.ensureMyIdentity('c1_r1');
      expect(fs.gets).toEqual([]);
      expect(fs.updates).toEqual([]);
    });

    it('does not write when the stored name and photo already match', async () => {
      authFake.user = () => ({ uid: 'c1', displayName: 'Ana', photoURL: PHOTO });
      fs.store.set('conversations/c1_r1', {
        customerName: 'Ana',
        customerPhoto: PHOTO,
      });
      const svc = await newService();
      await svc.ensureMyIdentity('c1_r1');
      expect(fs.updates).toEqual([]);
    });

    it('writes the name, photo and updatedAt when they are missing', async () => {
      authFake.user = () => ({ uid: 'c1', displayName: 'Ana', photoURL: PHOTO });
      fs.store.set('conversations/c1_r1', { customerId: 'c1' });
      const svc = await newService();
      await svc.ensureMyIdentity('c1_r1');
      expect(fs.updates).toEqual([
        ['conversations/c1_r1', {
          customerName: 'Ana',
          customerPhoto: PHOTO,
          updatedAt: 1,
        }],
      ]);
      expect(svc.err()).toBe('');
    });

    it('does not write when the thread does not exist', async () => {
      const svc = await newService();
      await svc.ensureMyIdentity('c1_r1');
      expect(fs.updates).toEqual([]);
    });

    it('swallows a refused read without surfacing an error', async () => {
      fs.store.set('conversations/c1_r1', { customerId: 'c1' });
      fs.getFail = { code: 'permission-denied' };
      const svc = await newService();
      await svc.ensureMyIdentity('c1_r1');
      expect(fs.updates).toEqual([]);
      expect(svc.err()).toBe('');
    });
  });

  describe('resolveCustomerIdentities', () => {
    const WORKER = 'https://push.example';

    // newService() resets the module registry, so the environment object the
    // service holds is fresh: mutate it after the service exists.
    async function setWorkerUrl(url: string) {
      (await import('../../environments/environment')).environment.pushWorkerUrl = url;
    }

    it('POSTs the ids with the bearer token and keeps only well-shaped entries', async () => {
      const svc = await newService();
      await setWorkerUrl(WORKER);
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        // Untrusted worker output: a non-string photo or name must drop, a key we
        // never asked about must drop, and over-long values are clamped.
        json: async () => ({
          c1_r1: { name: 'Ana', photo: PHOTO },
          c2_r1: { name: 'n'.repeat(90), photo: `https://lh3.googleusercontent.com/${'p'.repeat(900)}` },
          c9_r1: { name: 'Eve', photo: PHOTO },
          bad: { name: 'Bob', photo: 42 },
          worse: { name: null, photo: 'x' },
        }),
      });

      const out = await svc.resolveCustomerIdentities(['c1_r1', 'c2_r1']);

      expect(out).toEqual({
        c1_r1: { name: 'Ana', photo: PHOTO },
        c2_r1: { name: 'n'.repeat(80), photo: `https://lh3.googleusercontent.com/${'p'.repeat(900)}`.slice(0, 800) },
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, any];
      expect(url).toBe(`${WORKER}/identity`);
      expect(init.method).toBe('POST');
      expect(init.headers.Authorization).toBe('Bearer id-token-1');
      expect(JSON.parse(init.body)).toEqual({ ids: ['c1_r1', 'c2_r1'] });
      expect(svc.err()).toBe('');
    });

    it('does nothing without ids', async () => {
      const svc = await newService();
      await setWorkerUrl(WORKER);

      expect(await svc.resolveCustomerIdentities([])).toEqual({});

      expect(fetchMock).not.toHaveBeenCalled();
      expect(authFake.getIdToken).not.toHaveBeenCalled();
    });

    it('skips the Worker when no URL is configured', async () => {
      const svc = await newService();
      await setWorkerUrl('');

      expect(await svc.resolveCustomerIdentities(['c1_r1'])).toEqual({});

      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('caps the batch at the 20 ids the Worker accepts', async () => {
      const svc = await newService();
      await setWorkerUrl(WORKER);
      fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });

      await svc.resolveCustomerIdentities(Array.from({ length: 25 }, (_, i) => `t${i}`));

      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ ids: Array.from({ length: 20 }, (_, i) => `t${i}`) });
    });

    it('returns {} and warns one code when the Worker answers non-OK', async () => {
      const svc = await newService();
      await setWorkerUrl(WORKER);
      fetchMock.mockResolvedValue({ ok: false, status: 503, json: async () => ({ error: 'upstream' }) });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(await svc.resolveCustomerIdentities(['c1_r1'])).toEqual({});

      expect(warn).toHaveBeenCalledTimes(1);
      const logged = warn.mock.calls.flat().join(' ');
      expect(logged).toContain('[messages] identity lookup failed');
      expect(logged).toContain('identity_http_503');
      expect(logged).not.toContain('c1_r1');
      expect(logged).not.toContain('id-token-1');
      expect(svc.err()).toBe('');
    });

    it('returns {} when the request itself rejects (network)', async () => {
      const svc = await newService();
      await setWorkerUrl(WORKER);
      fetchMock.mockRejectedValue(new TypeError('network down'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(await svc.resolveCustomerIdentities(['c1_r1'])).toEqual({});

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls.flat().join(' ')).toContain('unknown');
      expect(svc.err()).toBe('');
    });
  });

  describe('ackReservation', () => {
    const WORKER = 'https://push.example';

    async function setWorkerUrl(url: string) {
      (await import('../../environments/environment')).environment.pushWorkerUrl = url;
    }

    it('POSTs the booking to /reservation-ack with the bearer token', async () => {
      const svc = await newService();
      await setWorkerUrl(WORKER);
      fetchMock.mockResolvedValue({ ok: true, status: 200 });

      await svc.ackReservation('r1', 'c1_1000');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, any];
      expect(url).toBe(`${WORKER}/reservation-ack`);
      expect(init.method).toBe('POST');
      expect(init.headers.Authorization).toBe('Bearer id-token-1');
      expect(JSON.parse(init.body)).toEqual({ restaurantId: 'r1', reservationId: 'c1_1000' });
      expect(svc.err()).toBe('');
    });

    it('skips the Worker without a token', async () => {
      const svc = await newService();
      await setWorkerUrl(WORKER);
      authFake.getIdToken.mockResolvedValue(null);

      await svc.ackReservation('r1', 'c1_1000');

      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('skips the Worker when no URL is configured', async () => {
      const svc = await newService();
      await setWorkerUrl('');

      await svc.ackReservation('r1', 'c1_1000');

      expect(fetchMock).not.toHaveBeenCalled();
      expect(authFake.getIdToken).not.toHaveBeenCalled();
    });

    it('warns one code, throws nothing and leaves err() alone on a 500', async () => {
      const svc = await newService();
      await setWorkerUrl(WORKER);
      fetchMock.mockResolvedValue({ ok: false, status: 500 });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await expect(svc.ackReservation('r1', 'c1_1000')).resolves.toBeUndefined();

      expect(warn).toHaveBeenCalledTimes(1);
      const logged = warn.mock.calls.flat().join(' ');
      expect(logged).toContain('[messages] reservation greeting failed');
      expect(logged).toContain('reservation_ack_http_500');
      expect(logged).not.toContain('c1_1000');
      expect(logged).not.toContain('id-token-1');
      expect(svc.err()).toBe('');
    });
  });

  describe('sendMessage', () => {
    it('refuses empty and whitespace-only text without writing or notifying', async () => {
      const svc = await newService();
      await svc.sendMessage('c1_r1', '   ');
      expect(svc.err()).not.toBe('');
      expect(fs.store.size).toBe(0);
      expect(fs.updates).toEqual([]);
      expect(notifyFake.notify).not.toHaveBeenCalled();
    });

    it('refuses text over 1000 characters without writing', async () => {
      const svc = await newService();
      await svc.sendMessage('c1_r1', 'x'.repeat(1001));
      expect(svc.err()).not.toBe('');
      expect(fs.store.size).toBe(0);
    });

    it('stores the trimmed message, stamps the summary and notifies the restaurant', async () => {
      const svc = await newService();
      await svc.sendMessage('c1_r1', '  Table for two?  ');
      expect(fs.store.get('conversations/c1_r1/messages/m1')).toEqual({
        text: 'Table for two?',
        senderUid: 'c1',
        senderRole: 'customer',
        createdAt: 1,
        read: false,
      });
      expect(fs.updates).toEqual([
        ['conversations/c1_r1', { lastMessage: 'Table for two?', lastMessageAt: 1, updatedAt: 1 }],
      ]);
      expect(notifyFake.notify).toHaveBeenCalledWith(
        'r1', 'message', 'New message from Ana', 'Table for two?', '/tabs/messages/c1_r1',
      );
    });

    it('notifies the customer when the restaurant replies, body capped at 120 characters', async () => {
      authFake.user = () => ({ uid: 'r1' });
      authFake.role = () => 'restaurant';
      const svc = await newService();
      await svc.sendMessage('c1_r1', 'y'.repeat(200));
      expect(fs.store.get('conversations/c1_r1/messages/m1').senderRole).toBe('restaurant');
      const [to, kind, title, body, link] = notifyFake.notify.mock.calls[0] as string[];
      expect(to).toBe('c1');
      expect(kind).toBe('message');
      expect(title).toBe('New message from Ana');
      expect(body.length).toBe(120);
      expect(link).toBe('/tabs/messages/c1_r1');
    });
  });

  describe('loadMessages', () => {
    it('watches one thread ordered by createdAt asc and pushes mapped docs', async () => {
      const svc = await newService();
      await svc.loadMessages('c1_r1');
      expect(fs.listens.length).toBe(1);
      expect(fs.listens[0][0]).toBe('conversations/c1_r1/messages');
      expect(fs.orders).toEqual([['createdAt', 'asc']]);

      fs.listens[0][1]({
        docs: [{
          id: 'm1',
          data: () => ({ text: 'hi', senderUid: 'r1', senderRole: 'restaurant', read: false }),
        }],
      });
      expect(svc.messages()).toEqual([
        { id: 'm1', text: 'hi', senderUid: 'r1', senderRole: 'restaurant', read: false },
      ]);
    });

    it('replaces the previous listener instead of stacking two', async () => {
      const svc = await newService();
      await svc.loadMessages('c1_r1');
      await svc.loadMessages('c1_r2');
      expect(fs.unsubs).toBe(1);
      svc.unsubscribeMessages();
      expect(fs.unsubs).toBe(2);
    });
  });

  describe('getConversation', () => {
    it('returns the thread with its denormalised customer identity', async () => {
      fs.store.set('conversations/c1_r1', {
        customerId: 'c1',
        customerName: 'Ana',
        customerPhoto: '',
      });
      const svc = await newService();
      expect(await svc.getConversation('c1_r1')).toEqual({
        id: 'c1_r1',
        customerId: 'c1',
        customerName: 'Ana',
        customerPhoto: '',
      });
    });

    it('returns null when the read is refused', async () => {
      fs.getFail = { code: 'permission-denied' };
      const svc = await newService();
      expect(await svc.getConversation('c1_r1')).toBeNull();
    });
  });

  describe('markRead', () => {
    it("flips read only on the other side's unread messages", async () => {
      const svc = await newService();
      svc.messages.set([
        { id: 'm1', text: 'hi', senderUid: 'r1', senderRole: 'restaurant' as const, createdAt: 1, read: false },
        { id: 'm2', text: 'mine', senderUid: 'c1', senderRole: 'customer' as const, createdAt: 2, read: false },
        { id: 'm3', text: 'seen', senderUid: 'r1', senderRole: 'restaurant' as const, createdAt: 3, read: true },
      ]);
      await svc.markRead('c1_r1');
      expect(fs.updates).toEqual([['conversations/c1_r1/messages/m1', { read: true }]]);
      expect(svc.messages().map(m => m.read)).toEqual([true, false, true]);
    });
  });
});

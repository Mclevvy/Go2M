import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import worker, { type Env } from './index';

/**
 * Fixtures only — no live Google. The ID token is signed with a keypair minted
 * in-process and the JWKS is served by the fetch stub, so the verifier is
 * exercised end to end (signature, iss/aud, exp) without a network.
 */
const PROJECT = 'go2m-71c83';
const UID = 'recipient-uid-1';
const TOKEN = 'fixture-device-token-DO-NOT-LOG';
const TITLE = 'Your table for Friday is booked';
const BODY = 'We kept the window seat you asked for.';
const LINK = '/reservations/r-7';
const ACCESS = 'fixture-service-account-access-token';

const KINDS = ['review', 'reply', 'listing', 'promotion', 'system', 'reservation'];

const RSASSA = { name: 'RSASSA-PKCS1-v1_5' } as const;
const GEN = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) } as const;

let idKey: CryptoKey;
let jwk: JsonWebKey & { kid: string };
let serviceAccount: string;
let tokenPromise: Promise<string> | undefined;

const b64u = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

beforeAll(async () => {
  const id = await crypto.subtle.generateKey(GEN, true, ['sign', 'verify']);
  idKey = id.privateKey;
  jwk = { ...(await crypto.subtle.exportKey('jwk', id.publicKey)), kid: 'fixture-kid', alg: 'RS256', use: 'sig' };

  const sa = await crypto.subtle.generateKey(GEN, true, ['sign', 'verify']);
  const pkcs8 = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('pkcs8', sa.privateKey))));
  serviceAccount = JSON.stringify({
    type: 'service_account',
    project_id: PROJECT,
    client_email: `push@${PROJECT}.iam.gserviceaccount.com`,
    private_key: `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`,
  });
});

const validToken = () => (tokenPromise ??= sign({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: 'caller-1', exp: Math.floor(Date.now() / 1000) + 3600 }));

async function sign(claims: Record<string, unknown>, key: CryptoKey = idKey, kid = 'fixture-kid') {
  const enc = new TextEncoder();
  const head = b64u(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })));
  const body = b64u(enc.encode(JSON.stringify(claims)));
  const sig = b64u(new Uint8Array(await crypto.subtle.sign({ ...RSASSA, hash: 'SHA-256' }, key, enc.encode(`${head}.${body}`))));
  return `${head}.${body}.${sig}`;
}

class FakeKV {
  readonly store = new Map<string, string>();
  readonly ttl = new Map<string, number | undefined>();
  async get(key: string) {
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string, options?: { expirationTtl?: number }) {
    this.store.set(key, value);
    this.ttl.set(key, options?.expirationTtl);
  }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

/** Fixture inbox contents: 'empty', or a doc overriding only what differs from the request. */
type Inbox = 'empty' | { kind?: string; link?: string; read?: boolean; createdAt?: string };

/** Routes the upstream calls the Worker makes; records what it asked for. */
function install(options: { devices?: { id: string; token: string }[]; listStatus?: number; deleteStatus?: number; inboxStatus?: number; inbox?: Inbox; send?: (token: string) => { status: number; body: any } } = {}) {
  const deleted: string[] = [];
  const messages: { token: string; title: string; body: string; data: any }[] = [];
  const tokenHeaders: (string | undefined)[] = [];
  let jwksFetches = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: any, init: any = {}) => {
      const url = String(input?.url ?? input);
      const method = init?.method ?? 'GET';
      if (url.startsWith('https://www.googleapis.com/service_accounts/v1/jwk')) {
        jwksFetches++;
        return json(200, { keys: [jwk] });
      }
      if (url.startsWith('https://oauth2.googleapis.com/token')) return json(200, { access_token: ACCESS, expires_in: 3600 });
      if (url.startsWith('https://firestore.googleapis.com')) {
        tokenHeaders.push(init?.headers?.Authorization);
        if (url.endsWith(':runQuery')) {
          if (options.inboxStatus && options.inboxStatus !== 200) return json(options.inboxStatus, { error: { status: 'UNAVAILABLE' } });
          return inboxStream(JSON.parse(init.body).structuredQuery, options.inbox);
        }
        if (method === 'DELETE') {
          deleted.push(url);
          return json(options.deleteStatus ?? 200, {});
        }
        if (options.listStatus && options.listStatus !== 200) return json(options.listStatus, { error: { status: 'PERMISSION_DENIED' } });
        return json(200, {
          documents: (options.devices ?? [{ id: TOKEN, token: TOKEN }]).map(d => ({
            name: `projects/${PROJECT}/databases/(default)/documents/users/${UID}/devices/${d.id}`,
            fields: { token: { stringValue: d.token }, platform: { stringValue: 'android' } },
          })),
        });
      }
      if (url.startsWith('https://fcm.googleapis.com')) {
        const message = JSON.parse(init.body).message;
        tokenHeaders.push(init?.headers?.Authorization);
        messages.push(message);
        const r = options.send?.(message.token) ?? { status: 200, body: { name: `projects/${PROJECT}/messages/1` } };
        return json(r.status, r.body);
      }
      throw new Error(`unexpected fetch ${method} ${url}`);
    }),
  );
  return { deleted, messages, tokenHeaders, jwksFetches: () => jwksFetches };
}

/**
 * Applies the filters the Worker actually sent to a fixture inbox and answers in
 * runQuery's real framing: RunQueryResponse objects back to back, no enclosing
 * array, each document followed by a summary row.
 */
function inboxStream(query: any, fixture: Inbox = {}) {
  if (fixture === 'empty') return new Response('', { status: 200 });
  const filters = query.where.compositeFilter.filters.map(
    (f: any) => [f.fieldFilter.field.fieldPath, f.fieldFilter.op, Object.values(f.fieldFilter.value)[0]] as const,
  );
  // Default: notify() wrote this exact event to the inbox first, same strings.
  const want: Record<string, any> = { kind: inflight.kind, link: inflight.link, read: false, createdAt: new Date().toISOString(), ...fixture };
  const matches = ([path, op, value]: typeof filters[number]) =>
    op === 'GREATER_THAN_OR_EQUAL' ? Date.parse(want[path]) >= Date.parse(value) : want[path] === value;
  const doc: Record<string, any> = { ...want, title: 'a } brace " and a \\ quote' };
  const document = filters.every(matches)
    ? {
        name: `projects/${PROJECT}/databases/(default)/documents/users/${UID}/notifications/n1`,
        fields: Object.fromEntries(Object.entries(doc).map(([k, v]) => [k, typeof v === 'boolean' ? { booleanValue: v } : { stringValue: v }])),
      }
    : undefined;
  const summary = JSON.stringify({ readTime: '2026-10-16T00:00:00Z' });
  return new Response(document ? JSON.stringify({ document, readTime: '2026-10-16T00:00:00Z' }) + summary : summary, { status: 200 });
}

function env(over: Partial<Env> = {}): Env {
  return { PUSH_KV: new FakeKV(), FCM_PROJECT_ID: PROJECT, FCM_SERVICE_ACCOUNT_JSON: serviceAccount, ...over };
}

/** The payload currently in flight, so the Firestore stubs can mimic the app's prior inbox write. */
let inflight: any = {};

async function post(body: unknown, over: Partial<Env> = {}, auth: string | null = null) {
  inflight = (body ?? {}) as any;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (auth === null) headers.Authorization = `Bearer ${await validToken()}`;
  else if (auth) headers.Authorization = auth;
  return worker.fetch(new Request('https://push.example/push', { method: 'POST', headers, body: JSON.stringify(body) }), env(over));
}

const push = { to: UID, kind: 'review', title: TITLE, body: BODY, link: LINK };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('POST /push', () => {
  it('rejects any kind outside the 6 allowlist with 400; all six pass the filter', async () => {
    install();
    for (const kind of KINDS) {
      const res = await post({ ...push, kind });
      expect(res.status, `kind ${kind}`).toBe(200);
    }
    for (const kind of ['promo', 'Review', 'review ', 'reservations', 'booking', 'report', '', 42, null, { kind: 'review' }]) {
      const res = await post({ ...push, kind });
      expect(res.status, `kind ${JSON.stringify(kind)}`).toBe(400);
      expect(await res.json()).toEqual({ error: 'bad_payload' });
    }
  });

  it('caps the recipient at 20/hr and promotion at 5/hr in the same bucket (429 when exceeded)', async () => {
    const kv = new FakeKV();
    install();
    for (let i = 0; i < 20; i++) expect((await post(push, { PUSH_KV: kv })).status, `push ${i + 1}`).toBe(200);
    const over = await post(push, { PUSH_KV: kv });
    expect(over.status).toBe(429);
    expect(await over.json()).toEqual({ error: 'rate_limited' });
    expect(kv.store.get(`push:${UID}`)).toBe('20'); // 429 did not consume quota
    expect(kv.ttl.get(`push:${UID}`)).toBe(3600);
    // The caller's budget is spent before the recipient's is read, so a request
    // that trips the recipient cap still costs the caller one slot (a spammer
    // burns their own 200/hr faster, which is the point). Same shape as the
    // promotion bucket, which has always been read first.
    expect(kv.store.get('push:from:caller-1')).toBe('21');

    const promoKv = new FakeKV();
    for (let i = 0; i < 5; i++) expect((await post({ ...push, kind: 'promotion' }, { PUSH_KV: promoKv })).status).toBe(200);
    expect((await post({ ...push, kind: 'promotion' }, { PUSH_KV: promoKv })).status).toBe(429);
    expect(promoKv.store.get(`push:${UID}:promotion`)).toBe('5');
    expect(promoKv.store.get(`push:${UID}`)).toBe('5'); // promo spends both buckets
    expect((await post({ ...push, kind: 'system' }, { PUSH_KV: promoKv })).status).toBe(200);
  });

  it('caps the caller at 200/hr across recipients, and checks that before the recipient cap', async () => {
    const kv = new FakeKV();
    kv.store.set('push:from:caller-1', '200'); // as if the caller had spent its hour
    install();

    const res = await post({ ...push, to: 'someone-else' }, { PUSH_KV: kv });

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'rate_limited' });
    // The recipient's own cap is untouched: the caller budget runs out first.
    expect(kv.store.has('push:someone-else')).toBe(false);
  });

  it('refetches the JWKS once the cached key set is older than an hour', async () => {
    // The JWKS cache is module state, so this test drives its own instance —
    // a fresh import starts with an empty cache the way a cold isolate does.
    vi.resetModules();
    const { default: fresh } = await import('./index');
    const { jwksFetches } = install();
    inflight = push;
    const token = await sign({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: 'caller-1', exp: Math.floor(Date.now() / 1000) + 10 * 3600 });
    const call = () => fresh.fetch(new Request('https://push.example/push', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(push) }), env());

    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    expect(jwksFetches(), 'served from the cache inside the hour').toBe(1);

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 2 * 3600_000);
    expect((await call()).status).toBe(200);
    expect(jwksFetches(), 'refetched once the cached key set aged out').toBe(2);
  });

  it('accepts a fixture ID token with iss/aud = go2m-71c83 and valid exp (200 path)', async () => {
    const { messages, tokenHeaders } = install();
    const res = await post(push);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: 1, pruned: 0 });
    // FCM payload Task 3 relies on, sent with the service-account OAuth token.
    expect(messages).toEqual([{ token: TOKEN, notification: { title: TITLE, body: BODY }, data: { kind: 'review', link: LINK }, android: { priority: 'high' } }]);
    expect(tokenHeaders).toContain(`Bearer ${ACCESS}`);
  });

  it('rejects a wrong-project aud or a missing token with 401', async () => {
    const { messages, deleted } = install();
    const cases: [string, string | null][] = [
      ['wrong project aud', await sign({ iss: 'https://securetoken.google.com/other-project', aud: 'other-project', exp: Math.floor(Date.now() / 1000) + 3600 })],
      ['right aud, foreign issuer', await sign({ iss: 'https://evil.example', aud: PROJECT, exp: Math.floor(Date.now() / 1000) + 3600 })],
      ['expired', await sign({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, exp: Math.floor(Date.now() / 1000) - 10 })],
      ['unknown kid', await sign({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, exp: Math.floor(Date.now() / 1000) + 3600 }, idKey, 'rotated-kid')],
      ['tampered signature', (await validToken()).slice(0, -4) + 'AAAA'],
      ['malformed', 'not-a-jwt'],
      ['wrong scheme', 'Basic dXNlcjpwYXNz'],
      ['missing header', ''],
      ['no sub claim', await sign({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, exp: Math.floor(Date.now() / 1000) + 3600 })],
    ];
    for (const [label, token] of cases) {
      const res = await post(push, {}, token === '' ? '' : `Bearer ${token}`);
      expect(res.status, label).toBe(401);
      expect(await res.json(), label).toEqual({ error: 'unauthorized' });
    }
    expect(messages).toEqual([]); // 401 never reaches FCM or Firestore
    expect(deleted).toEqual([]);
  });

  it('maps FCM UNREGISTERED / NOT_FOUND to a device-doc DELETE; other errors do not delete', async () => {
    const dead = async (status: string, code = status) => {
      install({ send: () => ({ status: 404, body: { error: { status, details: [{ errorCode: code }] } } }) });
      const res = await post(push);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ sent: 0, pruned: 1 });
    };
    await dead('UNREGISTERED');
    await dead('NOT_FOUND');
    // Legacy shape: generic status, dead-token code in the detail.
    await dead('INVALID_ARGUMENT', 'REGISTRATION_TOKEN_NOT_REGISTERED');

    for (const [status, code] of [
      ['INVALID_ARGUMENT', 'INVALID_ARGUMENT'],
      ['SENDER_ID_MISMATCH', 'SENDER_ID_MISMATCH'],
      ['QUOTA_EXCEEDED', 'QUOTA_EXCEEDED'],
      ['INTERNAL', 'INTERNAL'],
    ]) {
      const { deleted } = install({ send: () => ({ status: 404, body: { error: { status, details: [{ errorCode: code }] } } }) });
      const res = await post(push);
      expect(await res.json(), code).toEqual({ sent: 0, pruned: 0 });
      expect(deleted, code).toEqual([]);
    }

    // Mixed batch: the live device is delivered, the dead one is pruned.
    const mixed = install({
      devices: [{ id: 'live-token', token: 'live-token' }, { id: 'dead-token', token: 'dead-token' }],
      send: token => (token === 'dead-token' ? { status: 404, body: { error: { status: 'UNREGISTERED' } } } : { status: 200, body: {} }),
    });
    const res = await post(push);
    expect(await res.json()).toEqual({ sent: 1, pruned: 1 });
    expect(mixed.deleted).toHaveLength(1);
    expect(mixed.deleted[0]).toContain(`/users/${UID}/devices/dead-token`);

    // A prune that Firestore rejects is not reported as pruned.
    install({ deleteStatus: 500, send: () => ({ status: 404, body: { error: { status: 'UNREGISTERED' } } }) });
    expect(await (await post(push)).json()).toEqual({ sent: 0, pruned: 0 });
  });

  it('never logs tokens, bodies, or the recipient payload (e.code / status only)', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(m => vi.spyOn(console, m).mockImplementation(() => {}));
    const dump = () =>
      spies
        .flatMap(s => s.mock.calls.flat())
        .map(arg => (typeof arg === 'string' ? arg : JSON.stringify(arg)))
        .join(' | ');

    install();
    await post(push); // success path
    expect(dump(), 'success path').not.toContain(TOKEN);

    install({ send: () => ({ status: 404, body: { error: { status: 'INVALID_ARGUMENT', message: `Invalid registration token ${TOKEN}`, details: [{ errorCode: 'INVALID_ARGUMENT' }] } } }) });
    await post(push); // FCM echoes the token in its message — must not be logged

    install({ listStatus: 500 });
    await post(push); // upstream failure

    await post({ ...push, title: 'x'.repeat(121) }); // rejected payload
    await post(push, { FCM_SERVICE_ACCOUNT_JSON: '' }); // misconfigured worker
    await post(push, { FCM_SERVICE_ACCOUNT_JSON: 'not-json' }); // malformed secret

    expect(dump()).toContain('INVALID_ARGUMENT'); // failures do log their code/status
    expect(dump()).toContain('devices_http_500');
    expect(dump()).not.toContain(TOKEN);
    expect(dump()).not.toContain(TITLE);
    expect(dump()).not.toContain(BODY);
    expect(dump()).not.toContain(UID);
    expect(dump()).not.toContain('not-json'); // a malformed secret must not echo itself
  });
});

describe('POST /push inbox binding', () => {
  it('sends when a matching UNREAD inbox doc exists for the recipient', async () => {
    const { messages } = install();
    const kv = new FakeKV();
    const res = await post(push, { PUSH_KV: kv });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: 1, pruned: 0 });
    expect(messages).toHaveLength(1);
    expect(kv.store.get(`push:${UID}`)).toBe('1'); // a real event spends quota
  });

  it('400s and spends nothing when no inbox doc matches (no send, no quota burn)', async () => {
    const kv = new FakeKV();
    const { messages, deleted } = install({ inbox: 'empty' });
    const res = await post(push, { PUSH_KV: kv });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'bad_payload' });
    expect(messages).toEqual([]);
    expect(deleted).toEqual([]);
    expect(kv.store.size).toBe(0);
  });

  it('400s on a kind, link or read mismatch', async () => {
    for (const fixture of [{ kind: 'system' }, { link: '/somewhere/else' }, { read: true }] as Inbox[]) {
      const kv = new FakeKV();
      const { messages } = install({ inbox: fixture });
      const res = await post(push, { PUSH_KV: kv });
      expect(res.status, JSON.stringify(fixture)).toBe(400);
      expect(await res.json()).toEqual({ error: 'bad_payload' });
      expect(messages, JSON.stringify(fixture)).toEqual([]);
      expect(kv.store.size, JSON.stringify(fixture)).toBe(0);
    }
  });

  it('400s on an inbox doc older than the 15-minute window (a stale event cannot be re-announced)', async () => {
    const kv = new FakeKV();
    const { messages } = install({ inbox: { createdAt: new Date(Date.now() - 16 * 60_000).toISOString() } });

    const res = await post(push, { PUSH_KV: kv });

    expect(res.status).toBe(400);
    expect(messages).toEqual([]);
    expect(kv.store.size).toBe(0);
  });

  it('500s (never 400s) when the inbox check itself fails', async () => {
    const kv = new FakeKV();
    const { messages } = install({ inboxStatus: 503 });
    const res = await post(push, { PUSH_KV: kv });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'upstream' });
    expect(messages).toEqual([]);
    expect(kv.store.size).toBe(0);
  });

  it('checks the inbox before the caps: a rejected event cannot exhaust the quota', async () => {
    const kv = new FakeKV();
    install({ inbox: 'empty' });
    for (let i = 0; i < 40; i++) expect((await post(push, { PUSH_KV: kv })).status).toBe(400);
    expect(kv.store.size).toBe(0);
    // The same quota still has all 20 slots for a real event.
    install();
    expect((await post(push, { PUSH_KV: kv })).status).toBe(200);
  });
});

describe('POST /push payload limits', () => {
  it('accepts the documented maxima and 400s past them', async () => {
    install();
    expect((await post({ ...push, title: 'x'.repeat(120), body: 'y'.repeat(400), link: '/'.repeat(200) })).status).toBe(200);
    expect((await post({ ...push, title: 'x'.repeat(121) })).status).toBe(400);
    expect((await post({ ...push, body: 'y'.repeat(401) })).status).toBe(400);
    expect((await post({ ...push, link: '/'.repeat(201) })).status).toBe(400);
  });

  it('400s a payload that is not an object or is missing/oversized on `to`', async () => {
    install();
    for (const body of [null, 'text', { ...push, to: '' }, { ...push, to: 42 }, { ...push, to: 'u'.repeat(129) }, { ...push, title: 5 }, { ...push, link: null }]) {
      expect((await post(body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('400s a `to` outside the Firebase uid charset (it names a document and a KV key)', async () => {
    install();
    for (const to of ['a/b', '../other-user', 'users/x/devices/y', 'a b', 'a.b', 'u@x', 'a?b=1', 'a%2Fb', 'üid']) {
      expect((await post({ ...push, to })).status, to).toBe(400);
    }
    expect((await post({ ...push, to: 'aA0_-zZ' })).status).toBe(200);
  });

  it('404s anything that is not POST /push', async () => {
    install();
    const e = env();
    for (const request of [
      new Request('https://push.example/push', { method: 'GET' }),
      new Request('https://push.example/', { method: 'POST', body: '{}' }),
      new Request('https://push.example/push/extra', { method: 'POST', body: '{}' }),
    ]) {
      const res = await worker.fetch(request, e);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'not_found' });
    }
  });

  it('500s (not 200s) when the service account cannot be loaded, and 500s when secrets are missing', async () => {
    install({ listStatus: 500 });
    expect((await post(push)).status).toBe(500);

    install();
    expect((await post(push, { FCM_SERVICE_ACCOUNT_JSON: '' })).status).toBe(500);
    expect((await post(push, { FCM_SERVICE_ACCOUNT_JSON: 'not-json' })).status).toBe(500);
    // A missing project id is only knowable after auth, because it IS the token
    // audience — that call can only ever be a 401, never a 500.
    expect((await post(push, { FCM_PROJECT_ID: '' })).status).toBe(401);
  });

  it('refuses a recipient with a full 300-doc device page instead of sending to a partial list', async () => {
    const { messages } = install({ devices: Array.from({ length: 300 }, (_, i) => ({ id: `t${i}`, token: `t${i}` })) });

    const res = await post(push);

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'upstream' });
    expect(messages).toEqual([]); // no device got a partial fan-out
  });

  it('delivers to every device doc of the recipient', async () => {
    const { messages } = install({ devices: [{ id: 'a', token: 'token-a' }, { id: 'b', token: 'token-b' }] });
    const res = await post(push);
    expect(await res.json()).toEqual({ sent: 2, pruned: 0 });
    expect(messages.map(m => m.token)).toEqual(['token-a', 'token-b']);
  });
});

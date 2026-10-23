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
/** The updateTime every fixture thread doc reports; the PATCH carries it as precondition. */
const UPDATE_TIME = '2026-10-16T00:00:00Z';

const KINDS = ['review', 'reply', 'listing', 'promotion', 'system', 'reservation', 'message'];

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

/**
 * Fixtures for POST /identity: thread docs keyed by conversation id, the
 * users/{uid} fullName per customer, and the Auth record's photoUrl per
 * customer. A number stands for the http status of a refused read; an absent
 * thread is a 404, an absent name an empty doc, an absent auth entry no photo.
 */
type IdentityFixtures = {
  threads?: Record<string, Record<string, string> | number>;
  names?: Record<string, string | number>;
  auth?: Record<string, string | number>;
  /** Puts disabled:true on the caller's profile doc, for the suspension check. */
  disabled?: boolean;
};

/**
 * Fixtures for POST /reservation-ack: the reservation doc (plain values; a
 * number is the http status of a refused read, an absent doc a 404), the
 * conversation ids that exist, and the message ids already in a thread.
 */
type AckFixtures = {
  reservation?: Record<string, unknown> | number;
  threads?: string[];
  messages?: string[];
  /** Http status of the greeting PATCH, the conversation read, the summary PATCH. */
  messageWriteStatus?: number;
  threadReadStatus?: number;
  threadWriteStatus?: number;
};

/** Fixtures for POST /recount-rating: the listing doc, the caller's own review, the review list, the aggregate write. */
type RecountFixtures = {
  /** Http status of GET restaurants/{rid}; 404 = the listing does not exist. */
  listingStatus?: number;
  /** Http status of GET restaurants/{rid}/reviews/{caller}; 200 = the caller reviewed it. */
  ownStatus?: number;
  /** Ratings in the listing's review page, or the http status of a refused list read. */
  ratings?: number[] | number;
  writeStatus?: number;
  /** Http status of GET users/{caller}/myReviews/{rid}; 404 = no pointer. */
  pointerStatus?: number;
};

/**
 * Fixtures for POST /promote: the listing doc, the uid segments the favourites
 * collection-group query returns, and the http status of the query and the commit.
 */
type PromoteFixtures = {
  /** Http status of GET restaurants/{rid}; 404 = the listing does not exist. */
  listingStatus?: number;
  /** `status` on the listing doc; absent = the legacy doc clients treat as approved. */
  status?: string;
  fans?: string[];
  queryStatus?: number;
  commitStatus?: number;
};

/** REST field values back to plain JS, for the assertions. */
const plain = (fields: Record<string, any> = {}): Record<string, any> =>
  Object.fromEntries(
    Object.entries(fields).map(([k, v]) => {
      const [type, value] = Object.entries(v)[0] as [string, any];
      if (type === 'integerValue' || type === 'doubleValue') return [k, Number(value)];
      if (type === 'arrayValue') return [k, (value.values ?? []).map((x: any) => x.stringValue)];
      return [k, value];
    }),
  );

/** Plain fixture values to the REST field shapes a document read returns. */
const restFields = (data: Record<string, unknown>): Record<string, any> =>
  Object.fromEntries(
    Object.entries(data).map(([k, v]) => [k,
      typeof v === 'number' ? { integerValue: String(v) }
        : typeof v === 'boolean' ? { booleanValue: v }
          : { stringValue: v }]),
  );

/** Routes the upstream calls the Worker makes; records what it asked for. */
function install(options: { devices?: { id: string; token: string; platform?: string }[]; listStatus?: number; deleteStatus?: number; inboxStatus?: number; inbox?: Inbox; send?: (token: string) => { status: number; body: any }; huaweiSend?: (token: string) => { status: number; body: any }; identity?: IdentityFixtures; ack?: AckFixtures; recount?: RecountFixtures; promote?: PromoteFixtures } = {}) {
  const deleted: string[] = [];
  const messages: { token: string; title: string; body: string; data: any }[] = [];
  const huaweiMessages: any[] = [];
  const tokenHeaders: (string | undefined)[] = [];
  const patches: { id: string; paths: string[]; values: Record<string, string>; precondition?: string }[] = [];
  const lookups: string[] = [];
  const conversations: { id: string; paths: string[]; fields: Record<string, any> }[] = [];
  const ackWrites: { conversationId: string; messageId: string; fields: Record<string, any> }[] = [];
  const recountWrites: { id: string; paths: string[]; fields: Record<string, any> }[] = [];
  const promoteQueries: any[] = [];
  const promoteCommits: any[][] = [];
  const inboxRequests: { url: string; query: any }[] = [];
  let queries = 0;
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
      if (url.startsWith('https://identitytoolkit.googleapis.com/v1/projects/')) {
        const uid = JSON.parse(init.body).localId[0];
        lookups.push(uid);
        const fixture = options.identity?.auth?.[uid];
        if (typeof fixture === 'number') return json(fixture, { error: { message: 'INTERNAL' } });
        return json(200, { users: fixture === undefined ? [] : [{ photoUrl: fixture }] });
      }
      if (url.startsWith('https://firestore.googleapis.com')) {
        tokenHeaders.push(init?.headers?.Authorization);
        // POST /promote reads and its single batch write, before the inbox query
        // below so its collection-group query is never parsed as an inbox one.
        if (options.promote) {
          if (url.endsWith(':runQuery')) {
            const query = JSON.parse(init.body).structuredQuery;
            promoteQueries.push(query);
            if (options.promote.queryStatus && options.promote.queryStatus !== 200) return json(options.promote.queryStatus, { error: { status: 'UNAVAILABLE' } });
            const rows = (options.promote.fans ?? []).map(uid => JSON.stringify({
              document: { name: `projects/${PROJECT}/databases/(default)/documents/users/${uid}/favorites/r1`, fields: {} },
            }));
            return new Response(rows.join(''), { status: 200 });
          }
          if (url.endsWith(':commit')) {
            promoteCommits.push(JSON.parse(init.body).writes);
            return json(options.promote.commitStatus ?? 200, {});
          }
          const listing = url.split('?')[0].match(/\/documents\/restaurants\/([^/?]+)$/);
          if (listing && method === 'GET') {
            const http = options.promote.listingStatus ?? 200;
            const fields = options.promote.status === undefined ? {} : { status: { stringValue: options.promote.status } };
            return http === 200 ? json(200, { fields }) : json(http, { error: { status: 'NOT_FOUND' } });
          }
        }
        if (url.endsWith(':runQuery')) {
          queries++;
          inboxRequests.push({ url, query: JSON.parse(init.body).structuredQuery });
          if (options.inboxStatus && options.inboxStatus !== 200) return json(options.inboxStatus, { error: { status: 'UNAVAILABLE' } });
          return inboxStream(JSON.parse(init.body).structuredQuery, options.inbox);
        }
        if (method === 'DELETE') {
          deleted.push(url);
          return json(options.deleteStatus ?? 200, {});
        }
        // POST /recount-rating reads and the aggregate write.
        if (options.recount) {
          const path = url.split('?')[0];
          if (/\/documents\/restaurants\/[^/]+\/reviews\/[^/?]+$/.test(path)) {
            const status = options.recount.ownStatus ?? 200;
            return status === 200 ? json(200, { fields: {} }) : json(status, { error: { status: 'PERMISSION_DENIED' } });
          }
          if (/\/documents\/restaurants\/[^/]+\/reviews$/.test(path)) {
            if (typeof options.recount.ratings === 'number') return json(options.recount.ratings, { error: { status: 'UNAVAILABLE' } });
            return json(200, {
              documents: (options.recount.ratings ?? []).map(r => ({ fields: { rating: { integerValue: String(r) } } })),
            });
          }
          // The caller's own review pointer, the fallback proof after a withdrawal.
          if (/\/documents\/users\/[^/]+\/myReviews\/[^/?]+$/.test(path)) {
            return json(options.recount.pointerStatus ?? 404, { fields: {} });
          }
          const restaurant = path.match(/\/documents\/restaurants\/([^/?]+)$/);
          if (restaurant && method === 'PATCH') {
            const fields = plain(JSON.parse(init.body).fields);
            recountWrites.push({
              id: restaurant[1],
              paths: new URL(url).searchParams.getAll('updateMask.fieldPaths'),
              fields,
            });
            return json(options.recount.writeStatus ?? 200, {});
          }
          if (restaurant) {
            const status = options.recount.listingStatus ?? 200;
            return status === 200 ? json(200, { fields: {} }) : json(status, { error: { status: 'NOT_FOUND' } });
          }
        }
        // /reservation-ack reads and writes: matched on the path only, and only
        // when its fixtures are in play, so every earlier test stays untouched.
        if (options.ack) {
          const path = url.split('?')[0];
          const reservation = path.match(/\/documents\/restaurants\/[^/]+\/reservations\/([^/?]+)$/);
          if (reservation) {
            const fixture = options.ack.reservation;
            if (typeof fixture !== 'object') return json(typeof fixture === 'number' ? fixture : 404, { error: { status: 'NOT_FOUND' } });
            return json(200, { fields: restFields(fixture) });
          }
          const message = path.match(/\/documents\/conversations\/([^/]+)\/messages\/([^/]+)$/);
          if (message) {
            const [, conversationId, messageId] = message;
            if (method === 'PATCH') {
              ackWrites.push({ conversationId, messageId, fields: plain(JSON.parse(init.body).fields) });
              return json(options.ack.messageWriteStatus ?? 200, {});
            }
            return json(options.ack.messages?.includes(messageId) ? 200 : 404, { fields: {} });
          }
          const thread = path.match(/\/documents\/conversations\/([^/?]+)$/)?.[1];
          if (thread) {
            if (method === 'PATCH') {
              const search = new URL(url).searchParams;
              conversations.push({ id: thread, paths: search.getAll('updateMask.fieldPaths'), fields: plain(JSON.parse(init.body).fields) });
              return json(options.ack.threadWriteStatus ?? 200, {});
            }
            const status = options.ack.threadReadStatus ?? (options.ack.threads?.includes(thread) ? 200 : 404);
            return json(status, { fields: {} });
          }
        }
        const conversation = url.match(/\/documents\/conversations\/([^/?]+)/)?.[1];
        if (conversation && method === 'PATCH') {
          const fields = JSON.parse(init.body).fields as Record<string, { stringValue: string }>;
          const search = new URL(url).searchParams;
          const precondition = search.get('currentDocument.updateTime');
          patches.push({
            id: conversation,
            paths: search.getAll('updateMask.fieldPaths'),
            values: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.stringValue])),
            ...(precondition ? { precondition } : {}),
          });
          return json(200, {});
        }
        if (conversation) {
          const fixture = options.identity?.threads?.[conversation];
          if (typeof fixture !== 'object') return json(typeof fixture === 'number' ? fixture : 404, { error: { status: 'NOT_FOUND' } });
          return json(200, {
            fields: Object.fromEntries(Object.entries(fixture).map(([k, v]) => [k, { stringValue: v }])),
            updateTime: UPDATE_TIME,
          });
        }
        const user = url.match(/\/documents\/users\/([^/?]+)$/)?.[1];
        if (user) {
          const fixture = options.identity?.names?.[user];
          if (typeof fixture === 'number') return json(fixture, { error: { status: 'PERMISSION_DENIED' } });
          const fields: Record<string, unknown> = fixture === undefined ? {} : { fullName: { stringValue: fixture } };
          if (options.identity?.disabled) fields.disabled = { booleanValue: true };
          return json(200, { fields });
        }
        if (options.listStatus && options.listStatus !== 200) return json(options.listStatus, { error: { status: 'PERMISSION_DENIED' } });
        return json(200, {
          documents: (options.devices ?? [{ id: TOKEN, token: TOKEN }]).map(d => ({
            name: `projects/${PROJECT}/databases/(default)/documents/users/${UID}/devices/${d.id}`,
            fields: { token: { stringValue: d.token }, platform: { stringValue: d.platform ?? 'android' } },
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
      // Huawei OAuth client credentials
      if (url.startsWith('https://oauth-login.cloud.huawei.com/oauth2/v3/token')) {
        return json(200, { access_token: 'huawei-access-token', expires_in: 3600 });
      }
      // Huawei Push Kit send endpoint
      if (url.startsWith('https://push-api.cloud.huawei.com/v1/')) {
        const body = JSON.parse(init.body);
        huaweiMessages.push(body);
        const r = options.huaweiSend?.(body.message?.token?.[0]) ?? { status: 200, body: { code: '80000000', msg: 'success' } };
        return json(r.status, r.body);
      }
      throw new Error(`unexpected fetch ${method} ${url}`);
    }),
  );
  return { deleted, messages, huaweiMessages, tokenHeaders, patches, lookups, conversations, ackWrites, recountWrites, promoteQueries, promoteCommits, inboxRequests, queries: () => queries, jwksFetches: () => jwksFetches };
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
  return {
    PUSH_KV: new FakeKV(),
    FCM_PROJECT_ID: PROJECT,
    FCM_SERVICE_ACCOUNT_JSON: serviceAccount,
    HUAWEI_APP_ID: 'test-huawei-app-id',
    HUAWEI_APP_SECRET: 'test-huawei-app-secret',
    ALLOWED_ORIGINS: '',
    ...over,
  };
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

/** POST /identity in the same conventions as post(): null = the fixture token, '' = none. */
async function identity(body: unknown, over: Partial<Env> = {}, auth: string | null = null) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (auth === null) headers.Authorization = `Bearer ${await validToken()}`;
  else if (auth) headers.Authorization = auth;
  return worker.fetch(new Request('https://push.example/identity', { method: 'POST', headers, body: JSON.stringify(body) }), env(over));
}

/** POST /reservation-ack in the same conventions as post(): null = the fixture token, '' = none. */
async function ack(body: unknown, over: Partial<Env> = {}, auth: string | null = null) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (auth === null) headers.Authorization = `Bearer ${await validToken()}`;
  else if (auth) headers.Authorization = auth;
  return worker.fetch(new Request('https://push.example/reservation-ack', { method: 'POST', headers, body: JSON.stringify(body) }), env(over));
}

/** POST /recount-rating in the same conventions as post(): null = the fixture token, '' = none. */
async function recount(body: unknown, over: Partial<Env> = {}, auth: string | null = null) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (auth === null) headers.Authorization = `Bearer ${await validToken()}`;
  else if (auth) headers.Authorization = auth;
  return worker.fetch(new Request('https://push.example/recount-rating', { method: 'POST', headers, body: JSON.stringify(body) }), env(over));
}

/** POST /promote in the same conventions as post(): null = the fixture token, '' = none. */
async function promote(body: unknown, over: Partial<Env> = {}, auth: string | null = null) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (auth === null) headers.Authorization = `Bearer ${await validToken()}`;
  else if (auth) headers.Authorization = auth;
  return worker.fetch(new Request('https://push.example/promote', { method: 'POST', headers, body: JSON.stringify(body) }), env(over));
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

  it('scopes the inbox query by URL and sends no parent inside structuredQuery.from', async () => {
    const { inboxRequests } = install();

    expect((await post(push)).status).toBe(200);

    expect(inboxRequests).toHaveLength(1);
    // The REST API rejects `parent` inside from[]: the recipient path is the URL.
    expect(inboxRequests[0].url.endsWith(`/users/${UID}:runQuery`)).toBe(true);
    expect(inboxRequests[0].query.from[0]).not.toHaveProperty('parent');
    expect(inboxRequests[0].query.from[0].collectionId).toBe('notifications');
  });

  it('400s and spends nothing when no inbox doc matches (no send, no recipient quota burn)', async () => {
    const kv = new FakeKV();
    const { messages, deleted } = install({ inbox: 'empty' });
    const res = await post(push, { PUSH_KV: kv });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'bad_payload' });
    expect(messages).toEqual([]);
    expect(deleted).toEqual([]);
    // Only the caller's own attempt is billed; the recipient keeps all 20 slots.
    expect([...kv.store.keys()]).toEqual(['push:from:caller-1']);
    expect(kv.store.get(`push:${UID}`)).toBeUndefined();
  });

  it('400s on a kind, link or read mismatch', async () => {
    for (const fixture of [{ kind: 'system' }, { link: '/somewhere/else' }, { read: true }] as Inbox[]) {
      const kv = new FakeKV();
      const { messages } = install({ inbox: fixture });
      const res = await post(push, { PUSH_KV: kv });
      expect(res.status, JSON.stringify(fixture)).toBe(400);
      expect(await res.json()).toEqual({ error: 'bad_payload' });
      expect(messages, JSON.stringify(fixture)).toEqual([]);
      expect(kv.store.get(`push:${UID}`), JSON.stringify(fixture)).toBeUndefined(); // the recipient is untouched
    }
  });

  it('400s on an inbox doc older than the 15-minute window (a stale event cannot be re-announced)', async () => {
    const kv = new FakeKV();
    const { messages } = install({ inbox: { createdAt: new Date(Date.now() - 16 * 60_000).toISOString() } });

    const res = await post(push, { PUSH_KV: kv });

    expect(res.status).toBe(400);
    expect(messages).toEqual([]);
    expect(kv.store.get(`push:${UID}`)).toBeUndefined();
  });

  it('500s (never 400s) when the inbox check itself fails', async () => {
    const kv = new FakeKV();
    const { messages } = install({ inboxStatus: 503 });
    const res = await post(push, { PUSH_KV: kv });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'upstream' });
    expect(messages).toEqual([]);
    expect(kv.store.get(`push:${UID}`)).toBeUndefined();
  });

  it('checks the inbox before the recipient cap: a rejected event cannot exhaust their allowance', async () => {
    const kv = new FakeKV();
    install({ inbox: 'empty' });
    for (let i = 0; i < 40; i++) expect((await post(push, { PUSH_KV: kv })).status).toBe(400);
    expect(kv.store.get(`push:${UID}`)).toBeUndefined();
    expect(kv.store.get('push:from:caller-1')).toBe('40'); // the junk pump is billed to the caller
    // The same recipient still has all 20 slots for a real event.
    install();
    expect((await post(push, { PUSH_KV: kv })).status).toBe(200);
    expect(kv.store.get(`push:${UID}`)).toBe('1');
  });

  it('refuses a spent caller before the inbox query, so a burned budget buys no Firestore reads', async () => {
    const kv = new FakeKV();
    kv.store.set('push:from:caller-1', '200');
    const { queries } = install();

    const res = await post(push, { PUSH_KV: kv });

    expect(res.status).toBe(429);
    expect(queries()).toBe(0);
    expect(kv.store.has(`push:${UID}`)).toBe(false); // the recipient still has the slot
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

  it('sends to a Huawei device via the Huawei Push API, message envelope and string data', async () => {
    const { huaweiMessages, deleted } = install({ devices: [{ id: 'h1', token: 'huawei-token-1', platform: 'huawei' }] });
    const res = await post(push);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: 1, pruned: 0 });
    expect(huaweiMessages).toHaveLength(1);
    // Push Kit requires everything under `message` and `data` as a JSON string.
    const sent = huaweiMessages[0];
    expect(sent.message.token).toEqual(['huawei-token-1']);
    expect(sent.message.android.notification).toEqual({ title: TITLE, body: BODY });
    expect(typeof sent.message.android.data).toBe('string');
    expect(JSON.parse(sent.message.android.data)).toEqual({ kind: 'review', link: LINK });
    expect(sent.validate_only).toBe(false);
    expect(deleted).toEqual([]); // 80000000: delivered, token kept
  });

  it('classifies by the top-level code: structure errors fail, all-tokens-invalid prunes', async () => {
    const devices = [{ id: 'h1', token: 'huawei-token-1', platform: 'huawei' }];
    const reply = (status: number, code: string) => install({ devices, huaweiSend: () => ({ status, body: { code, msg: 'x' } }) });

    // A non-OK HTTP is a failure even when the code claims success.
    const httpFailure = reply(500, '80000000');
    expect(await (await post(push)).json()).toEqual({ sent: 0, pruned: 0 });
    expect(httpFailure.deleted).toEqual([]);

    // 80100003 is a malformed message: never delete a device for it.
    const structure = reply(400, '80100003');
    expect(await (await post(push)).json()).toEqual({ sent: 0, pruned: 0 });
    expect(structure.deleted).toEqual([]);

    // 80300007 is "all tokens are invalid": the only dead-token code.
    const invalid = reply(200, '80300007');
    expect(await (await post(push)).json()).toEqual({ sent: 0, pruned: 1 });
    expect(invalid.deleted).toHaveLength(1);
    expect(invalid.deleted[0]).toContain(`/users/${UID}/devices/h1`);
  });

  it('sends to both FCM and Huawei devices in the same batch', async () => {
    const { messages, huaweiMessages } = install({
      devices: [
        { id: 'f1', token: 'fcm-token-1', platform: 'android' },
        { id: 'h1', token: 'huawei-token-1', platform: 'huawei' },
      ],
    });
    const res = await post(push);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: 2, pruned: 0 });
    expect(messages).toHaveLength(1);
    expect(huaweiMessages).toHaveLength(1);
  });

  it('sends via FCM when the Huawei secrets are unset (Huawei abandoned)', async () => {
    const { messages, huaweiMessages } = install();
    const res = await post(push, { HUAWEI_APP_ID: '', HUAWEI_APP_SECRET: '' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: 1, pruned: 0 });
    expect(messages).toEqual([{ token: TOKEN, notification: { title: TITLE, body: BODY }, data: { kind: 'review', link: LINK }, android: { priority: 'high' } }]);
    expect(huaweiMessages).toEqual([]);
  });

  it('skips huawei devices (no send, no prune) when the Huawei secrets are unset', async () => {
    const { messages, huaweiMessages, deleted } = install({
      devices: [
        { id: 'f1', token: 'fcm-token-1', platform: 'android' },
        { id: 'h1', token: 'huawei-token-1', platform: 'huawei' },
      ],
    });
    const res = await post(push, { HUAWEI_APP_ID: '', HUAWEI_APP_SECRET: '' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: 1, pruned: 0 });
    expect(messages.map(m => m.token)).toEqual(['fcm-token-1']);
    expect(huaweiMessages).toEqual([]); // skipped, not failed, not pruned
    expect(deleted).toEqual([]);
  });
});

describe('POST /identity', () => {
  const PHOTO = 'https://lh3.googleusercontent.com/a/fixture-avatar';
  const THREAD = 'c1_r1'; // restaurantId must equal the token's sub, 'caller-1'
  const happy: IdentityFixtures = {
    threads: { [THREAD]: { customerId: 'c1', restaurantId: 'caller-1' } },
    names: { c1: 'Ana' },
    auth: { c1: PHOTO },
  };

  it('rejects a missing token with 401, before any lookup', async () => {
    const { patches, lookups } = install({ identity: happy });
    const res = await identity({ ids: [THREAD] }, {}, '');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
    expect(patches).toEqual([]);
    expect(lookups).toEqual([]);
  });

  it('refuses a suspended caller with 403 before any thread read, spending no quota', async () => {
    const kv = new FakeKV();
    const { patches, lookups } = install({ identity: { ...happy, disabled: true } });

    const res = await identity({ ids: [THREAD] }, { PUSH_KV: kv });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'suspended' });
    expect(patches).toEqual([]);
    expect(lookups).toEqual([]);
    expect(kv.store.size).toBe(0);
  });

  it('fails closed on a profile read that is neither OK nor 404: 500, no thread read, no write', async () => {
    const kv = new FakeKV();
    const { patches, lookups } = install({ identity: { ...happy, names: { c1: 'Ana', 'caller-1': 500 } } });

    const res = await identity({ ids: [THREAD] }, { PUSH_KV: kv });

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'upstream' });
    expect(patches).toEqual([]);
    expect(lookups).toEqual([]);
    expect(kv.store.size).toBe(0);
  });

  it('rejects anything that is not 1..20 well-formed ids with 400, spending no quota', async () => {
    const kv = new FakeKV();
    install({ identity: happy });
    const bodies = [{}, { ids: [] }, { ids: Array.from({ length: 21 }, (_, i) => `t${i}`) }, { ids: ['a/b'] }, { ids: [42] }, { ids: 'c1_r1' }];
    for (const body of bodies) {
      const res = await identity(body, { PUSH_KV: kv });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json(), JSON.stringify(body)).toEqual({ error: 'bad_payload' });
    }
    expect(kv.store.size).toBe(0);
  });

  it('resolves the name from users/{uid} and the photo from the Auth record, PATCHing exactly what changed', async () => {
    const { patches, lookups, tokenHeaders } = install({ identity: happy });
    const kv = new FakeKV();

    const res = await identity({ ids: [THREAD] }, { PUSH_KV: kv });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ [THREAD]: { name: 'Ana', photo: PHOTO } });
    expect(res.headers.get('access-control-allow-origin')).toBeNull(); // no Origin sent: no header
    expect(patches).toEqual([{ id: THREAD, paths: ['customerName', 'customerPhoto'], values: { customerName: 'Ana', customerPhoto: PHOTO }, precondition: UPDATE_TIME }]);
    expect(lookups).toEqual(['c1']);
    expect(kv.store.get('identity:from:caller-1')).toBe('1');
    expect(tokenHeaders).toContain(`Bearer ${ACCESS}`);
  });

  it('sends no PATCH when the thread already carries the resolved values', async () => {
    const { patches } = install({
      identity: { ...happy, threads: { [THREAD]: { customerId: 'c1', restaurantId: 'caller-1', customerName: 'Ana', customerPhoto: PHOTO } } },
    });

    const res = await identity({ ids: [THREAD] });

    expect(await res.json()).toEqual({ [THREAD]: { name: 'Ana', photo: PHOTO } });
    expect(patches).toEqual([]);
  });

  it('keeps the stored photo and writes the name only when the Auth lookup fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stored = 'https://lh6.googleusercontent.com/a/stored-avatar';
    const { patches } = install({
      identity: { ...happy, threads: { [THREAD]: { customerId: 'c1', restaurantId: 'caller-1', customerPhoto: stored } }, auth: { c1: 503 } },
    });

    const res = await identity({ ids: [THREAD] });

    // Never a permanent '' over a transient failure; the stored photo survives
    // and goes out in the response, and no customerPhoto path is in the mask.
    expect(await res.json()).toEqual({ [THREAD]: { name: 'Ana', photo: stored } });
    expect(patches).toEqual([{ id: THREAD, paths: ['customerName'], values: { customerName: 'Ana' }, precondition: UPDATE_TIME }]);
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).toContain('[identity] auth lookup failed');
    expect(logged).toContain('auth_http_503');
    expect(logged).not.toContain('c1');
    expect(logged).not.toContain('Ana');
  });

  it('writes an empty string when the Auth photoUrl is outside the allowlist', async () => {
    const { patches } = install({ identity: { ...happy, auth: { c1: 'https://evil.tld/pixel.gif' } } });

    const res = await identity({ ids: [THREAD] });

    expect(await res.json()).toEqual({ [THREAD]: { name: 'Ana', photo: '' } });
    expect(patches).toEqual([{ id: THREAD, paths: ['customerName', 'customerPhoto'], values: { customerName: 'Ana', customerPhoto: '' }, precondition: UPDATE_TIME }]);
  });

  it("skips a thread that is not the caller's (or does not exist): no source read, no write, absent from the response", async () => {
    let stubs = install({ identity: { ...happy, threads: { [THREAD]: { customerId: 'c1', restaurantId: 'someone-else' } } } });
    let res = await identity({ ids: [THREAD] });
    expect(await res.json()).toEqual({});
    expect(stubs.patches).toEqual([]);
    expect(stubs.lookups).toEqual([]); // authorisation first: the sources stay unread

    stubs = install({ identity: { ...happy, threads: {} } });
    res = await identity({ ids: [THREAD] });
    expect(await res.json()).toEqual({});
    expect(stubs.patches).toEqual([]);
  });

  it('caps the caller at 60/hr, without consuming more once spent', async () => {
    const kv = new FakeKV();
    kv.store.set('identity:from:caller-1', '60');
    const { patches } = install({ identity: happy });

    const res = await identity({ ids: [THREAD] }, { PUSH_KV: kv });

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'rate_limited' });
    expect(kv.store.get('identity:from:caller-1')).toBe('60');
    expect(patches).toEqual([]);
  });

  it('dedupes ids and stops at the per-id budget instead of a mid-batch 429', async () => {
    const kv = new FakeKV();
    const { patches } = install({ identity: happy });

    const res = await identity({ ids: [THREAD, THREAD, THREAD] }, { PUSH_KV: kv });

    expect(await res.json()).toEqual({ [THREAD]: { name: 'Ana', photo: PHOTO } });
    expect(patches).toHaveLength(1); // three copies of one thread: resolved once
    expect(kv.store.get('identity:id:caller-1')).toBe('1');

    kv.store.set('identity:id:caller-1', '600');
    const capped = await identity({ ids: [THREAD] }, { PUSH_KV: kv });

    expect(capped.status).toBe(200);
    expect(await capped.json()).toEqual({}); // budget spent: 200 with what is resolved
  });

  it('echoes an allowed Origin and omits the header for anyone else, /push included', async () => {
    install();
    const preflight = await worker.fetch(new Request('https://push.example/identity', {
      method: 'OPTIONS',
      headers: { Origin: 'capacitor://localhost', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization, content-type' },
    }), env());
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('capacitor://localhost');
    expect(preflight.headers.get('access-control-allow-headers')).toBe('authorization, content-type');
    expect(preflight.headers.get('access-control-allow-methods')).toBe('POST, OPTIONS');
    expect(preflight.headers.get('access-control-max-age')).toBe('600');

    // A stranger origin gets no header at all: the browser reads that as "not allowed".
    const stranger = await worker.fetch(new Request('https://push.example/identity', {
      method: 'OPTIONS',
      headers: { Origin: 'https://app.example' },
    }), env());
    expect(stranger.headers.get('access-control-allow-origin')).toBeNull();

    // Same policy on /push; a request with no Origin (the native app) carries no header either.
    inflight = push;
    const pushed = await worker.fetch(new Request('https://push.example/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await validToken()}`, Origin: 'http://localhost:4200' },
      body: JSON.stringify(push),
    }), env());
    expect(pushed.headers.get('access-control-allow-origin')).toBe('http://localhost:4200');
    expect((await post(push)).headers.get('access-control-allow-origin')).toBeNull();
    const notFound = await worker.fetch(new Request('https://push.example/nope', { method: 'POST' }), env());
    expect(notFound.status).toBe(404);
    expect(notFound.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('POST /reservation-ack', () => {
  const RESTAURANT = 'r1';
  const RESERVATION = 'caller-1_1700000000000';
  const GREETING = "Thank you for your reservation! We're happy you chose us — we'll confirm your table for 2 shortly.";
  const booked = (over: Record<string, unknown> = {}) => ({ customerUid: 'caller-1', status: 'pending', partySize: 2, customerName: 'Ana', ...over });
  const call = (over: Partial<Env> = {}) => ack({ restaurantId: RESTAURANT, reservationId: RESERVATION }, over);

  it('greets in a missing thread: creates the client shape, writes the message, answers sent', async () => {
    const { conversations, ackWrites } = install({ ack: { reservation: booked() } });
    const kv = new FakeKV();

    const res = await call({ PUSH_KV: kv });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: true });
    // The whole conversation shape, participants included: exactly what
    // getOrCreateConversation writes, so the customer's Messages list finds it.
    expect(conversations).toEqual([{
      id: 'caller-1_r1',
      paths: ['customerId', 'restaurantId', 'participants', 'lastMessage', 'lastMessageAt', 'updatedAt', 'customerName'],
      fields: {
        customerId: 'caller-1',
        restaurantId: 'r1',
        participants: ['caller-1', 'r1'],
        lastMessage: GREETING,
        lastMessageAt: expect.any(String),
        updatedAt: expect.any(String),
        customerName: 'Ana',
      },
    }]);
    expect(ackWrites).toEqual([{
      conversationId: 'caller-1_r1',
      messageId: RESERVATION,
      fields: { text: GREETING, senderUid: 'r1', senderRole: 'restaurant', read: false, createdAt: expect.any(String) },
    }]);
    expect(kv.store.get('reservation-ack:from:caller-1')).toBe('1');
  });

  it('leaves customerName out when the reservation has none, and writes no customerPhoto', async () => {
    const { conversations } = install({ ack: { reservation: booked({ customerName: '  ' }) } });

    await call();

    expect(conversations[0].paths).not.toContain('customerName');
    expect(conversations[0].paths).not.toContain('customerPhoto');
    expect(conversations[0].fields).not.toHaveProperty('customerPhoto');
  });

  it('updates an existing thread with a masked 3-field patch, never replacing the doc', async () => {
    const { conversations, ackWrites } = install({ ack: { reservation: booked(), threads: ['caller-1_r1'] } });

    const res = await call();

    expect(await res.json()).toEqual({ sent: true });
    expect(conversations).toEqual([{
      id: 'caller-1_r1',
      paths: ['lastMessage', 'lastMessageAt', 'updatedAt'],
      fields: { lastMessage: GREETING, lastMessageAt: expect.any(String), updatedAt: expect.any(String) },
    }]);
    expect(ackWrites).toHaveLength(1);
  });

  it('drops the table clause outside 1..20, keeps it at the bounds', async () => {
    const noClause = "Thank you for your reservation! We're happy you chose us — we'll confirm your table shortly.";
    for (const partySize of [undefined, 0, 21, 2.5]) {
      const { ackWrites } = install({ ack: { reservation: booked({ partySize }) } });
      await call();
      expect(ackWrites[0].fields.text, String(partySize)).toBe(noClause);
    }
    for (const partySize of [1, 20]) {
      const { ackWrites } = install({ ack: { reservation: booked({ partySize }) } });
      await call();
      expect(ackWrites[0].fields.text, String(partySize)).toContain(`table for ${partySize} shortly.`);
    }
  });

  it('skips a retry whose greeting is already in the thread: no rewrite, no read flip', async () => {
    const { conversations, ackWrites } = install({ ack: { reservation: booked(), threads: ['caller-1_r1'], messages: [RESERVATION] } });

    const res = await call();

    expect(await res.json()).toEqual({ sent: false });
    expect(conversations).toEqual([]);
    expect(ackWrites).toEqual([]);
  });

  it("skips another customer's booking, a refused read and a declined/cancelled one: no write", async () => {
    const cases: AckFixtures[] = [
      { reservation: booked({ customerUid: 'someone-else' }) },
      { reservation: 500 },
      { reservation: booked({ status: 'declined' }) },
      { reservation: booked({ status: 'cancelled' }) },
    ];
    for (const ackFixture of cases) {
      const { conversations, ackWrites } = install({ ack: ackFixture });
      const res = await call();
      expect(await res.json(), JSON.stringify(ackFixture)).toEqual({ sent: false });
      expect(conversations, JSON.stringify(ackFixture)).toEqual([]);
      expect(ackWrites, JSON.stringify(ackFixture)).toEqual([]);
    }
  });

  it('rejects a missing token with 401 and a malformed id with 400, spending nothing', async () => {
    const kv = new FakeKV();
    const { ackWrites } = install({ ack: { reservation: booked() } });

    expect((await ack({ restaurantId: RESTAURANT, reservationId: RESERVATION }, { PUSH_KV: kv }, '')).status).toBe(401);
    for (const body of [{}, { restaurantId: RESTAURANT }, { restaurantId: 'a/b', reservationId: RESERVATION }, { restaurantId: RESTAURANT, reservationId: 'x y' }, { restaurantId: 42, reservationId: RESERVATION }, { restaurantId: RESTAURANT, reservationId: 'r'.repeat(201) }]) {
      const res = await ack(body, { PUSH_KV: kv });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json(), JSON.stringify(body)).toEqual({ error: 'bad_payload' });
    }
    expect(kv.store.size).toBe(0);
    expect(ackWrites).toEqual([]);
  });

  it('refuses a suspended caller with 403 before any read, spending no quota', async () => {
    const kv = new FakeKV();
    const { ackWrites } = install({ identity: { disabled: true }, ack: { reservation: booked() } });

    const res = await call({ PUSH_KV: kv });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'suspended' });
    expect(kv.store.size).toBe(0);
    expect(ackWrites).toEqual([]);
  });

  it('caps the caller at 120/hr without consuming more once spent, counting skipped attempts', async () => {
    const kv = new FakeKV();
    kv.store.set('reservation-ack:from:caller-1', '120');
    const { conversations } = install({ ack: { reservation: booked() } });

    const res = await call({ PUSH_KV: kv });

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'rate_limited' });
    expect(kv.store.get('reservation-ack:from:caller-1')).toBe('120');
    expect(conversations).toEqual([]);
  });

  it('spends one quota unit before the ownership check: a skipped attempt counts', async () => {
    const kv = new FakeKV();
    install({ ack: { reservation: booked({ customerUid: 'someone-else' }) } });

    const res = await call({ PUSH_KV: kv });

    expect(await res.json()).toEqual({ sent: false });
    expect(kv.store.get('reservation-ack:from:caller-1')).toBe('1');
  });

  it('fails the send without touching the conversation when the message write is refused (no preview of a missing message)', async () => {
    const { conversations, ackWrites } = install({ ack: { reservation: booked(), messageWriteStatus: 500 } });

    const res = await call();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: false });
    expect(ackWrites).toHaveLength(1); // the attempt, refused by Firestore
    expect(conversations).toEqual([]); // the summary never quoted it
  });

  it('ends sent:false when the summary write fails after the message landed (accepted residue: retry skips, preview stale)', async () => {
    const { conversations, ackWrites } = install({ ack: { reservation: booked(), threads: ['caller-1_r1'], threadWriteStatus: 500 } });

    const res = await call();

    expect(await res.json()).toEqual({ sent: false });
    expect(ackWrites).toHaveLength(1); // the message is stored under the idempotency key
    expect(conversations).toHaveLength(1); // the summary PATCH was attempted and refused
  });

  it('treats a non-404 thread read refusal as failed: no summary write over a thread that exists', async () => {
    const { conversations, ackWrites } = install({ ack: { reservation: booked(), threads: ['caller-1_r1'], threadReadStatus: 503 } });

    const res = await call();

    expect(await res.json()).toEqual({ sent: false });
    expect(ackWrites).toHaveLength(1);
    expect(conversations).toEqual([]); // never created or rewritten from a failed read
  });

  it('fails closed on a profile read that is neither OK nor 404: 500, no write', async () => {
    const kv = new FakeKV();
    const { conversations, ackWrites } = install({ identity: { names: { 'caller-1': 500 } }, ack: { reservation: booked() } });

    const res = await call({ PUSH_KV: kv });

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'upstream' });
    expect(kv.store.size).toBe(0);
    expect(conversations).toEqual([]);
    expect(ackWrites).toEqual([]);
  });
});

describe('POST /recount-rating', () => {
  const OWNER = 'caller-1'; // restaurants/{rid}: the doc id is the owner uid
  const RID = 'r1';

  it('recomputes the average for the owner and writes only the two aggregate fields', async () => {
    const { recountWrites } = install({ recount: { ratings: [5, 4, 4] } });

    const res = await recount({ restaurantId: OWNER });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rating: 4.3, count: 3 });
    expect(recountWrites).toEqual([{ id: OWNER, paths: ['rating', 'ratingCount'], fields: { rating: 4.3, ratingCount: 3 } }]);
  });

  it('accepts a non-owner who actually reviewed the listing', async () => {
    const { recountWrites } = install({ recount: { ownStatus: 200, ratings: [2] } });

    const res = await recount({ restaurantId: RID });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rating: 2, count: 1 });
    expect(recountWrites[0].id).toBe(RID);
  });

  it('refuses a caller with neither a review nor a pointer, before reading reviews or writing', async () => {
    const { recountWrites, queries } = install({ recount: { ownStatus: 404, pointerStatus: 404, ratings: [5] } });

    const res = await recount({ restaurantId: RID });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
    expect(queries()).toBe(0);
    expect(recountWrites).toEqual([]);
  });

  it('accepts the myReviews pointer left behind when a withdrawn review is already gone', async () => {
    const { recountWrites } = install({ recount: { ownStatus: 404, pointerStatus: 200, ratings: [4] } });

    const res = await recount({ restaurantId: RID });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rating: 4, count: 1 });
    expect(recountWrites[0].id).toBe(RID);
  });

  it('404s a listing document that does not exist instead of creating a shell listing', async () => {
    const { recountWrites } = install({ recount: { listingStatus: 404, ratings: [5] } });

    const res = await recount({ restaurantId: RID });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
    expect(recountWrites).toEqual([]);
  });

  it('ignores out-of-range ratings; an empty page writes 0/0', async () => {
    const mixed = install({ recount: { ratings: [5, 0, 6, -1] } });
    expect(await (await recount({ restaurantId: OWNER })).json()).toEqual({ rating: 5, count: 1 });
    expect(mixed.recountWrites[0].fields).toEqual({ rating: 5, ratingCount: 1 });

    const empty = install({ recount: { ratings: [] } });
    expect(await (await recount({ restaurantId: OWNER })).json()).toEqual({ rating: 0, count: 0 });
    expect(empty.recountWrites[0].fields).toEqual({ rating: 0, ratingCount: 0 });
  });

  it('rejects a missing token (401) and a malformed restaurantId (400), spending nothing', async () => {
    const kv = new FakeKV();
    const { recountWrites } = install({ recount: { ratings: [5] } });

    expect((await recount({ restaurantId: OWNER }, { PUSH_KV: kv }, '')).status).toBe(401);
    for (const body of [{}, { restaurantId: '' }, { restaurantId: 'a/b' }, { restaurantId: 'r'.repeat(129) }, { restaurantId: 42 }]) {
      const res = await recount(body, { PUSH_KV: kv });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json(), JSON.stringify(body)).toEqual({ error: 'bad_payload' });
    }
    expect(kv.store.size).toBe(0);
    expect(recountWrites).toEqual([]);
  });

  it('refuses a suspended caller with 403 before any read, spending no quota', async () => {
    const kv = new FakeKV();
    const { recountWrites } = install({ recount: { ratings: [5] }, identity: { disabled: true } });

    const res = await recount({ restaurantId: OWNER }, { PUSH_KV: kv });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'suspended' });
    expect(kv.store.size).toBe(0);
    expect(recountWrites).toEqual([]);
  });

  it('caps the caller at 60/hr without consuming more once spent', async () => {
    const kv = new FakeKV();
    kv.store.set('rating:from:caller-1', '60');
    install({ recount: { ratings: [5] } });

    const res = await recount({ restaurantId: OWNER }, { PUSH_KV: kv });

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'rate_limited' });
    expect(kv.store.get('rating:from:caller-1')).toBe('60');
  });

  it('500s when the review page or the aggregate write fails', async () => {
    install({ recount: { ratings: 503 } });
    expect((await recount({ restaurantId: OWNER })).status).toBe(500);

    install({ recount: { ratings: [5], writeStatus: 500 } });
    expect((await recount({ restaurantId: OWNER })).status).toBe(500);
  });
});

describe('POST /promote', () => {
  const OWNER = 'caller-1'; // restaurants/{rid}: the doc id is the owner uid
  const promo = { restaurantId: OWNER, title: 'Half price today', body: 'Come in before 6pm.' };
  const path = (uid: string) => `/documents/users/${uid}/notifications/promo-`;

  it('writes every favouriter inbox doc in one commit, then pushes each one', async () => {
    const { promoteCommits, messages, promoteQueries } = install({ promote: { fans: ['fan-a', 'fan-b'] } });

    const res = await promote(promo);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ recipients: 2, sent: 2, pruned: 0, truncated: false });
    // The collection-group query that the new index makes possible.
    expect(promoteQueries[0].from).toEqual([{ collectionId: 'favorites', allDescendants: true }]);
    expect(promoteQueries[0].limit).toBe(21);
    expect(promoteCommits).toHaveLength(1); // one :commit, never one request per recipient
    const writes = promoteCommits[0];
    expect(writes).toHaveLength(2);
    expect(writes.map(w => w.update.name)).toEqual([
      expect.stringContaining(`${path('fan-a')}`),
      expect.stringContaining(`${path('fan-b')}`),
    ]);
    expect(new Set(writes.map(w => w.update.name)).size).toBe(2);
    expect(writes[0].update.fields).toEqual({
      to: { stringValue: 'fan-a' },
      kind: { stringValue: 'promotion' },
      title: { stringValue: promo.title },
      body: { stringValue: promo.body },
      link: { stringValue: `/tabs/place/${OWNER}` },
      read: { booleanValue: false },
    });
    expect(writes[0].updateTransforms).toEqual([{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }]);
    // One push per fan, carrying the server-set link.
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ notification: { title: promo.title, body: promo.body }, data: { kind: 'promotion', link: `/tabs/place/${OWNER}` } });
  });

  it('pushes to one non-Huawei device per fan and leaves the rest untouched', async () => {
    const { messages, huaweiMessages, deleted } = install({
      devices: [
        { id: 'android-a', token: 'android-a', platform: 'android' },
        { id: 'huawei-a', token: 'huawei-a', platform: 'huawei' },
        { id: 'android-b', token: 'android-b', platform: 'android' },
      ],
      promote: { fans: ['fan-a'] },
    });

    const res = await promote(promo);

    expect(await res.json()).toEqual({ recipients: 1, sent: 1, pruned: 0, truncated: false });
    expect(messages.map(m => m.token)).toEqual(['android-a']); // the first non-Huawei device only
    expect(huaweiMessages).toEqual([]); // dormant: no HMS call
    expect(deleted).toEqual([]); // the Huawei doc is neither sent nor pruned
  });

  it('truncates at MAX_FANS (21 rows prove there are more) and flags it', async () => {
    const fans = Array.from({ length: 21 }, (_, i) => `fan-${i}`);
    const { promoteCommits, messages } = install({ promote: { fans } });

    const res = await promote(promo);

    expect(await res.json()).toEqual({ recipients: 20, sent: 20, pruned: 0, truncated: true });
    expect(promoteCommits[0]).toHaveLength(20);
    expect(messages).toHaveLength(20);
  });

  it('dedupes and never notifies the owner', async () => {
    const { promoteCommits, messages } = install({ promote: { fans: ['fan-a', OWNER, 'fan-a'] } });

    const res = await promote(promo);

    expect(await res.json()).toEqual({ recipients: 1, sent: 1, pruned: 0, truncated: false });
    expect(promoteCommits[0]).toHaveLength(1);
    expect(messages).toHaveLength(1);
  });

  it('answers 200 with nothing written when nobody favourited it', async () => {
    const { promoteCommits, messages } = install({ promote: { fans: [] } });

    const res = await promote(promo);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ recipients: 0, sent: 0, pruned: 0, truncated: false });
    expect(promoteCommits).toEqual([]); // no empty :commit
    expect(messages).toEqual([]);
  });

  it('rejects a missing token (401) and a malformed body (400), spending nothing', async () => {
    const kv = new FakeKV();
    const { promoteCommits } = install({ promote: { fans: ['fan-a'] } });

    expect((await promote(promo, { PUSH_KV: kv }, '')).status).toBe(401);
    for (const body of [{}, { ...promo, restaurantId: 'a/b' }, { ...promo, title: '  ' }, { ...promo, title: 'x'.repeat(121) }, { ...promo, body: '' }, { ...promo, body: 'y'.repeat(401) }, { ...promo, title: 5 }]) {
      const res = await promote(body, { PUSH_KV: kv });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json(), JSON.stringify(body)).toEqual({ error: 'bad_payload' });
    }
    expect(kv.store.size).toBe(0);
    expect(promoteCommits).toEqual([]);
  });

  it("refuses a caller who is not the listing's owner, before spending quota", async () => {
    const kv = new FakeKV();
    const { promoteCommits, messages } = install({ promote: { fans: ['fan-a'] } });

    const res = await promote({ ...promo, restaurantId: 'r1' }, { PUSH_KV: kv });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
    expect(kv.store.size).toBe(0);
    expect(promoteCommits).toEqual([]);
    expect(messages).toEqual([]);
  });

  it('404s a listing document that does not exist instead of promoting a shell listing', async () => {
    const { promoteCommits } = install({ promote: { listingStatus: 404, fans: ['fan-a'] } });

    const res = await promote(promo);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
    expect(promoteCommits).toEqual([]);
  });

  it('refuses to advertise an unapproved listing, and still fans out a legacy doc with no status', async () => {
    const rejected = install({ promote: { status: 'rejected', fans: ['fan-a'] } });
    const refused = await promote(promo);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: 'forbidden' });
    expect(rejected.promoteCommits).toEqual([]); // nothing written
    expect(rejected.messages).toEqual([]);

    const legacy = install({ promote: { fans: ['fan-a'] } }); // absent status: legacy-approved
    expect(await (await promote(promo)).json()).toEqual({ recipients: 1, sent: 1, pruned: 0, truncated: false });
    expect(legacy.promoteCommits).toHaveLength(1);
  });

  it('refuses a suspended caller with 403 before any read, spending no quota', async () => {
    const kv = new FakeKV();
    const { promoteCommits } = install({ identity: { disabled: true }, promote: { fans: ['fan-a'] } });

    const res = await promote(promo, { PUSH_KV: kv });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'suspended' });
    expect(kv.store.size).toBe(0);
    expect(promoteCommits).toEqual([]);
  });

  it('caps the owner at 2/hr without consuming more once spent, and 500s when the query or the commit fails', async () => {
    const kv = new FakeKV();
    kv.store.set('promo:from:caller-1', '2');
    const over = install({ promote: { fans: ['fan-a'] } });
    expect((await promote(promo, { PUSH_KV: kv })).status).toBe(429);
    expect(kv.store.get('promo:from:caller-1')).toBe('2');
    expect(over.promoteCommits).toEqual([]);

    const unreadable = install({ promote: { queryStatus: 503 } });
    expect((await promote(promo)).status).toBe(500);
    expect(unreadable.promoteCommits).toEqual([]);

    const failed = install({ promote: { fans: ['fan-a'], commitStatus: 500 } });
    expect((await promote(promo)).status).toBe(500);
    expect(failed.promoteCommits).toHaveLength(1); // attempted, refused: no pushes
    expect(failed.messages).toEqual([]);
  });
});

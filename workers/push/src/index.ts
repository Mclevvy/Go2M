/**
 * POST /push — FCM + Huawei Push Kit sender for go2m-71c83.
 *
 * Verifies the caller's Firebase ID token against Google's JWKS, loads the
 * recipient's device docs from Firestore REST, sends one push per device via
 * FCM HTTP v1 (platform 'android') or Huawei Push Kit (platform 'huawei'),
 * and prunes the dead ones. Nothing logged here may carry a token, a message
 * body or the recipient — codes and statuses only.
 *
 * POST /identity — the restaurant side resolves the real name/photo behind its
 * own conversation ids: users/{uid}.fullName for the name, the Firebase Auth
 * record for the photo. firestore.rules are the CLIENT boundary — the customer's
 * own device stamps these fields — while this route resolves them with its
 * service account, on the owner's behalf, when it has not. Same token gate,
 * same logging rule.
 *
 * POST /reservation-ack — the restaurant's one thank-you into the thread with
 * the customer who just booked. firestore.rules pin a message's senderUid to the
 * signed-in client, so this greeting can only be written with the service
 * account. Best-effort by design: every skip is 200 { sent: false }, never a
 * throw, and nothing logged but codes.
 *
 * POST /recount-rating — recomputes rating/ratingCount from the reviews. Clients
 * may not write the aggregate (a tampered app could skew any listing's score),
 * so the same service account derives it from the source documents.
 *
 * POST /promote — the owner's promotion lands in the inbox of every customer who
 * favourited the listing, and a push follows. users/{uid}/favorites is owner-read
 * only in firestore.rules, so a client cannot enumerate the fans: the
 * collection-group query runs here, with the service account. Same token gate,
 * codes only.
 *
 * Secrets (never in the repo): FCM_SERVICE_ACCOUNT_JSON and FCM_PROJECT_ID are
 * required. HUAWEI_APP_ID and HUAWEI_APP_SECRET are optional and dormant: with
 * either unset, huawei-platform devices are skipped (not sent, not pruned).
 */

export interface KVBinding {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface Env {
  PUSH_KV: KVBinding;
  FCM_PROJECT_ID: string;
  FCM_SERVICE_ACCOUNT_JSON: string;
  HUAWEI_APP_ID: string;
  HUAWEI_APP_SECRET: string;
  ALLOWED_ORIGINS: string;
}

export type PushKind = 'review' | 'reply' | 'listing' | 'promotion' | 'system' | 'reservation' | 'message';

const KINDS: PushKind[] = ['review', 'reply', 'listing', 'promotion', 'system', 'reservation', 'message'];
const CAP = 20; // pushes per recipient per hour
const CAP_CALLER = 200; // pushes per authenticated caller per hour, across recipients
const CAP_PROMOTION = 5; // the hard-capped subset, same hour
const TTL = 3600; // counter lifetime in seconds
const PAGE = 300; // Firestore devices list page size, also the "too many devices" bound
const LIMITS: [string, number][] = [
  ['title', 120],
  ['body', 400],
  ['link', 200],
];

/** FCM considers these statuses a dead token: stop sending, prune the doc. */
const FCM_DEAD = new Set(['UNREGISTERED', 'NOT_FOUND', 'REGISTRATION_TOKEN_NOT_REGISTERED']);
/** Huawei Push Kit's "all tokens are invalid": the only code that may prune a device. */
const HUAWEI_DEAD = new Set(['80300007']); // structure/expiry errors must never delete a device

const JWKS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const SCOPES = 'https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit';
const enc = encodeURIComponent;
const rsassa = { name: 'RSASSA-PKCS1-v1_5' } as const;

const codeOf = (e: unknown) => (e as Error)?.message ?? 'unknown';
/** Network errors carry the request URL in their message; log only a code. */
const safeCode = (e: unknown) => (e instanceof TypeError ? 'network' : codeOf(e));

// CORS guards the browser only: the native app sends no Origin and never
// preflights. An origin that is not on the list gets no header at all, which the
// browser reads as "not allowed"; the Bearer token is the auth either way.
const DEFAULT_ORIGINS = 'https://localhost,http://localhost:8100,http://localhost:4200,capacitor://localhost';
const allowedOrigin = (request: Request, env: Env) => {
  const origin = request.headers.get('Origin') ?? '';
  const list = (env.ALLOWED_ORIGINS || DEFAULT_ORIGINS).split(',').map(o => o.trim()).filter(Boolean);
  return list.includes(origin) ? origin : '';
};

const CORS = {
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-max-age': '600',
};
const cors = (origin: string) => (origin ? { ...CORS, 'access-control-allow-origin': origin } : CORS);
const json = (status: number, body: object, origin = '') => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...cors(origin) } });
const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uText = (text: string) => b64u(new TextEncoder().encode(text));
const decode = (part: string) => Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

// ---------- ID token verification (Google JWKS) ----------

type Jwk = JsonWebKey & { kid?: string };

const JWKS_TTL = 3_600_000; // 1h

let jwks: Promise<{ keys: Jwk[] }> | null = null;
let jwksAt = 0;

const fetchJwks = (): Promise<{ keys: Jwk[] }> => fetch(JWKS).then((res) => res.json());
const jwksOnce = (): Promise<{ keys: Jwk[] }> => {
  if (!jwks || Date.now() - jwksAt > JWKS_TTL) {
    jwksAt = Date.now();
    jwks = fetchJwks().catch(e => {
      jwks = null;
      throw e;
    });
  }
  return jwks;
};

async function googleKey(kid: string): Promise<CryptoKey> {
  const cached = await jwksOnce();
  const found = cached.keys.find(k => k.kid === kid) ?? (await jwksOnce()).keys.find(k => k.kid === kid);
  if (!found) throw new Error('unknown_kid');
  return crypto.subtle.importKey('jwk', found, { ...rsassa, hash: 'SHA-256' }, false, ['verify']);
}

async function verifyIdToken(header: string | null, project: string): Promise<string> {
  if (!header?.startsWith('Bearer ')) throw new Error('missing_token');
  const parts = header.slice(7).split('.');
  if (parts.length !== 3) throw new Error('malformed_token');
  const [head, body, signature] = parts;
  const claims = JSON.parse(new TextDecoder().decode(decode(body)));
  if (claims.iss !== `https://securetoken.google.com/${project}`) throw new Error('bad_iss');
  if (claims.aud !== project) throw new Error('bad_aud');
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= Date.now()) throw new Error('expired');
  if (typeof claims.sub !== 'string' || !claims.sub) throw new Error('bad_sub');
  const { kid, alg } = JSON.parse(new TextDecoder().decode(decode(head)));
  if (alg !== 'RS256' || typeof kid !== 'string') throw new Error('bad_header');
  const valid = await crypto.subtle.verify({ ...rsassa }, await googleKey(kid), decode(signature), new TextEncoder().encode(`${head}.${body}`));
  if (!valid) throw new Error('bad_signature');
  return claims.sub;
}

// ---------- payload ----------

function invalid(payload: any): boolean {
  if (!payload || typeof payload !== 'object') return true;
  if (typeof payload.to !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(payload.to)) return true;
  if (!KINDS.includes(payload.kind)) return true;
  return LIMITS.some(([field, max]) => typeof payload[field] !== 'string' || payload[field].length > max);
}

// ---------- rate caps ----------

async function consume(kv: KVBinding, key: string, cap: number): Promise<boolean> {
  const used = Number((await kv.get(key)) ?? 0) || 0;
  if (used >= cap) return false;
  await kv.put(key, String(used + 1), { expirationTtl: TTL });
  return true;
}

// ---------- service account -> OAuth access token (FCM + Firestore) ----------

const accessTokens = new Map<string, { token: string; until: number }>();

async function accessToken(env: Env): Promise<string> {
  let key: { client_email: string; private_key: string };
  try {
    key = JSON.parse(env.FCM_SERVICE_ACCOUNT_JSON);
  } catch {
    throw new Error('sa_invalid');
  }
  const cached = accessTokens.get(key.client_email);
  if (cached && cached.until > Date.now() + 60_000) return cached.token;

  const now = Math.floor(Date.now() / 1000);
  const claim = `${b64uText(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64uText(
    JSON.stringify({ iss: key.client_email, scope: SCOPES, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }),
  )}`;
  const pem = key.private_key.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  const signer = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), c => c.charCodeAt(0)), { ...rsassa, hash: 'SHA-256' }, false, ['sign']);
  const signed = new Uint8Array(await crypto.subtle.sign({ ...rsassa }, signer, new TextEncoder().encode(claim)));
  const assertion = `${claim}.${b64u(signed)}`;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
  });
  if (!res.ok) throw new Error(`oauth_http_${res.status}`);
  const { access_token, expires_in } = (await res.json()) as { access_token: string; expires_in?: number };
  accessTokens.set(key.client_email, { token: access_token, until: ((now + (expires_in ?? 3600)) * 1000) });
  return access_token;
}

const bearer = async (env: Env) => ({ Authorization: `Bearer ${await accessToken(env)}` });

// ---------- Huawei OAuth (client credentials) ----------

const huaweiTokens = new Map<string, { token: string; until: number }>();

async function huaweiAccessToken(env: Env): Promise<string> {
  const cached = huaweiTokens.get(env.HUAWEI_APP_ID);
  if (cached && cached.until > Date.now() + 60_000) return cached.token;

  const res = await fetch('https://oauth-login.cloud.huawei.com/oauth2/v3/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_secret: env.HUAWEI_APP_SECRET,
      client_id: env.HUAWEI_APP_ID,
    }).toString(),
  });
  if (!res.ok) throw new Error(`huawei_oauth_http_${res.status}`);
  const { access_token, expires_in } = (await res.json()) as { access_token: string; expires_in?: number };
  const until = (Math.floor(Date.now() / 1000) + (expires_in ?? 3600)) * 1000;
  huaweiTokens.set(env.HUAWEI_APP_ID, { token: access_token, until });
  return access_token;
}

const huaweiBearer = async (env: Env) => ({ Authorization: `Bearer ${await huaweiAccessToken(env)}` });

// ---------- Firestore REST ----------

const FIRESTORE = 'https://firestore.googleapis.com/v1';
const DOCS = (env: Env) => `projects/${env.FCM_PROJECT_ID}/databases/(default)/documents`;
const deviceCollection = (env: Env, uid: string) => `${FIRESTORE}/${DOCS(env)}/users/${enc(uid)}/devices`;

async function listDevices(env: Env, uid: string): Promise<{ id: string; token: string; platform: string }[]> {
  const res = await fetch(`${deviceCollection(env, uid)}?pageSize=${PAGE}`, { headers: await bearer(env) });
  if (!res.ok) throw new Error(`devices_http_${res.status}`);
  const { documents = [] } = (await res.json()) as { documents?: any[] };
  if (documents.length >= PAGE) throw new Error('too_many_devices');
  return documents
    .map(doc => ({ id: String(doc.name ?? '').split('/').pop() ?? '', token: doc.fields?.token?.stringValue, platform: doc.fields?.platform?.stringValue ?? 'android' }))
    .filter(device => device.id && device.token);
}

async function deleteDevice(env: Env, uid: string, id: string): Promise<void> {
  const res = await fetch(`${deviceCollection(env, uid)}/${enc(id)}`, { method: 'DELETE', headers: await bearer(env) });
  if (!res.ok && res.status !== 404) throw new Error(`prune_http_${res.status}`);
}

const equals = (fieldPath: string, value: object) => ({ fieldFilter: { field: { fieldPath }, op: 'EQUAL', value } });
const atLeast = (fieldPath: string, iso: string) => ({ fieldFilter: { field: { fieldPath }, op: 'GREATER_THAN_OR_EQUAL', value: { timestampValue: iso } } });

const INBOX_WINDOW_MS = 15 * 60_000;

async function inboxBacked(env: Env, payload: any): Promise<boolean> {
  // The parent collection is named by the URL: the REST API rejects a `parent`
  // key inside structuredQuery.from.
  const res = await fetch(`${FIRESTORE}/${DOCS(env)}/users/${enc(payload.to)}:runQuery`, {
    method: 'POST',
    headers: { ...(await bearer(env)), 'content-type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'notifications' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              equals('kind', { stringValue: payload.kind }),
              equals('link', { stringValue: payload.link }),
              equals('read', { booleanValue: false }),
              atLeast('createdAt', new Date(Date.now() - INBOX_WINDOW_MS).toISOString()),
            ],
          },
        },
        limit: 1,
      },
    }),
  });
  if (!res.ok) throw new Error(`inbox_http_${res.status}`);
  return parseStream(await res.text()).some(row => row?.document);
}

function parseStream(text: string): any[] {
  const rows: any[] = [];
  let depth = 0;
  let start = 0;
  let quoted = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{' && depth++ === 0) start = i;
    else if (char === '}' && --depth === 0) rows.push(JSON.parse(text.slice(start, i + 1)));
  }
  return rows;
}

// ---------- identity (restaurant side) ----------

const CAP_IDENTITY = 60; // identity lookups per authenticated caller per hour
const CAP_IDENTITY_IDS = 600; // per caller per hour, one unit per thread actually resolved
const ID_PAGE = 20; // ids accepted per /identity request
const ID_RE = /^[A-Za-z0-9_-]{1,200}$/; // conversation id charset: enough for uid_uid, no path tricks
const MAX_PHOTO = 800;

/** users/{uid}.fullName clamped like the client's reviewAuthorName: the rules cap it at 80. */
const clampName = (name: unknown) => String(name ?? '').trim().slice(0, 80);

/** Mirrors allowedPhoto() in firestore.rules: our own bucket or a Google account avatar. */
const ALLOWED_PHOTO = /^https:\/\/(?:uehhmoxxzdnyorgibwva\.supabase\.co\/storage\/v1\/object\/public\/go2m-photos\/|lh[0-9]\.googleusercontent\.com\/)\S*$/;

/**
 * The customer's name from users/{uid}. null when the read failed or the field
 * is absent/blank: like the photo below, an unknown value is left alone so a
 * later call retries it — neither a transient failure nor a schema drift may
 * stamp a permanent '' over a stored name.
 */
async function loadName(env: Env, uid: string): Promise<string | null> {
  const res = await fetch(`${FIRESTORE}/${DOCS(env)}/users/${enc(uid)}`, { headers: await bearer(env) });
  if (!res.ok) throw new Error(`user_http_${res.status}`);
  const doc = (await res.json()) as any;
  const value = doc?.fields?.fullName?.stringValue;
  return typeof value === 'string' && value.trim() ? clampName(value) : null;
}

/**
 * The customer's photo from the Firebase Auth record: '' when the account has
 * a present but disallowed URL, null when the lookup failed or the record has
 * no photo at all (unknown, not empty — the field is left for a retry, so a
 * schema drift cannot overwrite a good stored value).
 */
async function loadPhoto(env: Env, uid: string): Promise<string | null> {
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${env.FCM_PROJECT_ID}/accounts:lookup`, {
    method: 'POST',
    headers: { ...(await bearer(env)), 'content-type': 'application/json' },
    body: JSON.stringify({ localId: [uid] }),
  });
  if (!res.ok) throw new Error(`auth_http_${res.status}`);
  const { users = [] } = (await res.json()) as { users?: { photoUrl?: string }[] };
  const url = users[0]?.photoUrl;
  if (url === undefined || url === null) return null;
  return typeof url === 'string' && url.length <= MAX_PHOTO && ALLOWED_PHOTO.test(url) ? url : '';
}

/**
 * `updateTime` is the checkpoint from the preceding read: a concurrent write
 * since then makes the PATCH 412, which skips the id like any other non-OK.
 */
async function patchThread(env: Env, id: string, writes: Record<string, string>, updateTime?: string): Promise<void> {
  const paths = Object.keys(writes);
  const params = new URLSearchParams(paths.map(p => ['updateMask.fieldPaths', p]));
  if (updateTime) params.set('currentDocument.updateTime', updateTime);
  const res = await fetch(`${FIRESTORE}/${DOCS(env)}/conversations/${enc(id)}?${params}`, {
    method: 'PATCH',
    headers: { ...(await bearer(env)), 'content-type': 'application/json' },
    body: JSON.stringify({ fields: Object.fromEntries(paths.map(p => [p, { stringValue: writes[p] }])) }),
  });
  if (!res.ok) throw new Error(`patch_http_${res.status}`);
}

/**
 * POST /identity — resolves the customers behind the caller's own threads. The
 * only legitimate caller is the restaurant asking about its own thread (the
 * customer's own app stamps itself), so the thread's restaurantId is checked
 * before either source is read. Logs and errors carry codes and counts only —
 * never an id, a uid, a name or a photo URL.
 */
async function identity(request: Request, env: Env, origin: string): Promise<Response> {
  let caller: string;
  try {
    caller = await verifyIdToken(request.headers.get('Authorization'), env.FCM_PROJECT_ID);
  } catch {
    return json(401, { error: 'unauthorized' }, origin);
  }
  // The rules' isEnabled() blocks a suspended account everywhere else; an admin
  // cannot revoke an already-issued token, so this route has to check for itself.
  const suspended = await isSuspended(env, caller);
  if (suspended === null) return json(500, { error: 'upstream' }, origin);
  if (suspended) return json(403, { error: 'suspended' }, origin);

  if (!env.FCM_PROJECT_ID || !env.FCM_SERVICE_ACCOUNT_JSON) {
    console.warn('[identity] missing FCM_PROJECT_ID / FCM_SERVICE_ACCOUNT_JSON');
    return json(500, { error: 'misconfigured' }, origin);
  }

  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return json(400, { error: 'bad_payload' }, origin);
  }
  // Deduped before validation: duplicate ids must not buy the same work twice.
  const ids: string[] = Array.isArray(payload?.ids)
    ? [...new Set<string>(payload.ids.filter((id: unknown): id is string => typeof id === 'string'))]
    : [];
  if (!ids.length || ids.length > ID_PAGE || !ids.every(id => typeof id === 'string' && ID_RE.test(id))) {
    return json(400, { error: 'bad_payload' }, origin);
  }
  if (!(await consume(env.PUSH_KV, `identity:from:${caller}`, CAP_IDENTITY))) return json(429, { error: 'rate_limited' }, origin);

  const resolved: Record<string, { name: string; photo: string }> = {};
  for (const id of ids) {
    // One unit per thread actually resolved: stopping early returns the ids
    // already done, never a 429 in the middle of a batch.
    if (!(await consume(env.PUSH_KV, `identity:id:${caller}`, CAP_IDENTITY_IDS))) break;
    let fields: any;
    let updateTime: string | undefined;
    try {
      const res = await fetch(`${FIRESTORE}/${DOCS(env)}/conversations/${enc(id)}`, { headers: await bearer(env) });
      if (!res.ok) continue; // missing or unreadable: skip this id, never the request
      const doc = (await res.json()) as any;
      fields = doc?.fields ?? {};
      updateTime = typeof doc?.updateTime === 'string' ? doc.updateTime : undefined;
    } catch (e) {
      console.warn('[identity] conversation read failed', safeCode(e));
      continue;
    }
    // Not the caller's own thread: never read the sources, never write, never
    // appear in the response.
    if (fields.restaurantId?.stringValue !== caller) continue;
    const customerId = fields.customerId?.stringValue;
    if (typeof customerId !== 'string' || !customerId) continue;

    const name = await loadName(env, customerId).catch(e => { console.warn('[identity] name lookup failed', safeCode(e)); return null; });
    const photo = await loadPhoto(env, customerId).catch(e => { console.warn('[identity] auth lookup failed', safeCode(e)); return null; });
    const writes: Record<string, string> = {};
    if (name !== null && name !== fields.customerName?.stringValue) writes.customerName = name;
    if (photo !== null && photo !== fields.customerPhoto?.stringValue) writes.customerPhoto = photo;
    let wrote = true;
    if (Object.keys(writes).length) {
      wrote = await patchThread(env, id, writes, updateTime).then(() => true, e => { console.warn('[identity] patch failed', safeCode(e)); return false; });
    }
    // The values now on the doc: a refused PATCH leaves the stored ones.
    const storedName: string | undefined = fields.customerName?.stringValue;
    const storedPhoto: string | undefined = fields.customerPhoto?.stringValue;
    resolved[id] = {
      name: wrote && writes.customerName !== undefined ? writes.customerName : storedName ?? '',
      photo: wrote && writes.customerPhoto !== undefined ? writes.customerPhoto : storedPhoto ?? '',
    };
  }
  return json(200, resolved, origin);
}

// ---------- reservation ack (restaurant side) ----------

// Reservation greetings per authenticated caller per hour. Consumed before the
// ownership/idempotency checks, so an attempt answering {sent:false} counts too:
// this is a spending cap on the caller, not a count of greetings delivered.
const CAP_ACK = 120;
const MIN_PARTY = 1; // mirrors place.model's MIN_PARTY_SIZE
const MAX_PARTY = 20; // mirrors place.model's MAX_PARTY_SIZE

/**
 * The one greeting the restaurant sends, with the table clause only when the
 * stored partySize is a number in 1..20. One const, so the wording lives once.
 */
export const RESERVATION_ACK_TEXT = (party: unknown): string =>
  typeof party === 'number' && Number.isInteger(party) && party >= MIN_PARTY && party <= MAX_PARTY
    ? `Thank you for your reservation! We're happy you chose us — we'll confirm your table for ${party} shortly.`
    : `Thank you for your reservation! We're happy you chose us — we'll confirm your table shortly.`;

/** One document read as its REST body; null on a non-OK answer or a network failure. */
async function readDoc(env: Env, path: string): Promise<any | null> {
  try {
    const res = await fetch(`${FIRESTORE}/${DOCS(env)}/${path}`, { headers: await bearer(env) });
    return res.ok ? await res.json() : null;
  } catch (e) {
    console.warn('[reservation-ack] read failed', safeCode(e));
    return null;
  }
}

/**
 * A PATCH carrying its own field mask: only the masked fields are written, and a
 * document that does not exist yet is created from exactly those. Never a
 * mask-less PATCH — that replaces the document and would delete `participants`.
 */
async function patchFields(env: Env, path: string, fields: Record<string, object>): Promise<boolean> {
  const paths = Object.keys(fields);
  // A mask-less PATCH replaces the document (it would delete participants): never send one.
  if (!paths.length) return false;
  const params = new URLSearchParams(paths.map(p => ['updateMask.fieldPaths', p]));
  const res = await fetch(`${FIRESTORE}/${DOCS(env)}/${path}?${params}`, {
    method: 'PATCH',
    headers: { ...(await bearer(env)), 'content-type': 'application/json' },
    body: JSON.stringify({ fields }),
  }).catch(e => {
    console.warn('[reservation-ack] write failed', safeCode(e));
    return null;
  });
  return res?.ok === true;
}

/**
 * The conversation read, with 404 kept distinct from every other refusal.
 * A transient read failure must never rewrite an existing thread: only a real
 * 404 takes the create branch, anything else stops the summary.
 */
async function threadState(env: Env, path: string): Promise<'ok' | 'missing' | 'failed'> {
  try {
    const res = await fetch(`${FIRESTORE}/${DOCS(env)}/${path}`, { headers: await bearer(env) });
    return res.ok ? 'ok' : res.status === 404 ? 'missing' : 'failed';
  } catch (e) {
    console.warn('[reservation-ack] read failed', safeCode(e));
    return 'failed';
  }
}

/**
 * POST /reservation-ack — the restaurant greets the customer in their thread
 * right after a booking. Only the customer's own booking may be greeted (the
 * document's customerUid must be the caller), a booking the restaurant refused
 * or the customer withdrew is never thanked, and the message id IS the
 * reservation id, so a retry finds the greeting and stops — `read` is never
 * flipped back. Every skip is 200 { sent: false }: a greeting is never worth a
 * failed booking. Codes only, never an id or a uid.
 */
async function reservationAck(request: Request, env: Env, origin: string): Promise<Response> {
  let caller: string;
  try {
    caller = await verifyIdToken(request.headers.get('Authorization'), env.FCM_PROJECT_ID);
  } catch {
    return json(401, { error: 'unauthorized' }, origin);
  }
  // Same gate as /identity: isEnabled() cannot revoke an already-issued token,
  // and a profile read that is neither OK nor 404 fails closed.
  const suspended = await isSuspended(env, caller);
  if (suspended === null) return json(500, { error: 'upstream' }, origin);
  if (suspended) return json(403, { error: 'suspended' }, origin);
  if (!env.FCM_PROJECT_ID || !env.FCM_SERVICE_ACCOUNT_JSON) {
    console.warn('[reservation-ack] missing FCM_PROJECT_ID / FCM_SERVICE_ACCOUNT_JSON');
    return json(500, { error: 'misconfigured' }, origin);
  }

  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return json(400, { error: 'bad_payload' }, origin);
  }
  const { restaurantId, reservationId } = payload ?? {};
  if (typeof restaurantId !== 'string' || !ID_RE.test(restaurantId)
    || typeof reservationId !== 'string' || !ID_RE.test(reservationId)) {
    return json(400, { error: 'bad_payload' }, origin);
  }
  if (!(await consume(env.PUSH_KV, `reservation-ack:from:${caller}`, CAP_ACK))) return json(429, { error: 'rate_limited' }, origin);

  const skip = () => json(200, { sent: false }, origin);
  try {
    const fields = (await readDoc(env, `restaurants/${enc(restaurantId)}/reservations/${enc(reservationId)}`))?.fields;
    // The document alone decides: only the customer who made this booking is greeted.
    if (fields?.customerUid?.stringValue !== caller) return skip();
    const status = fields?.status?.stringValue;
    if (status === 'declined' || status === 'cancelled') return skip();

    const conversationId = `${caller}_${restaurantId}`;
    // The message id IS the reservation id: a retry finds the greeting and stops.
    if (await readDoc(env, `conversations/${enc(conversationId)}/messages/${enc(reservationId)}`)) return skip();

    const text = RESERVATION_ACK_TEXT(Number(fields?.partySize?.integerValue));
    const now = new Date().toISOString();
    // Message first, like the client's own sendMessage: a failed message write
    // must leave nothing behind, and the summary may never quote a message that
    // was never stored. Accepted limit: the greeting goes out while the booking
    // is `pending` and is never retracted — the rules forbid message deletes —
    // so a booking the owner later declines or cancels keeps its greeting.
    if (!(await patchFields(env, `conversations/${enc(conversationId)}/messages/${enc(reservationId)}`, {
      text: { stringValue: text },
      senderUid: { stringValue: restaurantId },
      senderRole: { stringValue: 'restaurant' },
      read: { booleanValue: false },
      createdAt: { timestampValue: now },
    }))) return skip();

    const thread = await threadState(env, `conversations/${enc(conversationId)}`);
    if (thread === 'failed') return skip();
    const summary = {
      lastMessage: { stringValue: text },
      lastMessageAt: { timestampValue: now },
      updatedAt: { timestampValue: now },
    };
    let summarized: boolean;
    if (thread === 'ok') {
      summarized = await patchFields(env, `conversations/${enc(conversationId)}`, summary);
    } else {
      // The exact shape the client's getOrCreateConversation writes (arrayValue /
      // stringValue is Firestore's canonical proto3 JSON on the wire — the serialized
      // shape a rules-side check never sees). customerPhoto is left to the owner's
      // /identity pass, the name only when usable.
      const stored = fields?.customerName?.stringValue;
      const name = typeof stored === 'string' ? clampName(stored) : '';
      const created: Record<string, object> = {
        customerId: { stringValue: caller },
        restaurantId: { stringValue: restaurantId },
        participants: { arrayValue: { values: [{ stringValue: caller }, { stringValue: restaurantId }] } },
        ...summary,
      };
      if (name) created.customerName = { stringValue: name };
      summarized = await patchFields(env, `conversations/${enc(conversationId)}`, created);
    }
    // If the summary write fails here the message is already stored under this
    // reservation's id (the idempotency key), so a retry skips and the thread's
    // inbox preview can stay stale until the next message: accepted residue —
    // the reverse order was worse, a preview quoting a message that never existed.
    if (!summarized) return skip();
    return json(200, { sent: true }, origin);
  } catch (e) {
    console.warn('[reservation-ack] failed', safeCode(e));
    return skip();
  }
}

// ---------- FCM HTTP v1 ----------

async function fcmSend(env: Env, device: { token: string }, payload: any): Promise<'sent' | 'dead' | 'failed'> {
  let res: Response;
  try {
    res = await fetch(`https://fcm.googleapis.com/v1/projects/${env.FCM_PROJECT_ID}/messages:send`, {
      method: 'POST',
      headers: { ...(await bearer(env)), 'content-type': 'application/json' },
      body: JSON.stringify({
        message: {
          token: device.token,
          notification: { title: payload.title, body: payload.body },
          data: { kind: payload.kind, link: payload.link },
          android: { priority: 'high' },
        },
      }),
    });
  } catch (e) {
    console.warn('[push] fcm unreachable', codeOf(e));
    return 'failed';
  }
  if (res.ok) return 'sent';
  const { status, code } = await fcmError(res);
  if (FCM_DEAD.has(status) || FCM_DEAD.has(code)) return 'dead';
  console.warn('[push] fcm send failed', res.status, code);
  return 'failed';
}

async function fcmError(res: Response): Promise<{ status: string; code: string }> {
  const error = ((await res.json().catch(() => ({}))) as any)?.error ?? {};
  const code = error.details?.find((d: any) => typeof d?.errorCode === 'string')?.errorCode ?? 'UNKNOWN';
  return { status: typeof error.status === 'string' ? error.status : 'UNKNOWN', code };
}

// ---------- Huawei Push Kit ----------

const HUAWEI_PUSH = (appId: string) => `https://push-api.cloud.huawei.com/v1/${appId}/messages:send`;

async function huaweiSend(env: Env, device: { token: string }, payload: any): Promise<'sent' | 'dead' | 'failed'> {
  let res: Response;
  try {
    res = await fetch(HUAWEI_PUSH(env.HUAWEI_APP_ID), {
      method: 'POST',
      headers: { ...(await huaweiBearer(env)), 'content-type': 'application/json' },
      body: JSON.stringify({
        validate_only: false,
        message: {
          token: [device.token],
          android: {
            notification: { title: payload.title, body: payload.body },
            // Push Kit requires data as a JSON string, not an object.
            data: JSON.stringify({ kind: payload.kind, link: payload.link }),
          },
        },
      }),
    });
  } catch (e) {
    console.warn('[push] huawei unreachable', codeOf(e));
    return 'failed';
  }
  const code = await huaweiError(res);
  if (res.ok && code === '80000000') return 'sent';
  if (HUAWEI_DEAD.has(code)) return 'dead';
  console.warn('[push] huawei send failed', res.status, code);
  return 'failed';
}

/** Huawei answers { code, msg, requestId } at the top level; 'UNKNOWN' when unparseable. */
async function huaweiError(res: Response): Promise<string> {
  const body = ((await res.json().catch(() => ({}))) as any) ?? {};
  return typeof body.code === 'string' ? body.code : 'UNKNOWN';
}

// ---------- rating recount ----------

const CAP_RECOUNT = 60; // recounts per authenticated caller per hour
const MAX_REVIEWS = 300; // bounded: the aggregate is derived from at most this many reviews
const RID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * POST /recount-rating { restaurantId } — recomputes rating/ratingCount from the
 * reviews with the service account, because firestore.rules no longer let a
 * client write that aggregate (any signed-in user could rewrite any listing's
 * score). Authorization: the listing owner, or a caller who actually reviewed it.
 * Best-effort from the client's point of view: the review itself is already saved.
 */
async function recountRating(request: Request, env: Env, origin: string): Promise<Response> {
  let caller: string;
  try {
    caller = await verifyIdToken(request.headers.get('Authorization'), env.FCM_PROJECT_ID);
  } catch {
    return json(401, { error: 'unauthorized' }, origin);
  }
  if (!env.FCM_PROJECT_ID || !env.FCM_SERVICE_ACCOUNT_JSON) {
    console.warn('[recount] missing FCM_PROJECT_ID / FCM_SERVICE_ACCOUNT_JSON');
    return json(500, { error: 'misconfigured' }, origin);
  }
  const suspended = await isSuspended(env, caller);
  if (suspended === null) return json(500, { error: 'upstream' }, origin);
  if (suspended) return json(403, { error: 'suspended' }, origin);

  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return json(400, { error: 'bad_payload' }, origin);
  }
  const rid = payload?.restaurantId;
  if (typeof rid !== 'string' || !RID_RE.test(rid)) return json(400, { error: 'bad_payload' }, origin);
  if (!(await consume(env.PUSH_KV, `rating:from:${caller}`, CAP_RECOUNT))) {
    return json(429, { error: 'rate_limited' }, origin);
  }

  // Reviews can live under a listing document that does not exist, and the
  // aggregate PATCH would then create a shell listing that the rules' own create
  // gate forbids. Prove the listing exists before writing anything.
  const listing = await fetch(`${FIRESTORE}/${DOCS(env)}/restaurants/${enc(rid)}`, { headers: await bearer(env) })
    .catch(e => {
      console.warn('[recount] listing read failed', safeCode(e));
      return null;
    });
  if (listing?.status === 404) return json(404, { error: 'not_found' }, origin);
  if (!listing?.ok) return json(500, { error: 'upstream' }, origin);

  if (caller !== rid) {
    // Not the owner: the caller must have a review of this listing, or its
    // users/{uid}/myReviews/{rid} pointer. During account deletion the review is
    // removed before this recount, and the pointer is the only proof left; it
    // grants no new capability — any signed-in customer may review any listing.
    const own = await fetch(
      `${FIRESTORE}/${DOCS(env)}/restaurants/${enc(rid)}/reviews/${enc(caller)}`,
      { headers: await bearer(env) },
    ).catch(e => {
      console.warn('[recount] review read failed', safeCode(e));
      return null;
    });
    if (!own?.ok) {
      const pointer = await fetch(
        `${FIRESTORE}/${DOCS(env)}/users/${enc(caller)}/myReviews/${enc(rid)}`,
        { headers: await bearer(env) },
      ).catch(e => {
        console.warn('[recount] myReviews read failed', safeCode(e));
        return null;
      });
      if (!pointer?.ok) return json(403, { error: 'forbidden' }, origin);
    }
  }

  let body: any;
  try {
    const res = await fetch(
      `${FIRESTORE}/${DOCS(env)}/restaurants/${enc(rid)}/reviews?pageSize=${MAX_REVIEWS}&mask.fieldPaths=rating`,
      { headers: await bearer(env) },
    );
    if (!res.ok) return json(500, { error: 'upstream' }, origin);
    body = await res.json();
  } catch (e) {
    console.warn('[recount] reviews read failed', safeCode(e));
    return json(500, { error: 'upstream' }, origin);
  }

  const ratings: number[] = (body?.documents ?? [])
    .map((d: any) => Number(d?.fields?.rating?.integerValue ?? d?.fields?.rating?.doubleValue))
    .filter((n: number) => Number.isFinite(n) && n >= 1 && n <= 5);
  const count = ratings.length;
  const rating = count ? Math.round((ratings.reduce((a, b) => a + b, 0) / count) * 10) / 10 : 0;

  const written = await patchFields(env, `restaurants/${enc(rid)}`, {
    rating: { doubleValue: rating },
    ratingCount: { integerValue: String(count) },
  });
  if (!written) return json(500, { error: 'upstream' }, origin);
  return json(200, { rating, count }, origin);
}

// ---------- promotion fan-out ----------

const CAP_PROMO = 2; // promotions per owner per hour
// consume() is a non-atomic read-then-put, so a same-window burst can pass the
// cap; accepted because each pass is bounded to MAX_FANS inbox docs and one push
// per fan, and an atomic counter needs a Durable Object.
// Bounded like MAX_REVIEWS, and honest about the real cost: one push target per
// fan keeps a 20-fan request inside the Workers free-plan 50-subrequest budget
// (~46 worst case); multi-device fan-out needs a queue.
const MAX_FANS = 20;
const FAN_SLICE = 5; // recipients pushed concurrently, to bound per-isolate CPU

/**
 * POST /promote { restaurantId, title, body } — the owner's promotion is written
 * into every favouriter's inbox and pushed. The listing id IS the owner uid, so
 * nobody promotes another restaurant. Clients cannot enumerate favouriters, so
 * the collection-group query runs here with the service account. Codes only:
 * never a uid, a title or a body.
 */
async function promote(request: Request, env: Env, origin: string): Promise<Response> {
  let caller: string;
  try {
    caller = await verifyIdToken(request.headers.get('Authorization'), env.FCM_PROJECT_ID);
  } catch {
    return json(401, { error: 'unauthorized' }, origin);
  }
  if (!env.FCM_PROJECT_ID || !env.FCM_SERVICE_ACCOUNT_JSON) {
    console.warn('[promote] missing FCM_PROJECT_ID / FCM_SERVICE_ACCOUNT_JSON');
    return json(500, { error: 'misconfigured' }, origin);
  }
  const suspended = await isSuspended(env, caller);
  if (suspended === null) return json(500, { error: 'upstream' }, origin);
  if (suspended) return json(403, { error: 'suspended' }, origin);

  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return json(400, { error: 'bad_payload' }, origin);
  }
  const { restaurantId: rid, title, body } = payload ?? {};
  // Same caps as the /push LIMITS table.
  if (typeof rid !== 'string' || !RID_RE.test(rid)
    || typeof title !== 'string' || !title.trim() || title.length > 120
    || typeof body !== 'string' || !body.trim() || body.length > 400) {
    return json(400, { error: 'bad_payload' }, origin);
  }
  if (caller !== rid) return json(403, { error: 'forbidden' }, origin);
  if (!(await consume(env.PUSH_KV, `promo:from:${caller}`, CAP_PROMO))) return json(429, { error: 'rate_limited' }, origin);

  // Same reason as /recount-rating: a promotion must never create a shell listing.
  const listing = await fetch(`${FIRESTORE}/${DOCS(env)}/restaurants/${enc(rid)}`, { headers: await bearer(env) })
    .catch(e => {
      console.warn('[promote] listing read failed', safeCode(e));
      return null;
    });
  if (listing?.status === 404) return json(404, { error: 'not_found' }, origin);
  if (!listing?.ok) return json(500, { error: 'upstream' }, origin);
  // A promotion must not advertise a listing customers cannot see. An absent
  // status is the documented legacy case, which the client treats as approved.
  const doc = (await listing.json().catch(() => null)) as any;
  if (doc === null) return json(500, { error: 'upstream' }, origin);
  const status = doc?.fields?.status?.stringValue;
  if (status !== undefined && status !== 'approved') return json(403, { error: 'forbidden' }, origin);

  let names: string[];
  try {
    const res = await fetch(`${FIRESTORE}/${DOCS(env)}:runQuery`, {
      method: 'POST',
      headers: { ...(await bearer(env)), 'content-type': 'application/json' },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'favorites', allDescendants: true }],
          where: equals('placeId', { stringValue: rid }),
          // One extra row is how "more fans exist than this promotion serves" is known.
          limit: MAX_FANS + 1,
        },
      }),
    });
    if (!res.ok) return json(500, { error: 'upstream' }, origin);
    names = parseStream(await res.text())
      .map(row => row?.document?.name)
      .filter((name: unknown): name is string => typeof name === 'string');
  } catch (e) {
    console.warn('[promote] favourites read failed', safeCode(e));
    return json(500, { error: 'upstream' }, origin);
  }

  const truncated = names.length > MAX_FANS;
  // The uid is the `users/{uid}` segment, matched rather than split by index.
  const uids = new Set<string>();
  for (const name of names.slice(0, MAX_FANS)) {
    const uid = name.match(/\/documents\/users\/([^/]+)\/favorites\/[^/]+$/)?.[1];
    if (uid && uid !== caller) uids.add(uid);
  }
  const fans = [...uids];

  const stamp = Date.now();
  const link = `/tabs/place/${rid}`;
  // Unique ids, so the upsert semantics are always a create and a retry never
  // collides with an earlier promotion's docs.
  const writes = fans.map((uid, i) => ({
    update: {
      name: `${DOCS(env)}/users/${enc(uid)}/notifications/promo-${stamp}-${i}`,
      fields: {
        to: { stringValue: uid },
        kind: { stringValue: 'promotion' },
        title: { stringValue: title },
        body: { stringValue: body },
        link: { stringValue: link },
        read: { booleanValue: false },
      },
    },
    updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
  }));

  // One :commit, never a request per recipient: all inbox docs land together,
  // and only then does the first push go out.
  if (writes.length) {
    const committed = await fetch(`${FIRESTORE}/${DOCS(env)}:commit`, {
      method: 'POST',
      headers: { ...(await bearer(env)), 'content-type': 'application/json' },
      body: JSON.stringify({ writes }),
    }).catch(e => {
      console.warn('[promote] commit failed', safeCode(e));
      return null;
    });
    if (!committed?.ok) return json(500, { error: 'upstream' }, origin);
  }

  let sent = 0;
  let pruned = 0;
  for (let i = 0; i < fans.length; i += FAN_SLICE) {
    await Promise.all(fans.slice(i, i + FAN_SLICE).map(async uid => {
      let devices: { id: string; token: string; platform: string }[];
      try {
        // One target per fan: a 300-doc page must never become 300 sends. Huawei
        // is dormant here like in /push: skipped, not sent, not pruned.
        devices = (await listDevices(env, uid)).filter(d => d.platform !== 'huawei').slice(0, 1);
      } catch (e) {
        console.warn('[promote] device load failed', safeCode(e));
        return;
      }
      for (const device of devices) {
        const outcome = await fcmSend(env, device, { kind: 'promotion', title, body, link });
        if (outcome === 'sent') sent++;
        else if (outcome === 'dead') {
          try { await deleteDevice(env, uid, device.id); pruned++; } catch (e) { console.warn('[promote] prune failed', safeCode(e)); }
        }
      }
    }));
  }
  return json(200, { recipients: fans.length, sent, pruned, truncated }, origin);
}

// ---------- handler ----------

/**
 * true = suspended, false = active (or no profile doc), null = unknown.
 * Users/{uid} is unreadable to other clients but this route uses the service
 * account, and an admin cannot revoke an already-issued ID token — so every
 * Worker route has to re-check `disabled` for itself. Unknown fails closed.
 */
async function isSuspended(env: Env, uid: string): Promise<boolean | null> {
  let profile: Response | null = null;
  try {
    profile = await fetch(`${FIRESTORE}/${DOCS(env)}/users/${enc(uid)}`, { headers: await bearer(env) });
  } catch (e) {
    console.warn('[push] profile read failed', safeCode(e));
  }
  if (!profile?.ok && profile?.status !== 404) return null;
  if (!profile?.ok) return false;
  const body = (await profile.json().catch(() => null)) as any;
  return body?.fields?.disabled?.booleanValue === true;
}

async function handle(request: Request, env: Env): Promise<Response> {
  const origin = allowedOrigin(request, env);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
  const path = new URL(request.url).pathname;
  if (path === '/identity' && request.method === 'POST') return identity(request, env, origin);
  if (path === '/reservation-ack' && request.method === 'POST') return reservationAck(request, env, origin);
  if (path === '/recount-rating' && request.method === 'POST') return recountRating(request, env, origin);
  if (path === '/promote' && request.method === 'POST') return promote(request, env, origin);
  if (request.method !== 'POST' || path !== '/push') return json(404, { error: 'not_found' }, origin);

  let caller: string;
  try {
    caller = await verifyIdToken(request.headers.get('Authorization'), env.FCM_PROJECT_ID);
  } catch {
    return json(401, { error: 'unauthorized' }, origin);
  }
  if (!env.FCM_PROJECT_ID || !env.FCM_SERVICE_ACCOUNT_JSON) {
    console.warn('[push] missing FCM_PROJECT_ID / FCM_SERVICE_ACCOUNT_JSON');
    return json(500, { error: 'misconfigured' }, origin);
  }
  const suspended = await isSuspended(env, caller);
  if (suspended === null) return json(500, { error: 'upstream' }, origin);
  if (suspended) return json(403, { error: 'suspended' }, origin);

  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return json(400, { error: 'bad_payload' }, origin);
  }
  if (invalid(payload)) return json(400, { error: 'bad_payload' }, origin);

  const uid: string = payload.to;
  // The caller's own budget is the cost gate: it is consumed even for a request
  // that the inbox check will refuse, so an authenticated account cannot pump
  // Firestore queries for free. The recipient's allowance is only consumed for a
  // real event — otherwise junk could silence someone else's notifications.
  const callerKey = `push:from:${caller}`;
  if (!(await consume(env.PUSH_KV, callerKey, CAP_CALLER))) return json(429, { error: 'rate_limited' }, origin);

  let backed: boolean;
  try {
    backed = await inboxBacked(env, payload);
  } catch (e) {
    console.warn('[push] inbox check failed', codeOf(e));
    return json(500, { error: 'upstream' }, origin);
  }
  if (!backed) return json(400, { error: 'bad_payload' }, origin);

  if (payload.kind === 'promotion' && !(await consume(env.PUSH_KV, `push:${uid}:promotion`, CAP_PROMOTION))) {
    return json(429, { error: 'rate_limited' }, origin);
  }
  if (!(await consume(env.PUSH_KV, `push:${uid}`, CAP))) return json(429, { error: 'rate_limited' }, origin);

  let devices: { id: string; token: string; platform: string }[];
  try {
    devices = await listDevices(env, uid);
  } catch (e) {
    console.warn('[push] device load failed', safeCode(e));
    return json(500, { error: 'upstream' }, origin);
  }

  // Split by platform so each device gets the push API it can actually receive.
  // Huawei stays dormant until both of its secrets exist; without them its
  // devices are skipped — not sent, not failed, not pruned.
  const huawei = devices.filter(d => d.platform === 'huawei');
  const huaweiReady = Boolean(env.HUAWEI_APP_ID && env.HUAWEI_APP_SECRET);
  if (!huaweiReady && huawei.length) console.warn('[push] huawei secrets unset, skipped huawei devices', huawei.length);
  const fcmDevices = devices.filter(d => d.platform !== 'huawei');
  const huaweiDevices = huaweiReady ? huawei : [];

  let sent = 0;
  let pruned = 0;
  for (const device of fcmDevices) {
    const outcome = await fcmSend(env, device, payload);
    if (outcome === 'sent') sent++;
    else if (outcome === 'dead') {
      try { await deleteDevice(env, uid, device.id); pruned++; } catch (e) { console.warn('[push] prune failed', safeCode(e)); }
    }
  }
  for (const device of huaweiDevices) {
    const outcome = await huaweiSend(env, device, payload);
    if (outcome === 'sent') sent++;
    else if (outcome === 'dead') {
      try { await deleteDevice(env, uid, device.id); pruned++; } catch (e) { console.warn('[push] prune failed', safeCode(e)); }
    }
  }
  return json(200, { sent, pruned }, origin);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handle(request, env);
    } catch (e) {
      console.warn('[push] unhandled', codeOf(e));
      return json(500, { error: 'upstream' }, allowedOrigin(request, env));
    }
  },
};

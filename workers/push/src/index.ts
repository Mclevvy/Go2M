/**
 * POST /push — FCM sender for go2m-71c83.
 *
 * Verifies the caller's Firebase ID token against Google's JWKS, loads the
 * recipient's device docs from Firestore REST, sends one FCM HTTP v1 message
 * per device and prunes the dead ones. Nothing logged here may carry a token,
 * a message body or the recipient — codes and statuses only.
 *
 * Secrets (never in the repo): FCM_SERVICE_ACCOUNT_JSON, FCM_PROJECT_ID.
 */

/** Structural stand-in for the Workers KV binding; no types package needed. */
export interface KVBinding {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface Env {
  PUSH_KV: KVBinding;
  FCM_PROJECT_ID: string;
  FCM_SERVICE_ACCOUNT_JSON: string;
}

export type PushKind = 'review' | 'reply' | 'listing' | 'promotion' | 'system' | 'report' | 'reservation';

/** Mirrors NotificationKind in src/app/models/notification.model.ts. */
const KINDS: PushKind[] = ['review', 'reply', 'listing', 'promotion', 'system', 'report', 'reservation'];
const CAP = 20; // pushes per recipient per hour
const CAP_PROMOTION = 5; // the hard-capped subset, same hour
const TTL = 3600; // counter lifetime in seconds
const LIMITS: [string, number][] = [
  ['title', 120],
  ['body', 400],
  ['link', 200],
];
const MAX_UID = 128; // Firestore document-name limit
const DEAD = new Set(['UNREGISTERED', 'NOT_FOUND', 'REGISTRATION_TOKEN_NOT_REGISTERED']);

const JWKS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const SCOPES = 'https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore';
const enc = encodeURIComponent;
const rsassa = { name: 'RSASSA-PKCS1-v1_5' } as const;

/** Every error we throw or surface is one of these short codes — never user data. */
const codeOf = (e: unknown) => (e as Error)?.message ?? 'unknown';

const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uText = (text: string) => b64u(new TextEncoder().encode(text));
const decode = (part: string) => Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

// ---------- ID token verification (Google JWKS) ----------

type Jwk = JsonWebKey & { kid?: string };

let jwks: Promise<{ keys: Jwk[] }> | null = null;

const fetchJwks = (): Promise<{ keys: Jwk[] }> => fetch(JWKS).then((res) => res.json());
const jwksOnce = (): Promise<{ keys: Jwk[] }> => {
  jwks ??= fetchJwks().catch(e => {
    jwks = null; // a failed fetch must not stick and 401 every later request
    throw e;
  });
  return jwks;
};

async function googleKey(kid: string): Promise<CryptoKey> {
  const cached = await jwksOnce();
  // A kid miss means Google rotated its signing keys, so refetch once.
  const found = cached.keys.find(k => k.kid === kid) ?? (await jwksOnce()).keys.find(k => k.kid === kid);
  if (!found) throw new Error('unknown_kid');
  return crypto.subtle.importKey('jwk', found, { ...rsassa, hash: 'SHA-256' }, false, ['verify']);
}

async function verifyIdToken(header: string | null, project: string): Promise<void> {
  if (!header?.startsWith('Bearer ')) throw new Error('missing_token');
  const parts = header.slice(7).split('.');
  if (parts.length !== 3) throw new Error('malformed_token');
  const [head, body, signature] = parts;
  // Claims are read before the signature check only to reject early; nothing
  // is trusted until crypto.subtle.verify has passed.
  const claims = JSON.parse(new TextDecoder().decode(decode(body)));
  if (claims.iss !== `https://securetoken.google.com/${project}`) throw new Error('bad_iss');
  if (claims.aud !== project) throw new Error('bad_aud');
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= Date.now()) throw new Error('expired');
  const { kid, alg } = JSON.parse(new TextDecoder().decode(decode(head)));
  if (alg !== 'RS256' || typeof kid !== 'string') throw new Error('bad_header');
  const valid = await crypto.subtle.verify({ ...rsassa }, await googleKey(kid), decode(signature), new TextEncoder().encode(`${head}.${body}`));
  if (!valid) throw new Error('bad_signature');
}

// ---------- payload ----------

function invalid(payload: any): boolean {
  if (!payload || typeof payload !== 'object') return true;
  if (typeof payload.to !== 'string' || !payload.to || payload.to.length > MAX_UID) return true;
  if (!KINDS.includes(payload.kind)) return true;
  return LIMITS.some(([field, max]) => typeof payload[field] !== 'string' || payload[field].length > max);
}

// ---------- rate caps ----------

async function consume(kv: KVBinding, key: string, cap: number): Promise<boolean> {
  const used = Number((await kv.get(key)) ?? 0) || 0;
  if (used >= cap) return false;
  // shortcut: KV is eventually consistent, so a burst spread over PoPs can slip
  // past the cap by a few; a Durable Object would be exact if that ever matters.
  await kv.put(key, String(used + 1), { expirationTtl: TTL });
  return true;
}

// ---------- service account -> OAuth access token (FCM + Firestore) ----------

const accessTokens = new Map<string, { token: string; until: number }>();

async function accessToken(env: Env): Promise<string> {
  let key: { client_email: string; private_key: string };
  try {
    // A SyntaxError message would quote the secret back into the logs.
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

// ---------- Firestore REST ----------

const FIRESTORE = 'https://firestore.googleapis.com/v1';
const DOCS = (env: Env) => `projects/${env.FCM_PROJECT_ID}/databases/(default)/documents`;

const deviceCollection = (env: Env, uid: string) => `${FIRESTORE}/${DOCS(env)}/users/${enc(uid)}/devices`;

const bearer = async (env: Env) => ({ Authorization: `Bearer ${await accessToken(env)}` });

async function listDevices(env: Env, uid: string): Promise<{ id: string; token: string }[]> {
  // shortcut: one page of 300 covers any plausible device count per user.
  const res = await fetch(`${deviceCollection(env, uid)}?pageSize=300`, { headers: await bearer(env) });
  if (!res.ok) throw new Error(`devices_http_${res.status}`);
  const { documents = [] } = (await res.json()) as { documents?: any[] };
  return documents
    .map(doc => ({ id: String(doc.name ?? '').split('/').pop() ?? '', token: doc.fields?.token?.stringValue }))
    .filter(device => device.id && device.token);
}

async function deleteDevice(env: Env, uid: string, id: string): Promise<void> {
  const res = await fetch(`${deviceCollection(env, uid)}/${enc(id)}`, { method: 'DELETE', headers: await bearer(env) });
  if (!res.ok && res.status !== 404) throw new Error(`prune_http_${res.status}`);
}

const equals = (fieldPath: string, value: object) => ({ fieldFilter: { field: { fieldPath }, op: 'EQUAL', value } });

/**
 * True when the recipient has an unread inbox doc for exactly this event. The
 * Worker never invents a notification: a push with no inbox doc behind it is a
 * caller's fabrication, so it is rejected instead of delivered.
 *
 * Race: notify() writes the inbox doc and only then fires this POST (Task 3
 * keeps that order), so the doc is committed before the query runs. An ordering
 * that ever reversed would surface as a 400 here, not as a silent send.
 */
async function inboxBacked(env: Env, payload: any): Promise<boolean> {
  const res = await fetch(`${FIRESTORE}/${DOCS(env)}:runQuery`, {
    method: 'POST',
    headers: { ...(await bearer(env)), 'content-type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ parent: `${DOCS(env)}/users/${enc(payload.to)}`, collectionId: 'notifications' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [equals('kind', { stringValue: payload.kind }), equals('link', { stringValue: payload.link }), equals('read', { booleanValue: false })],
          },
        },
        limit: 1,
      },
    }),
  });
  if (!res.ok) throw new Error(`inbox_http_${res.status}`);
  // runQuery streams RunQueryResponse objects back to back — not a JSON array.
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
      // Depth counting must ignore braces inside string values, or a title
      // like `a } b` would end the object early.
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{' && depth++ === 0) start = i;
    else if (char === '}' && --depth === 0) rows.push(JSON.parse(text.slice(start, i + 1)));
  }
  return rows;
}

// ---------- FCM HTTP v1 ----------

async function send(env: Env, device: { token: string }, payload: any): Promise<'sent' | 'dead' | 'failed'> {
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
  if (DEAD.has(status) || DEAD.has(code)) return 'dead';
  // FCM error messages can quote the registration token back, so only the
  // status and its fixed error code are ever logged.
  console.warn('[push] fcm send failed', res.status, code);
  return 'failed';
}

async function fcmError(res: Response): Promise<{ status: string; code: string }> {
  const error = ((await res.json().catch(() => ({}))) as any)?.error ?? {};
  const code = error.details?.find((d: any) => typeof d?.errorCode === 'string')?.errorCode ?? 'UNKNOWN';
  return { status: typeof error.status === 'string' ? error.status : 'UNKNOWN', code };
}

// ---------- handler ----------

async function handle(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST' || new URL(request.url).pathname !== '/push') return json(404, { error: 'not_found' });
  if (!env.FCM_PROJECT_ID || !env.FCM_SERVICE_ACCOUNT_JSON) {
    console.warn('[push] missing FCM_PROJECT_ID / FCM_SERVICE_ACCOUNT_JSON');
    return json(500, { error: 'misconfigured' });
  }

  // Auth runs before validation and before the caps: an unauthenticated caller
  // must not be able to spend a recipient's hourly quota with a crafted body.
  try {
    await verifyIdToken(request.headers.get('Authorization'), env.FCM_PROJECT_ID);
  } catch {
    return json(401, { error: 'unauthorized' });
  }

  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return json(400, { error: 'bad_payload' });
  }
  if (invalid(payload)) return json(400, { error: 'bad_payload' });

  // The push must be backed by a real inbox doc for this recipient — checked
  // before the caps so a fabricated event spends neither quota nor a device.
  let backed: boolean;
  try {
    backed = await inboxBacked(env, payload);
  } catch (e) {
    console.warn('[push] inbox check failed', codeOf(e));
    return json(500, { error: 'upstream' });
  }
  if (!backed) return json(400, { error: 'bad_payload' });

  const uid: string = payload.to;
  const buckets: [string, number][] = payload.kind === 'promotion' ? [[`push:${uid}:promotion`, CAP_PROMOTION]] : [];
  buckets.push([`push:${uid}`, CAP]);
  for (const [key, cap] of buckets) if (!(await consume(env.PUSH_KV, key, cap))) return json(429, { error: 'rate_limited' });

  let devices: { id: string; token: string }[];
  try {
    devices = await listDevices(env, uid);
  } catch (e) {
    console.warn('[push] device load failed', codeOf(e));
    return json(500, { error: 'upstream' });
  }

  let sent = 0;
  let pruned = 0;
  for (const device of devices) {
    const outcome = await send(env, device, payload);
    if (outcome === 'sent') sent++;
    else if (outcome === 'dead') {
      try {
        await deleteDevice(env, uid, device.id);
        pruned++; // counted only when the doc actually went away
      } catch (e) {
        console.warn('[push] prune failed', codeOf(e));
      }
    }
  }
  return json(200, { sent, pruned });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handle(request, env);
    } catch (e) {
      console.warn('[push] unhandled', codeOf(e));
      return json(500, { error: 'upstream' });
    }
  },
};

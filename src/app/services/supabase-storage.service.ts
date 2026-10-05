import { Injectable, inject } from '@angular/core';
import { environment } from '../../environments/environment';
import { auth } from '../firebase';

export interface SupabaseStorageConfig {
  url: string;
  publishableKey: string;
  bucket: string;
}

export function supabaseStorageConfig(): SupabaseStorageConfig {
  return environment.supabase;
}

/** Photo uploads are impossible without all three values, so fail fast instead of posting to `undefined`. */
export function isSupabaseStorageConfigured(config: SupabaseStorageConfig): boolean {
  return Boolean(config.url.trim() && config.publishableKey.trim() && config.bucket.trim());
}

export class SupabaseStorageError extends Error {
  constructor(readonly status: number, readonly detail = '') {
    super(detail || `Photo service request failed with status ${status}`);
    this.name = 'SupabaseStorageError';
  }
}

function trimmed(config: SupabaseStorageConfig): SupabaseStorageConfig {
  return {
    url: config.url.trim().replace(/\/+$/, ''),
    publishableKey: config.publishableKey.trim(),
    bucket: config.bucket.trim(),
  };
}

/** Readable URL for a public bucket. Firestore stores this string, never the image bytes. */
export function publicObjectUrl(config: SupabaseStorageConfig, path: string): string {
  const clean = trimmed(config);
  return `${clean.url}/storage/v1/object/public/${clean.bucket}/${path}`;
}

export function describeSupabaseStorageError(error: unknown): string {
  if (error instanceof SupabaseStorageError) {
    const detail = error.detail.trim();
    switch (error.status) {
      case 0:
        return 'Photo uploads are not configured. Add the Supabase URL, publishable key, and bucket name to the environment file.';
      case 400:
        return `The photo service rejected the upload request. Check the bucket name and path.${detail ? ` (${detail})` : ''}`;
      case 401:
        return 'The photo service rejected your session. Sign out, sign back in, then retry.';
      case 403:
        return `The photo service refused this upload. Check the probe line for how Supabase read your session, then confirm the storage policies match.${detail ? ` (${detail})` : ''}`;
      case 404:
        // Supabase reports an absent bucket as NoSuchBucket, so the name in the
        // environment file is fine and the bucket was simply never created.
        // Point at the setup script instead of telling them to rename it.
        return 'The photo bucket does not exist yet. Run supabase-storage-policies.sql in the Supabase SQL editor; it creates the bucket and its policies.';
      case 409:
      case 413:
        return 'That photo is too large for the photo service. Choose a smaller file.';
      default:
        if (error.status >= 500) {
          return 'The photo service is temporarily unavailable. Try again in a moment.';
        }
        return `Photo upload failed with status ${error.status}.${detail ? ` ${detail}` : ''}`;
    }
  }
  return describeUnexpectedStorageError(error);
}

/** Network failures never carry a status code, and missing config is raised separately. */
export function describeUnexpectedStorageError(
  error: unknown,
  config: SupabaseStorageConfig = supabaseStorageConfig(),
): string {
  if (error instanceof TypeError) {
    return isSupabaseStorageConfigured(config)
      ? 'Could not reach the photo service. Check your connection and retry.'
      : 'Photo uploads are not configured. Add the Supabase URL, publishable key, and bucket name to the environment file.';
  }
  const message = error instanceof Error ? error.message : '';
  return message || 'Photo upload failed for an unknown reason. Try again.';
}

async function responsePayload(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export interface StorageFailure {
  status: number;
  code: string;
  message: string;
}

/**
 * Supabase Storage reports an access denial as an outer HTTP 400 whose body
 * carries statusCode "403" and code "AccessDenied". The embedded value has to
 * win, otherwise a policy refusal is misread as a malformed request and the
 * session probe is never run.
 */
export function parseStorageFailure(status: number, payload: unknown): StorageFailure {
  const value = (payload ?? {}) as {
    statusCode?: unknown;
    code?: unknown;
    message?: unknown;
    error?: unknown;
  };
  const raw = typeof value.statusCode === 'string' ? Number(value.statusCode) : value.statusCode;
  const embedded = typeof raw === 'number' ? raw : NaN;
  const message = typeof value.message === 'string'
    ? value.message
    : typeof value.error === 'string'
      ? value.error
      : '';
  return {
    status: Number.isFinite(embedded) ? embedded : status,
    code: typeof value.code === 'string' ? value.code : '',
    message: message.slice(0, 200),
  };
}

export interface TokenClaims {
  sub?: string;
  iss?: string;
}

/** Reads the payload without verifying it, purely to compare claims with the upload path. */
export function readJwtClaims(token: string): TokenClaims | null {
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as TokenClaims;
    return typeof payload === 'object' && payload !== null ? payload : null;
  } catch {
    return null;
  }
}

/**
 * Supabase policies compare `auth.jwt() ->> 'iss'` and `'sub'` against the
 * folder, so a mismatch here is rejected server side. Catching it locally turns
 * an opaque policy refusal into an obvious explanation.
 */
export function ownerPathMismatch(
  claims: TokenClaims,
  path: string,
  expectedIssuer: string,
): string | null {
  const folder = path.split('/')[1];
  if (claims.iss && claims.iss !== expectedIssuer) {
    return `This session was issued by ${claims.iss}, not ${expectedIssuer}. Supabase only accepts Firebase tokens from this project.`;
  }
  if (folder && claims.sub && folder !== claims.sub) {
    return `You are signed in as ${claims.sub}, but this upload targets restaurants/${folder}. Sign in as the owner of that listing.`;
  }
  return null;
}

/**
 * Turns the whoami() probe into one readable line about how Supabase read the
 * token. The helper returns only issuer, subject, and role, so no other claim
 * can be read through it.
 */
export function formatWhoami(payload: unknown): string {
  const value = payload as {
    iss?: string | null;
    sub?: string | null;
    db_role?: string | null;
    request_role?: string | null;
  } | null;
  const issuer = value?.iss || 'none';
  const subject = value?.sub || 'none';
  const role = value?.request_role || value?.db_role || 'unknown';
  return `Supabase read the request as issuer ${issuer}, subject ${subject}, database role ${role}.`;
}

@Injectable({ providedIn: 'root' })
export class SupabaseStorageService {
  private readonly config = trimmed(supabaseStorageConfig());
  private readonly firebaseIssuer = `https://securetoken.google.com/${environment.firebase.projectId}`;

  /**
   * Photos live in Supabase because Firebase Storage requires the Blaze plan.
   * The Firebase ID token is forwarded so Supabase row level security can match
   * the uploader against the folder name; the publishable key is public by design.
   */
  private async authHeaders(): Promise<Record<string, string>> {
    if (!isSupabaseStorageConfigured(this.config)) {
      throw new SupabaseStorageError(0, 'missing configuration');
    }
    const token = await auth.currentUser?.getIdToken();
    if (!token) throw new SupabaseStorageError(401, 'no signed-in user');
    return {
      apikey: this.config.publishableKey,
      authorization: `Bearer ${token}`,
    };
  }

  async upload(path: string, body: Blob, contentType: string): Promise<string> {
    const headers = await this.authHeaders();
    const claims = readJwtClaims(headers['authorization'].replace('Bearer ', ''));
    const mismatch = claims && ownerPathMismatch(claims, path, this.firebaseIssuer);
    if (mismatch) throw new SupabaseStorageError(403, mismatch);
    const response = await fetch(
      `${this.config.url}/storage/v1/object/${this.config.bucket}/${path}`,
      {
        // No x-upsert: paths carry Date.now(), so every upload targets a fresh
        // object and only the INSERT policy is exercised.
        method: 'POST',
        headers: { ...headers, 'content-type': contentType },
        body,
      },
    );
    if (!response.ok) {
      const failure = parseStorageFailure(response.status, await responsePayload(response));
      // A refusal is ambiguous on its own, so confirm how Supabase read the
      // session before blaming the storage policies.
      const refused = failure.status === 401 || failure.status === 403
        || failure.code === 'AccessDenied' || failure.code === 'InvalidCredentials';
      throw new SupabaseStorageError(
        failure.status,
        refused ? `${failure.message} ${await this.sessionDiagnostic()}`.trim() : failure.message,
      );
    }
    return publicObjectUrl(this.config, path);
  }

  /**
   * Explains a refusal using the whoami() helper: it reports the issuer, subject,
   * and database role Supabase derived from the caller's token. That separates
   * "token not understood" from "policy rejected a known identity" in one try.
   */
  private async sessionDiagnostic(): Promise<string> {
    try {
      const headers = await this.authHeaders();
      const probe = await fetch(`${this.config.url}/rest/v1/rpc/whoami`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: '{}',
      });
      if (probe.ok) {
        return `${formatWhoami(await probe.json())} If the subject is empty, the token was not verified; the storage policies then have nothing to match.`;
      }
      if (probe.status === 404) {
        return 'The whoami() helper is missing. Re-run supabase-storage-policies.sql to install the policies and the diagnostic function.';
      }
      const probeFailure = parseStorageFailure(probe.status, await responsePayload(probe));
      return `The whoami() probe failed (status ${probeFailure.status}${probeFailure.message ? `: ${probeFailure.message}` : ''}).`;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return `Could not reach the diagnostic function (${message}).`;
    }
  }

  /** Best-effort cleanup when an owner closes their account. */
  async removePrefix(prefix: string): Promise<void> {
    const headers = await this.authHeaders();
    const response = await fetch(`${this.config.url}/storage/v1/object/${this.config.bucket}`, {
      method: 'DELETE',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ prefixes: [prefix] }),
    });
    if (!response.ok) {
      const failure = parseStorageFailure(response.status, await responsePayload(response));
      throw new SupabaseStorageError(failure.status, failure.message);
    }
  }
}
import { describe, expect, it } from 'vitest';
import {
  SupabaseStorageError,
  describeSupabaseStorageError,
  formatWhoami,
  isSupabaseStorageConfigured,
  ownerPathMismatch,
  parseStorageFailure,
  publicObjectUrl,
} from './supabase-storage.service';

const configured = {
  url: 'https://abc.supabase.co',
  publishableKey: 'sb_publishable_test',
  bucket: 'go2m-photos',
};

describe('isSupabaseStorageConfigured', () => {
  it('requires a url, anon key, and bucket', () => {
    expect(isSupabaseStorageConfigured(configured)).toBe(true);
    expect(isSupabaseStorageConfigured({ ...configured, url: '' })).toBe(false);
    expect(isSupabaseStorageConfigured({ ...configured, publishableKey: '  ' })).toBe(false);
    expect(isSupabaseStorageConfigured({ ...configured, bucket: '' })).toBe(false);
  });
});

describe('publicObjectUrl', () => {
  it('builds a public bucket URL and trims stray slashes', () => {
    expect(publicObjectUrl({ ...configured, url: 'https://abc.supabase.co/' }, 'restaurants/uid/menu/item/1.jpg'))
      .toBe('https://abc.supabase.co/storage/v1/object/public/go2m-photos/restaurants/uid/menu/item/1.jpg');
  });
});

describe('ownerPathMismatch', () => {
  const issuer = 'https://securetoken.google.com/go2m-71c83';

  it('accepts a matching issuer and folder', () => {
    expect(ownerPathMismatch({ iss: issuer, sub: 'owner-1' }, 'restaurants/owner-1/profile/cover-1.jpg', issuer))
      .toBeNull();
  });

  it('rejects a token from another Firebase project', () => {
    const problem = ownerPathMismatch(
      { iss: 'https://securetoken.google.com/other-app', sub: 'owner-1' },
      'restaurants/owner-1/profile/cover-1.jpg',
      issuer,
    );
    expect(problem).toContain('securetoken.google.com/go2m-71c83');
  });

  it('names the account and listing when they differ', () => {
    const problem = ownerPathMismatch(
      { iss: issuer, sub: 'owner-2' },
      'restaurants/owner-1/menu/item-1/1.jpg',
      issuer,
    );
    expect(problem).toContain('owner-2');
    expect(problem).toContain('restaurants/owner-1');
  });
});

describe('parseStorageFailure', () => {
  it('prefers the embedded status over the outer HTTP status', () => {
    const failure = parseStorageFailure(400, {
      statusCode: '403',
      error: 'new row violates row-level security policy',
    });
    expect(failure.status).toBe(403);
    expect(failure.code).toBe('');
    expect(failure.message).toContain('row-level security policy');
  });

  it('keeps the outer status when no embedded status is present', () => {
    expect(parseStorageFailure(404, { message: 'Object not found' }).status).toBe(404);
  });

  it('survives an unparsable body', () => {
    expect(parseStorageFailure(500, null)).toEqual({ status: 500, code: '', message: '' });
  });

  it('recognises AccessDenied when the status is reported as a number', () => {
    const failure = parseStorageFailure(400, { statusCode: 403, code: 'AccessDenied' });
    expect(failure.status).toBe(403);
    expect(failure.code).toBe('AccessDenied');
  });
});

describe('formatWhoami', () => {
  it('reports the issuer, subject, and role Supabase derived', () => {
    expect(formatWhoami({
      iss: 'https://securetoken.google.com/go2m-71c83',
      sub: 'owner-1',
      db_role: 'anon',
      request_role: 'anon',
    })).toContain('subject owner-1');
  });

  it('flags an empty subject, which means the token was not verified', () => {
    expect(formatWhoami({ db_role: 'anon' })).toContain('subject none');
  });

  it('exposes no claim other than issuer, subject, and role', () => {
    const line = formatWhoami({
      iss: 'https://securetoken.google.com/go2m-71c83',
      sub: 'owner-1',
      email: 'owner@example.com',
      phone_number: '+15555555555',
    });
    expect(line).not.toContain('owner@example.com');
    expect(line).not.toContain('15555555555');
  });
});

describe('describeSupabaseStorageError', () => {
  it('maps status codes to the fix the owner needs', () => {
    expect(describeSupabaseStorageError(new SupabaseStorageError(400, 'Invalid bucket')))
      .toContain('Check the bucket name');
    expect(describeSupabaseStorageError(new SupabaseStorageError(403))).toContain('storage policies');
    expect(describeSupabaseStorageError(new SupabaseStorageError(404))).toContain('does not exist');
    expect(describeSupabaseStorageError(new SupabaseStorageError(409))).toContain('too large');
    expect(describeSupabaseStorageError(new SupabaseStorageError(500))).toContain('temporarily unavailable');
  });

  it('points a missing bucket at the setup script rather than a rename', () => {
    // Supabase answers NoSuchBucket with an outer 400 carrying statusCode 404,
    // so this is the message a brand new project actually shows.
    const failure = parseStorageFailure(400, {
      statusCode: '404', code: 'NoSuchBucket', message: 'Bucket not found',
    });
    expect(failure.status).toBe(404);
    const message = describeSupabaseStorageError(new SupabaseStorageError(failure.status, failure.message));
    expect(message).toContain('supabase-storage-policies.sql');
    expect(message).not.toContain('environment file');
  });

  it('keeps the backend detail for an unclassified failure', () => {
    expect(describeSupabaseStorageError(new SupabaseStorageError(418, 'teapot'))).toContain('418');
    expect(describeSupabaseStorageError(new SupabaseStorageError(418, 'teapot'))).toContain('teapot');
  });

  it('reports missing configuration before anything else', () => {
    expect(describeSupabaseStorageError(new SupabaseStorageError(0, 'missing configuration')))
      .toContain('Photo uploads are not configured');
  });
});
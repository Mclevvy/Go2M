import { describe, expect, it } from 'vitest';
import { describePhotoUploadError, menuPhotoPath, reviewPhotoPath, validateMenuPhoto } from './photo.service';
import { SupabaseStorageError, describeUnexpectedStorageError } from './supabase-storage.service';

const configured = {
  url: 'https://abc.supabase.co',
  publishableKey: 'sb_publishable_test',
  bucket: 'go2m-photos',
};

describe('validateMenuPhoto', () => {
  it('accepts supported image formats under the source limit', () => {
    expect(validateMenuPhoto({ name: 'dish.jpg', type: 'image/jpeg', size: 1024 })).toBeNull();
    expect(validateMenuPhoto({ name: 'dish.png', type: 'image/png', size: 1024 })).toBeNull();
    expect(validateMenuPhoto({ name: 'dish.webp', type: 'image/webp', size: 1024 })).toBeNull();
  });

  it('rejects missing, unsupported, empty, and oversized files', () => {
    expect(validateMenuPhoto(null)).toContain('Choose a photo');
    expect(validateMenuPhoto({ name: 'dish.gif', type: 'image/gif', size: 1024 })).toContain('JPG');
    expect(validateMenuPhoto({ name: 'dish.jpg', type: 'image/jpeg', size: 0 })).toContain('empty');
    expect(validateMenuPhoto({ name: 'dish.jpg', type: 'image/jpeg', size: 9 * 1024 * 1024 }))
      .toContain('8 MB');
  });
});

describe('menuPhotoPath', () => {
  it('isolates uploads by owner and menu item', () => {
    expect(menuPhotoPath('owner-1', 'item-2', { name: 'dish.jpg', type: 'image/jpeg', size: 10 }, 123))
      .toBe('restaurants/owner-1/menu/item-2/123.jpg');
    expect(menuPhotoPath('owner-1', 'item-2', { name: 'dish.webp', type: 'image/webp', size: 10 }, 123))
      .toBe('restaurants/owner-1/menu/item-2/123.webp');
  });
});

describe('reviewPhotoPath', () => {
  it('files customer photos under the reviewer so the storage policies allow them', () => {
    expect(reviewPhotoPath('diner-9', 'place-3', { name: 'dish.jpg', type: 'image/jpeg', size: 10 }, 77))
      .toBe('restaurants/diner-9/reviews/place-3/77.jpg');
  });

  it('keeps two reviewers on the same restaurant in separate folders', () => {
    const a = reviewPhotoPath('diner-a', 'place-3', { name: 'a.png', type: 'image/png', size: 10 }, 1);
    const b = reviewPhotoPath('diner-b', 'place-3', { name: 'b.png', type: 'image/png', size: 10 }, 1);
    expect(a).not.toBe(b);
  });

  it('does not let a batch overwrite itself when uploads share a millisecond', () => {
    const file = { name: 'a.png', type: 'image/png', size: 10 };
    const first = reviewPhotoPath('diner-9', 'place-3', file, 500, 0);
    const second = reviewPhotoPath('diner-9', 'place-3', file, 500, 1);
    expect(second).not.toBe(first);
    // Uploads are re-encoded, so a png source lands as .jpg.
    expect(second).toBe('restaurants/diner-9/reviews/place-3/500-1.jpg');
  });
});

describe('describePhotoUploadError', () => {
  it('explains refused, missing, and rejected uploads', () => {
    expect(describePhotoUploadError(new SupabaseStorageError(403, 'new row violates row-level security policy')))
      .toContain('storage policies');
    expect(describePhotoUploadError(new SupabaseStorageError(404))).toContain('bucket does not exist');
    expect(describePhotoUploadError(new SupabaseStorageError(413))).toContain('too large');
    expect(describePhotoUploadError(new SupabaseStorageError(503))).toContain('temporarily unavailable');
  });

  it('explains an expired session and an unreachable service', () => {
    expect(describePhotoUploadError(new SupabaseStorageError(401))).toContain('Sign out');
    expect(describeUnexpectedStorageError(new TypeError('Failed to fetch'), configured))
      .toContain('Could not reach');
    expect(describeUnexpectedStorageError(new TypeError('Failed to fetch'), { ...configured, url: '' }))
      .toContain('not configured');
  });

  it('preserves local validation messages and unknown failures', () => {
    expect(describePhotoUploadError(new Error('Use a JPG, PNG, or WebP photo.')))
      .toBe('Use a JPG, PNG, or WebP photo.');
    expect(describePhotoUploadError(new Error())).toBe('Photo upload failed for an unknown reason. Try again.');
  });
});

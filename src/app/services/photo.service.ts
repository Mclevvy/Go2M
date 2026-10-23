import { Injectable, inject } from '@angular/core';
import {
  SupabaseStorageError,
  SupabaseStorageService,
  describeSupabaseStorageError,
  describeUnexpectedStorageError,
  supabaseStorageConfig,
} from './supabase-storage.service';

export const MENU_PHOTO_MAX_DIMENSION = 1200;
export const MENU_PHOTO_JPEG_QUALITY = 0.82;
export const MENU_PHOTO_MAX_UPLOAD_BYTES = 1024 * 1024;
export const MENU_PHOTO_MAX_SOURCE_BYTES = 8 * 1024 * 1024;

const ALLOWED_MENU_PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export interface PhotoLike {
  name: string;
  type: string;
  size: number;
}

/** Rejects unsupported formats before an expensive image decode is attempted. */
export function validateMenuPhoto(file: PhotoLike | null | undefined): string | null {
  if (!file) return 'Choose a photo first.';
  if (!ALLOWED_MENU_PHOTO_TYPES.has(file.type)) return 'Use a JPG, PNG, or WebP photo.';
  if (!(file.size > 0)) return 'That photo looks empty. Choose another file.';
  if (file.size > MENU_PHOTO_MAX_SOURCE_BYTES) return 'Choose a photo smaller than 8 MB.';
  return null;
}

function menuPhotoExtension(type: string): 'jpg' | 'webp' {
  return type === 'image/webp' ? 'webp' : 'jpg';
}

/**
 * Local validation problems are thrown as plain errors and already read well, so
 * only backend failures need translating into an actionable message.
 */
export function describePhotoUploadError(error: unknown): string {
  if (error instanceof SupabaseStorageError) return describeSupabaseStorageError(error);
  return describeUnexpectedStorageError(error, supabaseStorageConfig());
}

/**
 * Keeps each owner's uploads isolated and prevents one upload from overwriting
 * another. The timestamp also makes replacement photos cache-bust naturally.
 */
export function menuPhotoPath(uid: string, itemId: string, file: PhotoLike, now = Date.now()): string {
  return `restaurants/${uid}/menu/${itemId}/${now}.${menuPhotoExtension(file.type)}`;
}

/**
 * Review photos are filed under the reviewer's own folder, not the owner's.
 * The storage policies only authorize restaurants/{auth.uid}/..., so this is the
 * shape a customer is allowed to write.
 */
export function reviewPhotoPath(
  uid: string, restaurantId: string, file: PhotoLike, now = Date.now(), index = 0,
): string {
  // The index keeps a multi-photo upload from colliding: several uploads can
  // finish inside the same millisecond and would otherwise overwrite each other.
  const suffix = index > 0 ? `-${index}` : '';
  return `restaurants/${uid}/reviews/${restaurantId}/${now}${suffix}.${menuPhotoExtension(file.type)}`;
}

async function toUploadableBlob(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(
      1,
      MENU_PHOTO_MAX_DIMENSION / Math.max(bitmap.width, bitmap.height),
    );
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('PHOTO_UNAVAILABLE');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const type = file.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
    const blob = await new Promise<Blob | null>(resolve =>
      canvas.toBlob(resolve, type, MENU_PHOTO_JPEG_QUALITY),
    );
    if (!blob) throw new Error('PHOTO_UNAVAILABLE');
    return blob;
  } finally {
    bitmap.close();
  }
}

@Injectable({ providedIn: 'root' })
export class PhotoService {
  private readonly supabase = inject(SupabaseStorageService);

  /** Downsamples a menu photo so Firestore only stores a small URL, not pixels. */
  async prepareMenuPhoto(file: File): Promise<Blob> {
    const problem = validateMenuPhoto(file);
    if (problem) throw new Error(problem);
    const blob = await toUploadableBlob(file);
    if (blob.size > MENU_PHOTO_MAX_UPLOAD_BYTES) {
      throw new Error('That photo is still larger than 1 MB after resizing.');
    }
    return blob;
  }

  async uploadMenuPhoto(uid: string, itemId: string, file: File): Promise<string> {
    const blob = await this.prepareMenuPhoto(file);
    return this.supabase.upload(menuPhotoPath(uid, itemId, file), blob, blob.type || file.type);
  }

  /** Listing cover and logo share the same owner-scoped photo pipeline. */
  async uploadListingPhoto(uid: string, kind: 'cover' | 'logo', file: File): Promise<string> {
    const blob = await this.prepareMenuPhoto(file);
    const extension = file.type === 'image/webp' ? 'webp' : 'jpg';
    const path = `restaurants/${uid}/profile/${kind}-${Date.now()}.${extension}`;
    return this.supabase.upload(path, blob, blob.type || file.type);
  }

  /**
   * Customer profile photos live under the user's own folder so the existing
   * storage policies (sub must equal the folder) authorize them with no
   * backend changes.
   */
  async uploadAvatar(uid: string, file: File): Promise<string> {
    const blob = await this.prepareMenuPhoto(file);
    // Upload FIRST, then drop the previous file: removing first means any upload
    // failure (offline, 401, 413) leaves the account with no avatar at all while
    // Auth/chat still point at the deleted URL.
    const extension = file.type === 'image/webp' ? 'webp' : 'jpg';
    const path = `restaurants/${uid}/profile/avatar-${Date.now()}.${extension}`;
    const url = await this.supabase.upload(path, blob, blob.type || file.type);
    // Best-effort cleanup so replaces don't pile up timestamped files.
    try {
      await this.supabase.removePrefix(`restaurants/${uid}/profile/avatar-`);
    } catch {
      // Non-fatal: the new photo is already live.
    }
    return url;
  }

  /**
   * Uploads a batch of review photos, one path per file so nothing overwrites
   * anything. Sequential on purpose: a parallel burst would share timestamps.
   */
  async uploadReviewPhotos(uid: string, restaurantId: string, files: File[]): Promise<string[]> {
    const urls: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const blob = await this.prepareMenuPhoto(file);
      const path = reviewPhotoPath(uid, restaurantId, file, Date.now(), i);
      urls.push(await this.supabase.upload(path, blob, blob.type || file.type));
    }
    return urls;
  }

  /** Removes menu and listing images when an owner closes their account. */
  async deleteRestaurantPhotos(uid: string): Promise<void> {
    await this.supabase.removePrefix(`restaurants/${uid}`);
  }

  /** Removes a customer's profile photo, which shares the restaurant folder path. */
  async deleteAvatar(uid: string): Promise<void> {
    await this.supabase.removePrefix(`restaurants/${uid}/profile/avatar-`);
  }

  /**
   * Removes the review photos this customer uploaded. They live in the reviewer's own
   * folder (see reviewPhotoPath), so closing the account has to clear them explicitly:
   * the bucket is public, so the URLs stored on a review keep resolving otherwise.
   */
  async deleteReviewPhotos(uid: string): Promise<void> {
    await this.supabase.removePrefix(`restaurants/${uid}/reviews/`);
  }
}

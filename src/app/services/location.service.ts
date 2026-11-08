import { Injectable } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { Geolocation, Position } from '@capacitor/geolocation';
import { Coords } from '../models/place.model';

// Fallback if the user denies location or the device has no fix: Calapan City
// proper. `fallback` travels with the constant so every caller of it can tell
// the hardcoded centre from a real reading.
export const DEFAULT_CENTER: Coords = { lat: 13.4146, lng: 121.1795, fallback: true };

// The first OS fix is often a coarse network guess, so re-read before trusting it.
const MAX_ATTEMPTS = 3;
const MAX_ACCEPTABLE_ACCURACY_M = 100;

// Android only settles requestPermissions() when the user answers the system
// dialog, and no dialog is shown while the Activity is backgrounded or the
// phone's Location switch is off — the promise then never resolves. Bound it
// so every caller still gets an answer.
const PERMISSION_TIMEOUT_MS = 8000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Location permission request timed out.')), ms)),
  ]);
}

// A platform that omits the accuracy cannot be judged, so keep its fix as is.
const isAccurate = (accuracy?: number) =>
  accuracy === undefined || (typeof accuracy === 'number' && accuracy <= MAX_ACCEPTABLE_ACCURACY_M);

// A fix is never the fallback centre, so it carries no flag; a missing or null
// accuracy stays undefined so the UI can show "unknown" instead of 0.
const toCoords = (fix: Position): Coords => ({
  lat: fix.coords.latitude,
  lng: fix.coords.longitude,
  accuracy: fix.coords.accuracy ?? undefined,
});

@Injectable({ providedIn: 'root' })
export class LocationService {
  async getPosition(): Promise<Coords> {
    try {
      if (Capacitor.isNativePlatform() && !(await this.hasPermission())) {
        return DEFAULT_CENTER;
      }
      return await this.locate();
    } catch {
      return DEFAULT_CENTER;
    }
  }

  /** Throws if permission is denied. Used by restaurants. */
  async getPositionOrThrow(): Promise<Coords> {
    if (Capacitor.isNativePlatform() && !(await this.hasPermission())) {
      throw new Error('Location permission was denied.');
    }
    return await this.locate();
  }

  /** Asks the OS for location permission, waiting at most PERMISSION_TIMEOUT_MS. */
  private async hasPermission(): Promise<boolean> {
    const perm = await withTimeout(Geolocation.requestPermissions(), PERMISSION_TIMEOUT_MS);
    return perm.location === 'granted' || perm.coarseLocation === 'granted';
  }

  /** First fix within MAX_ACCEPTABLE_ACCURACY_M, else the best of MAX_ATTEMPTS. Throws if every read fails. */
  private async locate(): Promise<Coords> {
    let best: Position | null = null;
    // maximumAge:0 forces a new reading, else the OS replays the same cached
    // coarse fix three times. An unreadable accuracy loses every comparison and
    // only becomes best when nothing was measured at all.
    let bestAccuracy = Number.POSITIVE_INFINITY;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      let fix: Position;
      try {
        fix = await Geolocation.getCurrentPosition({
          enableHighAccuracy: true,
          timeout: 10000,
          maximumAge: 0,
        });
      } catch {
        // A dead signal cannot improve on a fix already in hand, so keep that
        // one rather than letting the error throw away the real position.
        break;
      }
      if (isAccurate(fix.coords.accuracy)) {
        return toCoords(fix);
      }
      const accuracy = Number.isFinite(fix.coords.accuracy) ? fix.coords.accuracy : Number.POSITIVE_INFINITY;
      if (accuracy <= bestAccuracy) {
        best = fix;
        bestAccuracy = accuracy;
      }
    }
    if (best) return toCoords(best);
    throw new Error('No fix received.');
  }
}
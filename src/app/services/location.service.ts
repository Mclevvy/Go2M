import { Injectable } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { Geolocation, Position } from '@capacitor/geolocation';
import { Coords } from '../models/place.model';

// Fallback if the user denies location: Calapan City, Oriental Mindoro.
// `fallback` travels with the constant so every caller of it can tell the
// hardcoded centre from a real reading.
export const DEFAULT_CENTER: Coords = { lat: 13.3117, lng: 121.4478, fallback: true };

// The first OS fix is often a coarse network guess, so re-read before trusting it.
const MAX_ATTEMPTS = 3;
const MAX_ACCEPTABLE_ACCURACY_M = 100;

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
      if (Capacitor.isNativePlatform()) {
        const perm = await Geolocation.requestPermissions();
        if (perm.location !== 'granted' && perm.coarseLocation !== 'granted') {
          return DEFAULT_CENTER;
        }
      }
      return await this.locate();
    } catch {
      return DEFAULT_CENTER;
    }
  }

  /** Throws if permission is denied. Used by restaurants. */
  async getPositionOrThrow(): Promise<Coords> {
    if (Capacitor.isNativePlatform()) {
      const perm = await Geolocation.requestPermissions();
      if (perm.location !== 'granted' && perm.coarseLocation !== 'granted') {
        throw new Error('Location permission was denied.');
      }
    }
    return await this.locate();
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
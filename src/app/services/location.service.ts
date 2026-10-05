import { Injectable } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';
import { Coords } from '../models/place.model';

// Fallback if the user denies location: Calapan City, Oriental Mindoro.
const DEFAULT_CENTER: Coords = { lat: 13.3117, lng: 121.4478 };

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
      const pos = await Geolocation.getCurrentPosition({
        enableHighAccuracy: true,
        timeout: 10000,
      });
      return { lat: pos.coords.latitude, lng: pos.coords.longitude };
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
    const pos = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 10000 });
    return { lat: pos.coords.latitude, lng: pos.coords.longitude };
  }
}
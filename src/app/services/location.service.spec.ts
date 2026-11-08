import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Coords } from '../models/place.model';

const mocks = vi.hoisted(() => ({
  isNative: false,
  requestPermissions: vi.fn(),
  getCurrentPosition: vi.fn(),
}));

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => mocks.isNative } }));
vi.mock('@capacitor/geolocation', () => ({
  Geolocation: {
    requestPermissions: mocks.requestPermissions,
    getCurrentPosition: mocks.getCurrentPosition,
  },
}));

const CALAPAN: Coords = { lat: 13.4146, lng: 121.1795 };

const fix = (lat: number, lng: number, accuracy?: number | null) => ({
  coords: { latitude: lat, longitude: lng, accuracy },
});

// `ng test` runs specs non-isolated, so a spec loaded before this one owns the
// cached @capacitor modules; reset the registry and import the service per test.
async function newService() {
  const { LocationService } = await import('./location.service');
  return new LocationService();
}

describe('LocationService', () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.isNative = false;
    mocks.requestPermissions.mockReset();
    mocks.getCurrentPosition.mockReset();
  });

  it('keeps the fallback inside Calapan City instead of the sea', async () => {
    const { DEFAULT_CENTER } = await import('./location.service');
    // Calapan City bounds (OSM relation 15077332). The old 121.4478 sat ~30 km
    // offshore, so a device with no location fix showed open water.
    expect(DEFAULT_CENTER.lat).toBeGreaterThan(13.2997);
    expect(DEFAULT_CENTER.lat).toBeLessThan(13.5627);
    expect(DEFAULT_CENTER.lng).toBeGreaterThan(121.0978);
    expect(DEFAULT_CENTER.lng).toBeLessThan(121.3829);
    expect(DEFAULT_CENTER.fallback).toBe(true);
  });

  it('trusts an accurate fix after a single native read', async () => {
    mocks.getCurrentPosition.mockResolvedValue(fix(14.1, 121.2, 12));
    // toEqual also fails on an unexpected `fallback: true`, so a real fix is
    // proven accurate AND unflagged in one assertion.
    expect(await (await newService()).getPosition()).toEqual({ lat: 14.1, lng: 121.2, accuracy: 12 });
    expect(mocks.getCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it('re-reads a coarse fix and returns the better one', async () => {
    mocks.getCurrentPosition
      .mockResolvedValueOnce(fix(14.1, 121.2, 500))
      .mockResolvedValueOnce(fix(14.2, 121.3, 30));
    expect(await (await newService()).getPosition()).toEqual({ lat: 14.2, lng: 121.3, accuracy: 30 });
    expect(mocks.getCurrentPosition).toHaveBeenCalledTimes(2);
  });

  it('asks for a fresh fix so the OS cannot replay its cached coarse read', async () => {
    mocks.getCurrentPosition.mockResolvedValue(fix(14.1, 121.2, 12));
    await (await newService()).getPosition();
    expect(mocks.getCurrentPosition).toHaveBeenCalledWith(
      expect.objectContaining({ maximumAge: 0 }),
    );
  });

  it('returns the best of three reads when no fix is accurate', async () => {
    mocks.getCurrentPosition
      .mockResolvedValueOnce(fix(1, 1, 900))
      .mockResolvedValueOnce(fix(2, 2, 300))
      .mockResolvedValueOnce(fix(3, 3, 700));
    expect(await (await newService()).getPosition()).toEqual({ lat: 2, lng: 2, accuracy: 300 });
    expect(mocks.getCurrentPosition).toHaveBeenCalledTimes(3);
  });

  it('keeps a fix whose accuracy the platform omits instead of retrying', async () => {
    mocks.getCurrentPosition.mockResolvedValue(fix(14.1, 121.2));
    const pos = await (await newService()).getPosition();
    expect(pos).toEqual({ lat: 14.1, lng: 121.2 });
    expect(pos.accuracy).toBeUndefined();
    expect(mocks.getCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it('never picks a fix with no accuracy over a measured one', async () => {
    mocks.getCurrentPosition
      .mockResolvedValueOnce(fix(1, 1, null))
      .mockResolvedValueOnce(fix(2, 2, null))
      .mockResolvedValueOnce(fix(3, 3, 700));
    expect(await (await newService()).getPosition()).toEqual({ lat: 3, lng: 3, accuracy: 700 });
    expect(mocks.getCurrentPosition).toHaveBeenCalledTimes(3);
  });

  it('returns the last read when no fix reports an accuracy at all', async () => {
    mocks.getCurrentPosition
      .mockResolvedValueOnce(fix(1, 1, null))
      .mockResolvedValueOnce(fix(2, 2, null))
      .mockResolvedValueOnce(fix(3, 3, null));
    expect(await (await newService()).getPosition()).toEqual({ lat: 3, lng: 3 });
    expect(mocks.getCurrentPosition).toHaveBeenCalledTimes(3);
  });

  it('reads a fix once when the native permission is granted', async () => {
    mocks.isNative = true;
    mocks.requestPermissions.mockResolvedValue({ location: 'granted', coarseLocation: 'granted' });
    mocks.getCurrentPosition.mockResolvedValue(fix(14.1, 121.2, 12));
    expect(await (await newService()).getPosition()).toEqual({ lat: 14.1, lng: 121.2, accuracy: 12 });
    expect(mocks.requestPermissions).toHaveBeenCalledTimes(1);
  });

  it('falls back instead of hanging when the native permission prompt never answers', async () => {
    vi.useFakeTimers();
    try {
      mocks.isNative = true;
      mocks.requestPermissions.mockReturnValue(new Promise(() => {}));
      const pending = (await newService()).getPosition();
      await vi.advanceTimersByTimeAsync(8000);
      await expect(pending).resolves.toEqual({ ...CALAPAN, fallback: true });
      expect(mocks.getCurrentPosition).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to Calapan when the native permission is denied', async () => {
    mocks.isNative = true;
    mocks.requestPermissions.mockResolvedValue({ location: 'denied', coarseLocation: 'denied' });
    expect(await (await newService()).getPosition()).toEqual({ ...CALAPAN, fallback: true });
    expect(mocks.getCurrentPosition).not.toHaveBeenCalled();
  });

  it('throws when a denied permission is requested by a restaurant', async () => {
    mocks.isNative = true;
    mocks.requestPermissions.mockResolvedValue({ location: 'denied', coarseLocation: 'prompt' });
    await expect((await newService()).getPositionOrThrow()).rejects.toThrow(
      'Location permission was denied.',
    );
    expect(mocks.getCurrentPosition).not.toHaveBeenCalled();
  });

  it('keeps a fix already received when the next read fails', async () => {
    mocks.getCurrentPosition
      .mockResolvedValueOnce(fix(14.1, 121.2, 500))
      .mockRejectedValueOnce(new Error('lost signal'));
    // A real fix, not the Calapan fallback: the coords differ and toEqual would
    // also reject the `fallback: true` flag.
    expect(await (await newService()).getPosition()).toEqual({ lat: 14.1, lng: 121.2, accuracy: 500 });
    expect(mocks.getCurrentPosition).toHaveBeenCalledTimes(2);
  });

  it('falls back to Calapan when the read fails', async () => {
    mocks.getCurrentPosition.mockRejectedValue(new Error('no signal'));
    expect(await (await newService()).getPosition()).toEqual({ ...CALAPAN, fallback: true });
  });

  it('gives a restaurant the real fix with its accuracy', async () => {
    mocks.getCurrentPosition.mockResolvedValue(fix(14.1, 121.2, 25));
    expect(await (await newService()).getPositionOrThrow()).toEqual({ lat: 14.1, lng: 121.2, accuracy: 25 });
  });
});
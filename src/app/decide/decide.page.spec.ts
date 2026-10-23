import { describe, expect, it } from 'vitest';
import { formatLocationLabel } from './decide.page';
import type { Coords } from '../models/place.model';

describe('formatLocationLabel', () => {
  it('marks the default-area fallback', () => {
    const c = { lat: 13.3117, lng: 121.4478, fallback: true } as unknown as Coords;
    expect(formatLocationLabel(c)).toBe('13.3117, 121.4478 (default area)');
  });

  it('shows measured accuracy', () => {
    const c = { lat: 13.3117, lng: 121.4478, accuracy: 25 } as unknown as Coords;
    expect(formatLocationLabel(c)).toBe('13.3117, 121.4478 (±25m)');
  });

  it('keeps today format when accuracy is absent', () => {
    expect(formatLocationLabel({ lat: 13.3117, lng: 121.4478 })).toBe('13.3117, 121.4478');
  });
});

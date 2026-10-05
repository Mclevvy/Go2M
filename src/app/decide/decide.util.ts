import { MenuItem, Place, UserPreferences } from '../models/place.model';

export interface Match {
  place: Place;
  score: number;
  reasons: string[];
  label: 'Perfect match' | 'Great match' | 'Good match' | 'Worth a try';
}

/**
 * "Help me decide" ranking.
 *
 * Budget, open-now and radius are hard filters: if the user said they will not
 * spend more than ₱X, showing them a ₱X+ restaurant is a bug, not a suggestion.
 * Everything else adds score and produces a human-readable reason.
 */
export function rankPlaces(
  places: Place[],
  menus: Record<string, MenuItem[]>,
  prefs: UserPreferences,
): Match[] {
  const radius = prefs.maxDistance > 0 ? prefs.maxDistance * 1000 : Infinity;

  const matches = places
    .filter(p => (prefs.maxPrice > 0 ? p.priceLevel <= prefs.maxPrice : true))
    .filter(p => (prefs.openOnly ? p.openNow : true))
    .filter(p => p.distanceM <= radius)
    .map(place => score(place, menus[place.id] ?? [], prefs));

  return matches.sort((a, b) => b.score - a.score || a.place.distanceM - b.place.distanceM);
}

function score(place: Place, menu: MenuItem[], prefs: UserPreferences): Match {
  let points = 0;
  const reasons: string[] = [];

  for (const craving of prefs.cravings) {
    const tag = place.tags.some(t => t.toLowerCase() === craving.toLowerCase());
    const dish = menu.some(item =>
      item.available !== false && text(item).includes(craving.toLowerCase()),
    );
    if (tag) {
      points += 30;
      reasons.push(`Specializes in ${craving}`);
    } else if (dish) {
      points += 22;
      reasons.push(`Serves ${craving}`);
    }
  }

  if (prefs.maxDistance > 0 && prefs.maxDistance < 50) {
    const closeness = 1 - place.distanceM / (prefs.maxDistance * 1000);
    points += Math.round(closeness * 25);
    if (closeness > 0.75) reasons.push(`Only ${formatKm(place.distanceM)} away`);
  }

  if (place.rating) {
    points += Math.round(place.rating * 4);
    reasons.push(place.ratingCount
      ? `★ ${place.rating.toFixed(1)} from ${place.ratingCount} review${place.ratingCount === 1 ? '' : 's'}`
      : `★ ${place.rating.toFixed(1)}`);
  }

  if (place.promo) {
    points += 8;
    reasons.push(`Promo: ${place.promo}`);
  }

  if (place.verified) {
    points += 6;
    reasons.push('Verified by Go2M');
  }

  if (place.openNow) reasons.push('Open now');

  return { place, score: points, reasons: reasons.slice(0, 3), label: labelFor(points) };
}

function labelFor(points: number): Match['label'] {
  if (points >= 65) return 'Perfect match';
  if (points >= 40) return 'Great match';
  if (points >= 20) return 'Good match';
  return 'Worth a try';
}

function text(item: MenuItem) {
  return `${item.name} ${item.description} ${item.category}`.toLowerCase();
}

export function formatKm(meters: number) {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}


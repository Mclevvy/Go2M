import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import {
  IonButton, IonButtons, IonChip, IonContent, IonHeader, IonIcon, IonProgressBar,
  IonTitle, IonToolbar, IonToggle, IonItem, IonLabel,
} from '@ionic/angular';import { addIcons } from 'ionicons';
import {
  arrowBackOutline, arrowForwardOutline, cafeOutline, diceOutline,
  fastFoodOutline, fishOutline, heart, heartOutline, iceCreamOutline, leafOutline,
  locationOutline, pizzaOutline, restaurantOutline, star, starOutline,
} from 'ionicons/icons';
import { CRAVINGS, CRAVING_ICON, Coords, UserPreferences } from '../models/place.model';
import { FOOD_ICONS } from '../icons/food.icons';
import { LoaderComponent } from '../components/loader/loader.component';
import { LocationService } from '../services/location.service';
import { RestaurantService } from '../services/restaurant.service';
import { UserDataService } from '../services/user-data.service';
import { AuthService } from '../services/auth.service';
import { Match, formatKm, rankPlaces } from './decide.util';

const BUDGETS = [
  { value: 1, label: '₱ Budget' },
  { value: 2, label: '₱₱ Mid-range' },
  { value: 3, label: '₱₱₱ Premium' },
];
const DISTANCES = [1, 3, 5, 10, 20, 30];

/** Human label for a fix; tolerates Coords before accuracy/fallback land. */
export function formatLocationLabel(c: Coords): string {
  const base = `${c.lat.toFixed(4)}, ${c.lng.toFixed(4)}`;
  if ((c as { fallback?: unknown }).fallback === true) return `${base} (default area)`;
  const accuracy = (c as { accuracy?: unknown }).accuracy;
  if (typeof accuracy === 'number' && Number.isFinite(accuracy)) {
    return `${base} (±${Math.round(accuracy)}m)`;
  }
  return base;
}

@Component({
  selector: 'app-decide',
  standalone: true,
  templateUrl: './decide.page.html',
  styleUrls: ['./decide.page.scss'],
  imports: [
    FormsModule, IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonIcon,
    IonContent, IonChip, IonProgressBar, IonToggle, IonItem, IonLabel,
    LoaderComponent,
  ],
})
export class DecidePage {
  private restaurants = inject(RestaurantService);
  private location = inject(LocationService);
  readonly userData = inject(UserDataService);
  private auth = inject(AuthService);
  private router = inject(Router);

  readonly cravings = CRAVINGS;
  readonly budgets = BUDGETS;
  readonly distances = DISTANCES;

  readonly step = signal(0);
  readonly loading = signal(false);
  readonly matches = signal<Match[]>([]);
  readonly problem = signal('');
  readonly locationLabel = signal('Locating…');

  readonly answers = signal<UserPreferences>({
    cravings: [],
    maxPrice: 0,
    maxDistance: 5,
    openOnly: true,
  });
  readonly round = Math.round;

  /** Restaurant accounts never save; unknown role (signed-in, profile loading) hides until it resolves. */
  readonly canSave = computed(() => {
    const role = this.auth.role();
    if (role) return role !== 'restaurant';
    return !this.auth.user();
  });

  constructor() {
    addIcons({ ...FOOD_ICONS,
      arrowBackOutline, arrowForwardOutline, cafeOutline, diceOutline,
      fastFoodOutline, fishOutline, heart, heartOutline, iceCreamOutline, leafOutline,
      locationOutline, pizzaOutline, restaurantOutline, star, starOutline,
    });
  }

  icon(name: string) {
    return CRAVING_ICON[name] ?? 'restaurant-outline';
  }

  initialOf(name: string) {
    // Used via {{ }} interpolation, so return the raw character (Angular escapes it).
    return (name.trim().charAt(0) || 'G').toUpperCase();
  }

  km(meters: number) {
    return formatKm(meters);
  }

  ionViewWillEnter() {
    if (!this.locationLabel() || this.locationLabel() === 'Locating…') {
      this.location.getPosition()
        .then(p => this.locationLabel.set(formatLocationLabel(p)))
        .catch(() => this.locationLabel.set('Location unavailable — using your last known area'));
    }
  }

  toggleCraving(name: string) {
    this.answers.update(a => ({
      ...a,
      cravings: a.cravings.includes(name)
        ? a.cravings.filter(c => c !== name)
        : [...a.cravings, name],
    }));
  }

  has(craving: string) {
    return this.answers().cravings.includes(craving);
  }

  setBudget(value: number) {
    this.answers.update(a => ({ ...a, maxPrice: value }));
  }

  setDistance(value: number) {
    this.answers.update(a => ({ ...a, maxDistance: value }));
  }

  setOpenOnly(value: boolean) {
    this.answers.update(a => ({ ...a, openOnly: value }));
  }

  canAdvance() {
    const a = this.answers();
    if (this.step() === 0) return a.cravings.length > 0;
    return true;
  }

  async next() {
    if (this.step() < 3) {
      if (!this.canAdvance()) return;
      this.step.update(s => s + 1);
      if (this.step() === 3) await this.decide();
      return;
    }
    await this.decide();
  }

  back() {
    if (this.step() === 0) {
      void this.router.navigateByUrl('/tabs/discover');
      return;
    }
    this.matches.set([]);
    this.problem.set('');
    this.step.update(s => s - 1);
  }

  async decide() {
    this.loading.set(true);
    this.problem.set('');
    this.matches.set([]);
    const a = this.answers();
    try {
      const center = await this.location.getPosition();
      const radius = a.maxDistance * 1000;
      const places = await this.restaurants.getNearby(center, radius);
      const menus = await this.restaurants.getMenus(places.map(p => p.id));
      const ranked = rankPlaces(places, menus, a);
      this.matches.set(ranked.slice(0, 5));

      if (!places.length) {
        this.problem.set(`No restaurants within ${a.maxDistance} km yet. Try a wider distance.`);
      } else if (!ranked.length) {
        this.problem.set('Nothing matches those filters yet. Try a higher budget or a wider distance.');
      }
    } catch {
      this.problem.set('Could not load recommendations. Check your connection and Firestore rules.');
    }
    this.loading.set(false);
  }

  /** Turns the answers into saved preferences, then hands the user back to Discover. */
  async applyToDiscover() {
    const a = this.answers();
    await this.userData.savePreferences({
      ...a,
      // The wizard asks in kilometres; the shared preference is stored in metres,
      // so 5 means 5m otherwise and no Preferences segment matches it.
      maxDistance: a.maxDistance * 1000,
      onboarded: this.userData.preferences().onboarded,
      decideCompleted: true,
    });
    await this.router.navigateByUrl('/tabs/discover', { replaceUrl: true });
  }

  async save(place: Match['place']) {
    if (!this.canSave()) return;
    await this.userData.toggleFavorite(place);
  }

  open(id: string) {
    void this.router.navigateByUrl(`/tabs/place/${id}`);
  }
}

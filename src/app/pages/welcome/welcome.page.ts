import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import {
  IonButton, IonButtons, IonChip, IonContent, IonHeader, IonIcon, IonProgressBar, IonTitle,
  IonToolbar, IonToggle, IonItem, IonLabel,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  arrowBackOutline, arrowForwardOutline, beerOutline, cafeOutline, eggOutline, fastFoodOutline,
  fishOutline, flameOutline, iceCreamOutline, leafOutline, locationOutline, nutritionOutline,
  pizzaOutline, restaurantOutline, sparklesOutline,
} from 'ionicons/icons';
import { CRAVINGS, CRAVING_ICON, DEFAULT_PREFERENCES } from '../../models/place.model';
import { LottieComponent } from '../../components/lottie/lottie.component';
import { LocationService } from '../../services/location.service';
import { UserDataService } from '../../services/user-data.service';

const BUDGETS = [
  { value: 1, label: '₱' },
  { value: 2, label: '₱₱' },
  { value: 3, label: '₱₱₱' },
  { value: 0, label: 'Any' },
];

@Component({
  selector: 'app-welcome',
  standalone: true,
  templateUrl: './welcome.page.html',
  styleUrls: ['./welcome.page.scss'],
  imports: [
    FormsModule, IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonIcon, IonContent,
    IonChip, IonProgressBar, IonToggle, IonItem, IonLabel, LottieComponent,
  ],
})
export class WelcomePage {
  private userData = inject(UserDataService);
  private location = inject(LocationService);
  private router = inject(Router);

  readonly cravings = CRAVINGS;
  readonly budgets = BUDGETS;
  readonly step = signal(0);
  readonly saving = signal(false);
  readonly problem = signal('');
  readonly locationState = signal<'idle' | 'busy' | 'ok' | 'fail'>('idle');

  readonly cravingsPicked = signal<string[]>([]);
  readonly budget = signal(0);
  readonly openOnly = signal(false);

  constructor() {
    addIcons({
      arrowBackOutline, arrowForwardOutline, beerOutline, cafeOutline, eggOutline, fastFoodOutline,
      fishOutline, flameOutline, iceCreamOutline, leafOutline, locationOutline, nutritionOutline,
      pizzaOutline, restaurantOutline, sparklesOutline,
    });
    const prefs = this.userData.preferences();
    if (prefs.cravings.length) this.cravingsPicked.set(prefs.cravings);
    if (prefs.maxPrice) this.budget.set(prefs.maxPrice);
    this.openOnly.set(prefs.openOnly);
  }

  icon(name: string) {
    return CRAVING_ICON[name] ?? 'restaurant-outline';
  }

  toggle(craving: string) {
    this.cravingsPicked.update(list =>
      list.includes(craving) ? list.filter(c => c !== craving) : [...list, craving],
    );
  }

  has(craving: string) {
    return this.cravingsPicked().includes(craving);
  }

  async useLocation() {
    this.locationState.set('busy');
    try {
      await this.location.getPosition();
      this.locationState.set('ok');
    } catch {
      this.locationState.set('fail');
    }
  }

  async finish() {
    this.saving.set(true);
    this.problem.set('');
    try {
      const saved = await this.userData.savePreferences({
        ...DEFAULT_PREFERENCES,
        ...this.userData.preferences(),
        cravings: this.cravingsPicked(),
        maxPrice: this.budget(),
        openOnly: this.openOnly(),
        onboarded: true,
      });
      // Stay put when the write fails: leaving now replays this flow on every launch.
      if (!saved) {
        this.problem.set('Could not save your setup. Check your connection, then try again.');
        this.saving.set(false);
        return;
      }
      await this.router.navigateByUrl('/tabs/discover', { replaceUrl: true });
    } catch {
      this.problem.set('Could not save your setup. You can still browse — try again later.');
      this.saving.set(false);
    }
  }

  async skip() {
    this.saving.set(true);
    this.problem.set('');
    const saved = await this.userData.savePreferences({ ...this.userData.preferences(), onboarded: true });
    this.saving.set(false);
    if (!saved) {
      this.problem.set('Could not save your setup. Check your connection, then try again.');
      return;
    }
    await this.router.navigateByUrl('/tabs/discover', { replaceUrl: true });
  }
}


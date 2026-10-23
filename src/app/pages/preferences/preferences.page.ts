import { Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  IonBackButton, IonButtons, IonButton, IonChip, IonContent, IonHeader, IonLabel,
  IonSegment, IonSegmentButton, IonTitle, IonToggle, IonToolbar, IonIcon,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  cafeOutline, checkmarkCircle, fastFoodOutline, fishOutline,
  iceCreamOutline, leafOutline, pizzaOutline, restaurantOutline, sparklesOutline,
} from 'ionicons/icons';

import { CRAVING_ICON, CRAVINGS, UserPreferences } from '../../models/place.model';
import { FOOD_ICONS } from '../../icons/food.icons';
import { UserDataService } from '../../services/user-data.service';

@Component({
  selector: 'app-preferences',
  templateUrl: 'preferences.page.html',
  styleUrls: ['preferences.page.scss'],
  imports: [
    IonHeader, IonToolbar, IonTitle, IonButtons, IonBackButton, IonContent,
    IonChip, IonLabel, IonSegment, IonSegmentButton, IonToggle, IonButton, IonIcon,
  ],
})
export class PreferencesPage {
  readonly userData = inject(UserDataService);
  readonly cravings = CRAVINGS;
  readonly cravingIcon = CRAVING_ICON;

  readonly form = signal<UserPreferences>({
    cravings: [],
    maxPrice: 0,
    maxDistance: 0,
    openOnly: false,
  });
  readonly saved = signal(false);

  private router = inject(Router);

  constructor() {
    addIcons({ ...FOOD_ICONS,
      cafeOutline, checkmarkCircle, fastFoodOutline, fishOutline,
      iceCreamOutline, leafOutline, pizzaOutline, restaurantOutline, sparklesOutline,
    });
  }

  async ionViewWillEnter() {
    await this.userData.load();
    this.form.set({ ...this.userData.preferences(), cravings: [...this.userData.preferences().cravings] });
  }

  patch(next: Partial<UserPreferences>) {
    this.form.update(f => ({ ...f, ...next }));
  }

  toggleCraving(c: string) {
    const active = new Set(this.form().cravings);
    active.has(c) ? active.delete(c) : active.add(c);
    this.patch({ cravings: [...active] });
  }

  hasCraving(c: string) {
    return this.form().cravings.includes(c);
  }

  async save() {
    if (!(await this.userData.savePreferences(this.form()))) return;
    this.saved.set(true);
    setTimeout(() => this.saved.set(false), 1800);
  }

  reset() {
    // Taste defaults only: keep onboarding state, clear the Decide flag so the
    // Home prompt offers the flow again.
    this.form.set({ ...this.form(), cravings: [], maxPrice: 0, maxDistance: 0, openOnly: false, decideCompleted: false });
  }

  back() {
    this.router.navigateByUrl('/tabs/account');
  }
}

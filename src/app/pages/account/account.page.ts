import { Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList,
  IonNote, IonTitle, IonToolbar,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  cameraOutline, diceOutline, heartOutline, helpCircleOutline, logOutOutline, mapOutline,
  restaurantOutline, settingsOutline, shieldCheckmarkOutline,
  shieldOutline, sparklesOutline, storefrontOutline,
} from 'ionicons/icons';
import { AuthService } from '../../services/auth.service';
import { NotificationService } from '../../services/notification.service';
import { RestaurantService } from '../../services/restaurant.service';
import { UserDataService } from '../../services/user-data.service';
import { PhotoService, validateMenuPhoto } from '../../services/photo.service';
import { LoaderComponent } from '../../components/loader/loader.component';

@Component({
  selector: 'app-account',
  templateUrl: 'account.page.html',
  styleUrls: ['account.page.scss'],
  imports: [
    IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonIcon, IonContent,
    IonList, IonItem, IonLabel, IonNote, LoaderComponent,
  ],
})
export class AccountPage {
  readonly auth = inject(AuthService);
  readonly userData = inject(UserDataService);
  readonly isRestaurant = computed(() => this.auth.role() === 'restaurant');
  readonly isAdmin = computed(() => this.auth.role() === 'admin');
  readonly identityLabel = computed(() =>
    this.isRestaurant() ? 'Restaurant' : this.isAdmin() ? 'Admin' : 'Customer',
  );
  readonly identityIcon = computed(() =>
    this.isRestaurant() ? 'storefront-outline' : this.isAdmin() ? 'shield-outline' : 'restaurant-outline',
  );
  readonly notifications = inject(NotificationService);
  readonly signedIn = computed(() => !!this.auth.user());
  readonly savedCount = computed(() => this.userData.favorites().length);
  readonly restaurantName = signal('');
  readonly loading = signal(false);
  readonly err = signal('');
  readonly uploadingPhoto = signal(false);
  readonly photoErr = signal('');

  private restaurants = inject(RestaurantService);
  private photos = inject(PhotoService);
  private router = inject(Router);

  constructor() {
    addIcons({
      cameraOutline, diceOutline, heartOutline, helpCircleOutline, logOutOutline, mapOutline,
      restaurantOutline, settingsOutline, shieldCheckmarkOutline,
      shieldOutline, sparklesOutline, storefrontOutline,
    });
  }

  async ionViewWillEnter() {
    this.err.set('');
    if (this.signedIn()) {
      void this.userData.load();
      void this.notifications.load();
    }
    if (!this.isRestaurant() || !this.auth.user()) return;

    this.loading.set(true);
    try {
      const place = await this.restaurants.getById(this.auth.user()!.uid);
      this.restaurantName.set(place?.name ?? '');
    } catch {
      this.err.set('Could not load your restaurant status.');
    }
    this.loading.set(false);
  }

  go(path: string) {
    this.router.navigateByUrl(path);
  }

  async changePhoto(event: Event) {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0] ?? null;
    if (input) input.value = '';
    const uid = this.auth.user()?.uid;
    if (!file || !uid) return;
    const problem = validateMenuPhoto(file);
    if (problem) {
      this.photoErr.set(problem);
      return;
    }
    this.photoErr.set('');
    this.uploadingPhoto.set(true);
    try {
      const url = await this.photos.uploadAvatar(uid, file);
      await this.auth.updatePhotoURL(url);
      this.userData.photoURL.set(url);
    } catch (e) {
      this.photoErr.set(e instanceof Error ? e.message : 'Could not upload that photo.');
    }
    this.uploadingPhoto.set(false);
  }

  async logout() {
    await this.auth.logout();
    this.router.navigateByUrl('/login', { replaceUrl: true });
  }
}
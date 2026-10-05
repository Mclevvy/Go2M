import { Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  IonButton, IonButtons, IonChip, IonContent, IonHeader, IonIcon, IonItem, IonLabel,
  IonList, IonSegment, IonSegmentButton, IonTitle, IonToolbar,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { heartOutline, searchOutline, timeOutline, trashOutline } from 'ionicons/icons';

import { Place, DishFavorite } from '../../models/place.model';
import { UserDataService } from '../../services/user-data.service';
import { formatDistance } from '../../services/geo.util';
import { LoaderComponent } from '../../components/loader/loader.component';
import { EmptyComponent } from '../../components/empty/empty.component';

type ViewKey = 'favorites' | 'dishes' | 'recent' | 'searches';

@Component({
  selector: 'app-saved',
  templateUrl: 'saved.page.html',
  styleUrls: ['saved.page.scss'],
  imports: [
    IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonIcon, IonContent,
    IonSegment, IonSegmentButton, IonList, IonItem, IonLabel, IonChip,
    LoaderComponent, EmptyComponent,
  ],
})
export class SavedPage {
  readonly userData = inject(UserDataService);
  readonly view = signal<ViewKey>('favorites');
  readonly formatDistance = formatDistance;

  readonly items = computed<Place[]>(() => {
    const v = this.view();
    if (v === 'favorites') return this.userData.favorites();
    if (v === 'recent') return this.userData.recentlyViewed();
    return [];
  });

  initialOf(name: string) {
    return (name.trim().charAt(0) || 'G').toUpperCase();
  }

  readonly dishes = computed<DishFavorite[]>(() =>
    this.view() === 'dishes' ? this.userData.dishFavorites() : [],
  );

  private router = inject(Router);

  constructor() {
    addIcons({ heartOutline, searchOutline, timeOutline, trashOutline });
  }

  async ionViewWillEnter() {
    await this.userData.load();
  }

  setView(v: any) {
    this.view.set(v.detail.value as ViewKey);
  }

  open(p: Place) {
    this.router.navigate(['/place', p.id]);
  }

  openDish(d: DishFavorite) {
    this.router.navigate(['/place', d.restaurantId]);
  }

  async unsaveDish(d: DishFavorite) {
    await this.userData.toggleDishFavorite(d);
  }

  useSearch(term: string) {
    this.router.navigate(['/tabs/discover'], { queryParams: { q: term } });
  }

  async clear() {
    if (this.view() === 'searches') await this.userData.clearSearches();
    else await this.userData.clearHistory();
  }
}

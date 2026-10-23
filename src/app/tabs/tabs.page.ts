import { Component, computed, inject } from '@angular/core';
import { IonIcon, IonLabel, IonTabBar, IonTabButton, IonTabs } from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  calendarOutline, heartOutline, home, personCircleOutline,
  storefrontOutline,
} from 'ionicons/icons';
import { AuthService } from '../services/auth.service';

@Component({
  selector: 'app-tabs',
  templateUrl: 'tabs.page.html',
  styleUrls: ['tabs.page.scss'],
  imports: [
    IonTabs, IonTabBar, IonTabButton, IonLabel, IonIcon,
  ],
})
export class TabsPage {
  readonly auth = inject(AuthService);
  readonly isRestaurant = computed(() => this.auth.role() === 'restaurant');

  constructor() {
    addIcons({
      calendarOutline, heartOutline, home, personCircleOutline,
      storefrontOutline,
    });
  }
}

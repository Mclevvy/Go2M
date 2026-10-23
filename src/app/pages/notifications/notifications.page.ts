import { Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import {
  IonBadge, IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList,
  IonNote, IonTitle, IonToolbar,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  arrowBackOutline, calendarOutline, chatbubbleEllipsesOutline, chatbubbleOutline, flagOutline,
  pricetagOutline, shieldCheckmarkOutline, sparklesOutline, starOutline, trashOutline,
} from 'ionicons/icons';
import { NotificationService } from '../../services/notification.service';
import { KIND_COLORS, KIND_ICONS, timeAgo } from '../../models/notification.model';
import { LoaderComponent } from '../../components/loader/loader.component';
import { EmptyComponent } from '../../components/empty/empty.component';

@Component({
  selector: 'app-notifications',
  standalone: true,
  templateUrl: './notifications.page.html',
  styleUrls: ['./notifications.page.scss'],
  imports: [
    IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonIcon, IonContent, IonList, IonItem,
    IonLabel, IonNote, IonBadge, LoaderComponent, EmptyComponent,
  ],
})
export class NotificationsPage {
  readonly notifications = inject(NotificationService);
  private router = inject(Router);

  constructor() {
    addIcons({
      arrowBackOutline, calendarOutline, chatbubbleEllipsesOutline, chatbubbleOutline, flagOutline,
      pricetagOutline, shieldCheckmarkOutline, sparklesOutline, starOutline, trashOutline,
    });
  }

  ionViewWillEnter() {
    void this.notifications.load();
  }

  icon(kind: string) {
    return KIND_ICONS[kind as keyof typeof KIND_ICONS] ?? 'sparkles-outline';
  }

  color(kind: string) {
    return KIND_COLORS[kind as keyof typeof KIND_COLORS] ?? 'secondary';
  }

  ago(ms: number) {
    return timeAgo(ms);
  }

  goBack() {
    void this.router.navigateByUrl('/tabs/account', { replaceUrl: true });
  }

  async open(id: string, link: string) {
    await this.notifications.markRead(id);
    if (link) await this.router.navigateByUrl(link);
  }
}

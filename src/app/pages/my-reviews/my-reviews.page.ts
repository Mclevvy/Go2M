import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { Router } from '@angular/router';
import { addIcons } from 'ionicons';
import { createOutline, star, starOutline, timeOutline } from 'ionicons/icons';
import {
  IonHeader, IonToolbar, IonTitle, IonButtons, IonBackButton, IonContent, IonIcon, IonButton,
} from '@ionic/angular';
import { MyReviewRef } from '../../models/place.model';
import { timeAgo } from '../../models/notification.model';
import { AuthService } from '../../services/auth.service';
import { UserDataService } from '../../services/user-data.service';
import { LoaderComponent } from '../../components/loader/loader.component';
import { EmptyComponent } from '../../components/empty/empty.component';

/**
 * "My Reviews" — a read-only list of the reviews this account wrote.
 *
 * Deliberately not an editor. Each row links to the restaurant page, which already
 * owns the edit form; keeping the only writable copy of a review at
 * restaurants/{rid}/reviews/{uid} means an edit can never leave two versions that
 * disagree.
 */
@Component({
  selector: 'app-my-reviews',
  templateUrl: './my-reviews.page.html',
  styleUrls: ['./my-reviews.page.scss'],
  imports: [IonHeader, IonToolbar, IonTitle, IonButtons, IonBackButton, IonContent, IonIcon, IonButton, LoaderComponent, EmptyComponent],
})
export class MyReviewsPage implements OnInit {
  readonly reviews = computed(() => this.userData.myReviews());
  readonly loading = signal(true);

  private auth = inject(AuthService);
  private userData = inject(UserDataService);
  private router = inject(Router);

  constructor() {
    addIcons({ createOutline, star, starOutline, timeOutline });
  }

  ngOnInit() {
    // load() runs at sign-in; this only covers arriving on the page directly.
    if (!this.userData.ready()) void this.userData.load();
    this.loading.set(false);
  }

  isEdited(review: MyReviewRef): boolean {
    return review.updatedAt > review.createdAt;
  }

  /** "Edited 2d ago" for a revised review, "3d ago" for the original. */
  label(review: MyReviewRef): string {
    const stamp = this.isEdited(review) ? review.updatedAt : review.createdAt;
    const base = timeAgo(stamp);
    return this.isEdited(review) ? `Edited ${base.toLowerCase()}` : base;
  }

  /** Opening the restaurant is how an edit starts; the place page owns the form. */
  edit(review: MyReviewRef) {
    void this.router.navigate(['/place', review.restaurantId]);
  }
}
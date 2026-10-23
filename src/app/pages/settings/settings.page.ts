import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import {
  IonAccordion, IonAccordionGroup, IonButton, IonButtons, IonContent, IonHeader, IonIcon,
  IonInput, IonInputPasswordToggle, IonItem, IonLabel, IonList, IonNote, IonSegment, IonSegmentButton,
  IonTitle, IonToolbar,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  alertCircleOutline, arrowBackOutline, chevronForwardOutline, cloudOfflineOutline, contrastOutline,
  helpCircleOutline, lockClosedOutline, logOutOutline, mailOutline, moonOutline, restaurantOutline,
  shieldCheckmarkOutline, shieldOutline, storefrontOutline, sunnyOutline, trashOutline,
} from 'ionicons/icons';
import { AccountService } from '../../services/account.service';
import { AuthService } from '../../services/auth.service';
import { LoaderComponent } from '../../components/loader/loader.component';
import { PinService, validatePin } from '../../services/pin.service';
import { ThemeMode, ThemeService } from '../../services/theme.service';
import { UserDataService } from '../../services/user-data.service';
import { checkPassword, samePassword } from './password.util';

type Section = 'account' | 'appearance' | 'security' | 'privacy' | 'help' | 'legal';

const SECTIONS: Array<{ id: Section; label: string; icon: string }> = [
  { id: 'account', label: 'Account', icon: 'mail-outline' },
  { id: 'appearance', label: 'Appearance', icon: 'contrast-outline' },
  { id: 'security', label: 'Security', icon: 'lock-closed-outline' },
  { id: 'privacy', label: 'Privacy & data', icon: 'shield-checkmark-outline' },
  { id: 'help', label: 'Help', icon: 'help-circle-outline' },
  { id: 'legal', label: 'Legal', icon: 'cloud-offline-outline' },
];

const FAQ: Array<{ q: string; a: string; audience: 'owner' | 'customer' | 'both' }> = [
  {
    q: 'My restaurant is not showing on Discover. Why?',
    audience: 'owner',
    a: 'New listings start as pending and stay hidden until an admin approves them. The Manage tab shows your current status at the top.',
  },
  {
    q: 'How do I change my location?',
    audience: 'owner',
    a: 'Go to My Restaurant and update the address and coordinates, or tap the location picker in the address field. Then save.',
  },
  {
    q: 'Why did my photo not appear?',
    audience: 'owner',
    a: 'Menu and listing photos are stored on Supabase. Uploads fail when Supabase is not configured, the bucket is missing, or its storage policies do not allow your folder. Listings keep their existing image until an upload succeeds.',
  },
  {
    q: 'How do I remove a menu item?',
    audience: 'owner',
    a: 'Use the switch next to an item to mark it unavailable, or delete it entirely with the bin button. Unavailable items stay off the customer menu.',
  },
  {
    q: 'Can I use Go2M without location access?',
    audience: 'customer',
    a: 'Yes. Without location, Discover falls back to your last known area and you can still search and filter manually.',
  },
  {
    q: 'How do I report a wrong listing?',
    audience: 'customer',
    a: 'Open the restaurant and tap Report. An admin reviews every report from the admin console.',
  },
  {
    q: 'What does the app PIN do?',
    audience: 'both',
    a: 'The optional PIN only unlocks Go2M on a device where you are already signed in. It never replaces your password: signing out, signing in on another device, or forgetting the PIN still requires the full password.',
  },
  {
    q: 'I forgot my app PIN. What now?',
    audience: 'both',
    a: 'Sign out from the Account tab and sign back in with your email and password, then set a fresh PIN in Settings → Security. The old PIN cannot be recovered because only its salted hash is stored.',
  },
  {
    q: 'How do I switch between light and dark mode?',
    audience: 'both',
    a: 'Open Settings → Appearance and pick Light, Dark, or System. System follows your phone or browser setting automatically.',
  },
  {
    q: 'I uploaded a cover photo but it is not showing. Why?',
    audience: 'owner',
    a: 'The photo uploads first and the listing saves second. If saving fails — for example the listing was rejected by the server rules — the photo stays staged but unpublished. Fix the error shown under the Save button and press Save again.',
  },
  {
    q: 'How do I set my restaurant location without GPS?',
    audience: 'owner',
    a: 'On the Manage tab tap “Pin manually on map”, drag the pin or tap the map where your restaurant is, confirm the pin, then save. Stand at the shop when using “Use my current location” for the most accurate result.',
  },
  {
    q: 'What happens when I delete my account?',
    audience: 'both',
    a: 'Everything is removed: your profile, saved places, history, searches and notifications — plus your listing, menu, reviews and promotions if you own a restaurant. This cannot be undone, so export anything you need first.',
  },
  {
    q: 'How do customer reviews and ratings work?',
    audience: 'both',
    a: 'Each customer can leave one review per restaurant and update it later. The star average recalculates automatically. Owners cannot review their own listing, and fake or abusive reviews are removed by moderators.',
  },
];

@Component({
  selector: 'app-settings',
  standalone: true,
  templateUrl: './settings.page.html',
  styleUrls: ['./settings.page.scss'],
  imports: [
    FormsModule, IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonIcon,
    IonContent, IonList, IonItem, IonLabel, IonNote, IonInput, IonInputPasswordToggle, IonSegment, IonSegmentButton,
    IonAccordionGroup, IonAccordion, LoaderComponent,
  ],
})
export class SettingsPage {
  readonly auth = inject(AuthService);
  readonly pins = inject(PinService);
  readonly userData = inject(UserDataService);
  readonly account = inject(AccountService);
  readonly theme = inject(ThemeService);

  readonly sections = SECTIONS;
  // Role-filtered FAQ: owners see owner+shared, everyone else (customer, admin) sees customer+shared.
  get faq() {
    const owner = this.isOwner();
    return FAQ.filter((f) => f.audience === 'both' || (owner ? f.audience === 'owner' : f.audience === 'customer'));
  }
  readonly section = signal<Section>('account');

  readonly busy = signal(false);
  readonly note = signal('');
  readonly problem = signal('');

  // security
  readonly currentPw = signal('');
  readonly newPw = signal('');
  readonly confirmPw = signal('');
  readonly pwProblems = signal<string[]>([]);
  readonly pinPw = signal('');
  readonly newPin = signal('');
  readonly confirmPin = signal('');

  // destructive
  readonly deleteConfirm = signal('');
  readonly deleteVerify = signal('');
  readonly usage = signal<Record<string, number> | null>(null);

  constructor() {
    addIcons({
      alertCircleOutline, arrowBackOutline, chevronForwardOutline, cloudOfflineOutline,
      contrastOutline, helpCircleOutline, lockClosedOutline, logOutOutline, mailOutline,
      moonOutline, restaurantOutline, shieldCheckmarkOutline, shieldOutline, storefrontOutline,
      sunnyOutline, trashOutline,
    });
  }

  private router = inject(Router);
  readonly go = (path: string) => this.router.navigateByUrl(path);

  readonly roleLabel = computed(() => {
    const role = this.auth.role();
    return role === 'restaurant' ? 'Restaurant owner' : role === 'admin' ? 'Admin' : 'Customer';
  });

  /** Owners have no saved-places or cravings concept — those rows are customer-only. */
  readonly isOwner = computed(() => this.auth.role() === 'restaurant');

  readonly roleIcon = computed(() => {
    const role = this.auth.role();
    return role === 'restaurant' ? 'storefront-outline' : role === 'admin' ? 'shield-outline' : 'restaurant-outline';
  });

  get strength() {
    return checkPassword(this.newPw());
  }

  open(section: Section) {
    this.section.set(section);
    this.note.set('');
    this.problem.set('');
    // Plaintext passwords and PINs are signals on this component, so leaving the
    // section has to clear them rather than leaving them in memory and re-rendering.
    this.currentPw.set('');
    this.newPw.set('');
    this.confirmPw.set('');
    this.pinPw.set('');
    this.newPin.set('');
    this.confirmPin.set('');
    this.pwProblems.set([]);
    if (section === 'privacy') {
      this.busy.set(true);
      this.account.usage()
        .then(u => this.usage.set(u))
        .catch(() => this.problem.set('Could not read your stored data.'))
        .finally(() => this.busy.set(false));
    }
  }

  setTheme(value: string) {
    const mode: ThemeMode = value === 'light' || value === 'dark' ? value : 'system';
    this.theme.setMode(mode);
    this.note.set(`Appearance set to ${mode}.`);
  }

  // ---------- security ----------

  async changePassword() {
    this.problem.set('');
    this.note.set('');
    const next = this.newPw();
    if (!checkPassword(next).ok) {
      this.pwProblems.set(checkPassword(next).problems);
      return;
    }
    if (!samePassword(next, this.confirmPw())) {
      this.problem.set('The two new passwords do not match.');
      return;
    }
    this.pwProblems.set([]);

    this.busy.set(true);
    try {
      await this.auth.changePassword(this.currentPw(), next);
      this.currentPw.set('');
      this.newPw.set('');
      this.confirmPw.set('');
      this.note.set('Password updated.');
    } catch (e: any) {
      const code = e?.code ?? '';
      this.problem.set(
        code === 'auth/wrong-password' || code === 'auth/invalid-credential'
          ? 'Your current password is not correct.'
          : code === 'auth/weak-password'
            ? 'That password is too weak.'
            : code === 'auth/requires-recent-login'
              ? 'Please log in again before changing your password.'
              : 'Could not change the password. Try again.',
      );
    }
    this.busy.set(false);
  }

  async savePin() {
    this.problem.set('');
    this.note.set('');
    const uid = this.auth.user()?.uid;
    if (!uid) {
      this.problem.set('Please sign in again before setting an app PIN.');
      return;
    }
    const pin = this.newPin().trim();
    const confirm = this.confirmPin().trim();
    const pinProblem = validatePin(pin);
    if (pinProblem) {
      this.problem.set(pinProblem);
      return;
    }
    if (pin !== confirm) {
      this.problem.set('The two PIN entries do not match.');
      return;
    }
    if (!this.pinPw()) {
      this.problem.set('Enter your current password to enable the app PIN.');
      return;
    }

    this.busy.set(true);
    try {
      await this.auth.reauthenticate(this.pinPw());
      await this.pins.setup(uid, pin);
      this.pinPw.set('');
      this.newPin.set('');
      this.confirmPin.set('');
      this.note.set('App PIN is on for this device.');
    } catch (e: any) {
      const code = e?.code ?? '';
      this.problem.set(
        code === 'auth/wrong-password' || code === 'auth/invalid-credential'
          ? 'Your current password is not correct.'
          : code === 'auth/requires-recent-login'
            ? 'Please log in again before setting an app PIN.'
            : e?.message === 'PIN_UNAVAILABLE'
              ? 'This device cannot securely store an app PIN.'
              : 'Could not set the app PIN. Try again.',
      );
    }
    this.busy.set(false);
  }

  async disablePin() {
    this.problem.set('');
    this.note.set('');
    const uid = this.auth.user()?.uid;
    if (!uid) {
      this.problem.set('Please sign in again before changing the app PIN.');
      return;
    }
    if (!this.pinPw()) {
      this.problem.set('Enter your current password to turn off the app PIN.');
      return;
    }

    this.busy.set(true);
    try {
      await this.auth.reauthenticate(this.pinPw());
      this.pins.disable(uid);
      this.pinPw.set('');
      this.newPin.set('');
      this.confirmPin.set('');
      this.note.set('App PIN is off for this device.');
    } catch (e: any) {
      const code = e?.code ?? '';
      this.problem.set(
        code === 'auth/wrong-password' || code === 'auth/invalid-credential'
          ? 'Your current password is not correct.'
          : code === 'auth/requires-recent-login'
            ? 'Please log in again before changing the app PIN.'
            : 'Could not change the app PIN. Try again.',
      );
    }
    this.busy.set(false);
  }

  async signOut() {
    await this.auth.logout();
    await this.router.navigateByUrl('/login', { replaceUrl: true });
  }

  // ---------- privacy ----------

  async clear(what: 'history' | 'searches' | 'favorites' | 'all') {
    this.busy.set(true);
    this.problem.set('');
    this.note.set('');
    try {
      if (what === 'history') await this.userData.clearHistory();
      else if (what === 'searches') await this.userData.clearSearches();
      else if (what === 'favorites') await this.userData.clearFavorites();
      else await this.account.clearUserData();
      await this.userData.load();
      this.usage.set(await this.account.usage());
      this.note.set(
        what === 'all'
          ? 'All your saved data was deleted.'
          : `Your ${what} ${what === 'searches' ? 'were' : 'was'} cleared.`,
      );
    } catch {
      this.problem.set('Could not delete that data. Check your Firestore rules.');
    }
    this.busy.set(false);
  }

  async deleteAccount() {
    const user = this.auth.user();
    if (!user) return;
    if (this.deleteConfirm() !== 'DELETE') {
      this.problem.set('Type DELETE to confirm.');
      return;
    }
    this.busy.set(true);
    this.problem.set('');
    try {
      // Firestore refuses deletes from a stale session, so re-authenticate first.
      await this.auth.reauthenticate(this.deleteVerify());
      await this.account.deleteAccount(user);
      await this.auth.logout();
      await this.router.navigateByUrl('/login', { replaceUrl: true });
    } catch (e: any) {
      this.problem.set(
        e?.code === 'auth/wrong-password' || e?.code === 'auth/invalid-credential'
          ? 'That password is not correct.'
          : e?.code === 'auth/requires-recent-login'
            ? 'Please log in again, then retry.'
            : 'Could not delete the account. Check your Firestore rules.',
      );
      this.busy.set(false);
    }
  }
}

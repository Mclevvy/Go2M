import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import {
  IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonInput, IonInputPasswordToggle, IonNote, IonSpinner, IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  arrowBackOutline, checkmarkCircleOutline, lockClosedOutline, mailOutline, paperPlaneOutline,
} from 'ionicons/icons';
import { AuthService } from '../../services/auth.service';
import { checkPassword, samePassword } from '../settings/password.util';

type Stage = 'choose' | 'new';

@Component({
  selector: 'app-reset-password',
  standalone: true,
  templateUrl: './reset-password.page.html',
  styleUrls: ['reset-password.page.scss'],
  imports: [
    FormsModule, IonHeader, IonToolbar, IonTitle, IonButtons, IonContent, IonInput, IonInputPasswordToggle, IonButton,
    IonIcon, IonNote, IonSpinner,
  ],
})
export class ResetPasswordPage {
  readonly stage = signal<Stage>('choose');
  readonly email = signal('');
  readonly busy = signal(false);
  readonly checking = signal(true);
  readonly sent = signal(false);
  readonly done = signal(false);
  readonly error = signal('');

  /** Only the emailed address, so a stale form cannot retarget another account. */
  readonly resetEmail = signal('');
  readonly oobCode = signal('');
  readonly newPw = signal('');
  readonly confirmPw = signal('');
  readonly pwProblems = signal<string[]>([]);

  private auth = inject(AuthService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);

  constructor() {
    addIcons({
      arrowBackOutline, checkmarkCircleOutline, lockClosedOutline, mailOutline,
      paperPlaneOutline,
    });
    void this.openFromLink();
  }

  /** Firebase redirects here with ?mode=resetPassword&oobCode=... after the email is clicked. */
  private async openFromLink() {
    const params = this.route.snapshot.queryParamMap;
    const code = params.get('oobCode');
    if (!code) {
      this.checking.set(false);
      return;
    }
    // recoverEmail / verifyEmail links carry an oobCode too, but it is not a
    // password reset code: say so instead of calling Firebase and showing a
    // generic "expired" message.
    const mode = params.get('mode');
    if (mode && mode !== 'resetPassword') {
      this.error.set('This link is not a password reset link.');
      this.checking.set(false);
      return;
    }
    try {
      this.resetEmail.set(await this.auth.verifyResetCode(code));
      this.oobCode.set(code);
      this.stage.set('new');
    } catch {
      // Expired or already-used links must not leave a dead form on screen.
      this.error.set('This reset link is invalid or has expired. Request a new one.');
    } finally {
      this.checking.set(false);
    }
  }

  async send() {
    const email = this.email().trim();
    this.error.set('');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      this.error.set('Enter a valid email address.');
      return;
    }
    this.busy.set(true);
    try {
      await this.auth.sendPasswordReset(email);
      this.sent.set(true);
    } catch (e: any) {
      this.error.set(
        e?.code === 'auth/too-many-requests'
          ? 'Too many requests. Wait a minute and try again.'
          : 'Could not send the email. Check the address and try again.',
      );
    }
    this.busy.set(false);
  }

  async setNewPassword() {
    this.error.set('');
    this.pwProblems.set([]);
    const next = this.newPw();
    if (!checkPassword(next).ok) {
      this.pwProblems.set(checkPassword(next).problems);
      return;
    }
    if (!samePassword(next, this.confirmPw())) {
      this.error.set('The two passwords do not match.');
      return;
    }
    this.busy.set(true);
    try {
      await this.auth.applyPasswordReset(this.oobCode(), next);
      this.newPw.set('');
      this.confirmPw.set('');
      this.done.set(true);
    } catch (e: any) {
      this.error.set(
        e?.code === 'auth/expired-oob-code' || e?.code === 'auth/invalid-action-code'
          ? 'This reset link is invalid or has expired. Request a new one.'
          : e?.code === 'auth/weak-password'
            ? 'That password is too weak.'
            : 'Could not update the password. Try again.',
      );
    }
    this.busy.set(false);
  }

  back() {
    void this.router.navigateByUrl('/login', { replaceUrl: true });
  }
}

import { Component, OnDestroy, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { IonButton, IonInput } from '@ionic/angular';
import { AuthService } from '../services/auth.service';
import { PinService } from '../services/pin.service';

@Component({
  selector: 'app-pin-lock',
  templateUrl: './pin-lock.component.html',
  styleUrls: ['./pin-lock.component.scss'],
  imports: [FormsModule, IonButton, IonInput],
})
export class PinLockComponent implements OnDestroy {
  readonly auth = inject(AuthService);
  readonly pins = inject(PinService);
  private router = inject(Router);

  readonly pin = signal('');
  readonly busy = signal(false);
  readonly error = signal('');
  readonly lockoutMessage = computed(() => {
    // Date.now() is not reactive, so without a ticking signal this stays cached
    // at "30s" forever and the disabled Unlock button can never be re-enabled.
    const remaining = Math.ceil(this.pins.lockoutRemainingMs(this.now()) / 1000);
    return remaining > 0 ? `Too many attempts. Try again in ${remaining}s.` : '';
  });

  private readonly now = signal(Date.now());
  private readonly ticker = setInterval(() => this.now.set(Date.now()), 1000);

  ngOnDestroy(): void {
    clearInterval(this.ticker);
  }

  async unlock() {
    if (this.busy() || this.pins.lockoutRemainingMs() > 0) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const ok = await this.pins.unlock(this.pin());
      if (ok) {
        this.pin.set('');
      } else if (this.pins.lockoutRemainingMs() <= 0) {
        this.error.set(`That PIN is not correct. ${this.pins.remainingAttempts()} attempts left.`);
      } else {
        // This attempt triggered lockout: force the lockout message to show now
        // instead of waiting up to 1 second for the ticker to update `now`.
        this.now.set(Date.now());
      }
    } catch {
      this.error.set('Could not check the PIN on this device. Use your password instead.');
    }
    this.busy.set(false);
  }

  /** Forgetting the PIN ends the remembered session and requires full login. */
  async usePassword() {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.auth.logout();
      this.pins.handleSignedOut();
      this.pin.set('');
      await this.router.navigateByUrl('/login', { replaceUrl: true });
    } catch {
      // Signing out is the only way off this screen for a forgotten PIN, so surface the failure.
      this.error.set('Could not sign out. Try again.');
    } finally {
      this.busy.set(false);
    }
  }
}

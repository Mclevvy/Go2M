import { Component, effect, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { IonApp, IonRouterOutlet } from '@ionic/angular';
import { Capacitor } from '@capacitor/core';
import { PinLockComponent } from './components/pin-lock.component';
import { AuthService } from './services/auth.service';
import { PinService } from './services/pin.service';
import { ThemeService } from './services/theme.service';

@Component({
  selector: 'app-root',
  templateUrl: 'app.component.html',
  imports: [IonApp, IonRouterOutlet, PinLockComponent],
  styles: [`
    .app-shell.is-locked {
      filter: blur(18px);
      pointer-events: none;
      user-select: none;
    }
    @keyframes go2m-boot-bounce {
      0%, 100% { transform: scale(1); }
      50% { transform: scale(1.08); }
    }
    @keyframes go2m-boot-ring {
      0% { transform: scale(0.72); opacity: 0.85; }
      100% { transform: scale(1.4); opacity: 0; }
    }
    .boot-overlay {
      position: fixed;
      inset: 0;
      z-index: 99999;
      background: #DA291C;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 22px;
    }
    .boot-badge {
      position: relative;
      width: 116px;
      height: 116px;
      border-radius: 34px;
      background: #fff;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 18px 44px rgba(0, 0, 0, 0.35);
    }
    .boot-badge::after {
      content: '';
      position: absolute;
      inset: -7px;
      border-radius: 40px;
      border: 3px solid rgba(255, 255, 255, 0.75);
      animation: go2m-boot-ring 1.6s ease-out infinite;
    }
    .boot-badge img {
      width: 82px;
      height: 82px;
      object-fit: contain;
      animation: go2m-boot-bounce 1.2s ease-in-out infinite;
    }
    .boot-overlay p {
      margin: 0;
      color: #fff;
      font-size: 30px;
      font-style: italic;
      font-weight: 800;
      letter-spacing: 1px;
    }
    .boot-overlay p .two {
      color: #FFC72C;
    }
    @media (prefers-reduced-motion: reduce) {
      .boot-badge img,
      .boot-badge::after {
        animation: none;
      }
      .boot-badge::after {
        opacity: 0;
      }
    }
  `],
})
export class AppComponent implements OnInit, OnDestroy {
  // Instantiated eagerly so the saved palette is applied before the first page paints.
  private readonly theme = inject(ThemeService);
  private readonly auth = inject(AuthService);
  readonly pins = inject(PinService);
  private readonly ready = signal(false);
  /** Branded launch overlay: covers first paint until auth is ready + min display. */
  readonly booting = signal(true);
  private readonly bootStartedAt = Date.now();
  private inactivityTimer = 0;

  constructor() {
    // Keep Firebase Auth as the login authority; the PIN only gates an existing session.
    effect(() => {
      const user = this.auth.user();
      if (!this.ready()) return;
      void this.pins.refresh(user);
    });

    if (typeof window === 'undefined') return;
    const activity = () => this.pins.noteActivity();
    window.addEventListener('pointerdown', activity, { passive: true });
    window.addEventListener('keydown', activity);
    window.addEventListener('touchstart', activity, { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.pins.lockForBackground();
      else this.pins.noteActivity();
    });
    window.addEventListener('pagehide', () => this.pins.lockForBackground());
    this.inactivityTimer = window.setInterval(() => {
      if (this.pins.shouldLockForInactivity()) this.pins.lockForBackground();
    }, 30_000);

    // Native apps can leave the WebView without firing pagehide reliably.
    if (Capacitor.isNativePlatform()) {
      void import('@capacitor/app')
        .then(({ App }) => App.addListener('appStateChange', ({ isActive }) => {
          if (!isActive) this.pins.lockForBackground();
          else this.pins.noteActivity();
        }))
        .catch(() => undefined);
    }
  }

  async ngOnInit() {
    try {
      await this.auth.whenReady();
      await this.pins.initialize(this.auth.user());
    } catch (e) {
      // Readiness and the overlay must be released even if init fails, otherwise
      // a rejected auth or storage call strands the user on a full-screen splash.
      console.warn('[app] init failed', e);
    } finally {
      this.ready.set(true);
      // Keep the boot animation on screen for at least one full play (~1.4s).
      const elapsed = Date.now() - this.bootStartedAt;
      setTimeout(() => this.booting.set(false), Math.max(0, 1500 - elapsed));
      // Dismiss the native splash (device builds) once the web app is alive.
      if (Capacitor.isNativePlatform()) {
        void import('@capacitor/splash-screen')
          .then(({ SplashScreen }) => SplashScreen.hide().catch(() => undefined))
          .catch(() => undefined);
      }
    }
  }

  ngOnDestroy() {
    if (this.inactivityTimer) window.clearInterval(this.inactivityTimer);
  }
}

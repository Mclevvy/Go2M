import { Injectable, signal } from '@angular/core';

export type ThemeMode = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'go2m.theme';
/** Must match --ion-color-primary in src/theme/variables.scss. */
const LIGHT_BRAND_COLOR = '#da291c';

/** Pure, so the precedence rules can be unit-tested. */
export function resolveDark(mode: ThemeMode, systemPrefersDark: boolean): boolean {
  if (mode === 'dark') return true;
  if (mode === 'light') return false;
  return systemPrefersDark;
}

@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly mode = signal<ThemeMode>(readStored());
  readonly systemDark = signal(
    typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches,
  );

  constructor() {
    this.apply();

    if (typeof matchMedia === 'function') {
      matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => {
        this.systemDark.set(e.matches);
        this.apply();
      });
    }
  }

  setMode(mode: ThemeMode) {
    this.mode.set(mode);
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // Private mode: the choice simply will not persist.
    }
    this.apply();
  }

  private apply() {
    const dark = resolveDark(this.mode(), this.systemDark());
    if (typeof document === 'undefined') return;
    // Ionic reads this class to swap the whole palette.
    document.documentElement.classList.toggle('ion-palette-dark', dark);
    // Keep the browser chrome (address bar, Android overscroll) in step with the
    // palette instead of leaving the light brand colour pinned.
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) meta.content = dark ? '#121212' : LIGHT_BRAND_COLOR;
  }
}

function readStored(): ThemeMode {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === 'dark' || value === 'light' ? value : 'system';
  } catch {
    return 'system';
  }
}

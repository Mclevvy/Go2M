import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { Router } from '@angular/router';
import { SettingsPage } from './settings.page';
import { AuthService } from '../../services/auth.service';
import { UserDataService } from '../../services/user-data.service';
import { AccountService } from '../../services/account.service';
import { PinService } from '../../services/pin.service';
import { ThemeService } from '../../services/theme.service';

class AuthStub {
  user = signal({ uid: 'u1', email: 'me@example.com' });
  role = signal<'customer' | 'restaurant' | 'admin'>('customer');
  fullName = signal('Ada');
  initials = signal('A');
  displayName = signal('Ada');
  changePassword = vi.fn().mockResolvedValue(undefined);
  reauthenticate = vi.fn().mockResolvedValue(undefined);
  logout = vi.fn().mockResolvedValue(undefined);
}

class UserDataStub {
  favorites = signal<any[]>([]);
  clearHistory = vi.fn().mockResolvedValue(undefined);
  clearSearches = vi.fn().mockResolvedValue(undefined);
  toggleFavorite = vi.fn().mockResolvedValue(undefined);
  load = vi.fn().mockResolvedValue(undefined);
}

class AccountStub {
  usage = vi.fn().mockResolvedValue({ favorites: 2, history: 3, searches: 1, notifications: 4 });
  clearUserData = vi.fn().mockResolvedValue(undefined);
  deleteAccount = vi.fn().mockResolvedValue(undefined);
}

class ThemeStub {
  mode = signal<'system' | 'light' | 'dark'>('system');
  systemDark = signal(false);
  isDark = signal(false);
  setMode = vi.fn((m: any) => this.mode.set(m));
}

class PinStub {
  enabled = signal(false);
  setup = vi.fn().mockResolvedValue(undefined);
  disable = vi.fn();
}

describe('SettingsPage', () => {
  let fixture: ComponentFixture<SettingsPage>;
  let component: SettingsPage;
  let account: AccountStub;
  let userData: UserDataStub;
  let auth: AuthStub;
  let pins: PinStub;

  beforeEach(async () => {
    account = new AccountStub();
    userData = new UserDataStub();
    auth = new AuthStub();
    pins = new PinStub();

    await TestBed.configureTestingModule({
      imports: [SettingsPage],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: auth },
        { provide: UserDataService, useValue: userData },
        { provide: AccountService, useValue: account },
        { provide: PinService, useValue: pins },
        { provide: ThemeService, useValue: new ThemeStub() },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(SettingsPage);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('offers all six settings sections', () => {
    expect(component.sections.map(s => s.id)).toEqual([
      'account', 'appearance', 'security', 'privacy', 'help', 'legal',
    ]);
  });

  it('blocks a weak password before calling Firebase', async () => {
    await component.changePassword();
    expect(auth.changePassword).not.toHaveBeenCalled();
    expect(component.pwProblems().length).toBeGreaterThan(0);
  });

  it('blocks a mismatched confirmation', async () => {
    component.currentPw.set('old-password');
    component.newPw.set('Gr8Pasta!');
    component.confirmPw.set('Gr8Pastb!');
    await component.changePassword();
    expect(auth.changePassword).not.toHaveBeenCalled();
    expect(component.problem()).toContain('do not match');
  });

  it('clears the fields after a successful password change', async () => {
    component.currentPw.set('old-password');
    component.newPw.set('Gr8Pasta!');
    component.confirmPw.set('Gr8Pasta!');
    await component.changePassword();
    expect(auth.changePassword).toHaveBeenCalled();
    expect(component.newPw()).toBe('');
    expect(component.note()).toContain('Password updated');
  });

  it('reports a wrong current password in plain language', async () => {
    auth.changePassword.mockRejectedValueOnce({ code: 'auth/wrong-password' });
    component.currentPw.set('nope');
    component.newPw.set('Gr8Pasta!');
    component.confirmPw.set('Gr8Pasta!');
    await component.changePassword();
    expect(component.problem()).toContain('not correct');
  });

  it('rejects a mismatched PIN before calling Firebase', async () => {
    component.pinPw.set('old-password');
    component.newPin.set('1234');
    component.confirmPin.set('4321');
    await component.savePin();
    expect(auth.reauthenticate).not.toHaveBeenCalled();
    expect(pins.setup).not.toHaveBeenCalled();
    expect(component.problem()).toContain('do not match');
  });

  it('requires the current password before enabling the PIN', async () => {
    component.newPin.set('1234');
    component.confirmPin.set('1234');
    await component.savePin();
    expect(auth.reauthenticate).not.toHaveBeenCalled();
    expect(pins.setup).not.toHaveBeenCalled();
    expect(component.problem()).toContain('current password');
  });

  it('enables the PIN and clears its secrets', async () => {
    component.pinPw.set('old-password');
    component.newPin.set('1234');
    component.confirmPin.set('1234');
    await component.savePin();
    expect(auth.reauthenticate).toHaveBeenCalledWith('old-password');
    expect(pins.setup).toHaveBeenCalledWith('u1', '1234');
    expect(component.newPin()).toBe('');
    expect(component.note()).toContain('App PIN is on');
  });

  it('turns the PIN off only with the current password', async () => {
    await component.disablePin();
    expect(pins.disable).not.toHaveBeenCalled();
    component.pinPw.set('old-password');
    await component.disablePin();
    expect(pins.disable).toHaveBeenCalledWith('u1');
    expect(component.note()).toContain('App PIN is off');
  });

  it('requires the DELETE keyword before removing the account', async () => {
    component.deleteConfirm.set('delete');
    await component.deleteAccount();
    expect(account.deleteAccount).not.toHaveBeenCalled();
    expect(component.problem()).toContain('Type DELETE');
  });

  it('clears only the chosen data set', async () => {
    await component.clear('history');
    expect(userData.clearHistory).toHaveBeenCalled();
    expect(userData.clearSearches).not.toHaveBeenCalled();
    expect(account.clearUserData).not.toHaveBeenCalled();
  });

  it('falls back to a full data wipe only for "all"', async () => {
    await component.clear('all');
    expect(account.clearUserData).toHaveBeenCalled();
  });

  it('routes the theme choice through the service', () => {
    component.setTheme('dark');
    expect(TestBed.inject(ThemeService).setMode).toHaveBeenCalledWith('dark');
  });

  it('rejects an unknown theme value instead of trusting it', () => {
    component.setTheme('neon');
    expect(TestBed.inject(ThemeService).setMode).toHaveBeenCalledWith('system');
  });
});

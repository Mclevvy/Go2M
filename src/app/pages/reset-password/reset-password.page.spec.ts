import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { ResetPasswordPage } from './reset-password.page';
import { AuthService } from '../../services/auth.service';

class AuthStub {
  sendPasswordReset = vi.fn().mockResolvedValue(undefined);
  verifyResetCode = vi.fn().mockResolvedValue('owner@example.com');
  applyPasswordReset = vi.fn().mockResolvedValue(undefined);
}

describe('ResetPasswordPage', () => {
  let fixture: ComponentFixture<ResetPasswordPage>;
  let component: ResetPasswordPage;
  let auth: AuthStub;

  async function build(
    params: Record<string, string> = {},
    verifyFails = false,
  ) {
    auth = new AuthStub();
    if (verifyFails) {
      auth.verifyResetCode = vi.fn().mockRejectedValue({ code: 'auth/expired-oob-code' });
    }
    await TestBed.configureTestingModule({
      imports: [ResetPasswordPage],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: auth },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: (k: string) => params[k] ?? null } } } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ResetPasswordPage);
    component = fixture.componentInstance;
  }

  it('asks for an email when opened directly', async () => {
    await build();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.stage()).toBe('choose');
    expect(component.checking()).toBe(false);
  });

  it('rejects a malformed email before calling Firebase', async () => {
    await build();
    fixture.detectChanges();
    await fixture.whenStable();
    await component.send();
    expect(auth.sendPasswordReset).not.toHaveBeenCalled();
    expect(component.error()).toContain('valid email');
  });

  it('shows the confirmation screen after sending', async () => {
    await build();
    fixture.detectChanges();
    await fixture.whenStable();
    component.email.set('me@example.com');
    await component.send();
    expect(auth.sendPasswordReset).toHaveBeenCalledWith('me@example.com');
    expect(component.sent()).toBe(true);
  });

  it('reports throttling in plain language', async () => {
    await build();
    fixture.detectChanges();
    await fixture.whenStable();
    auth.sendPasswordReset.mockRejectedValueOnce({ code: 'auth/too-many-requests' });
    component.email.set('me@example.com');
    await component.send();
    expect(component.error()).toContain('Too many requests');
  });

  it('moves to the new-password form when the emailed code is valid', async () => {
    await build({ oobCode: 'good-code' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.stage()).toBe('new');
    expect(component.resetEmail()).toBe('owner@example.com');
  });

  it('never shows a form for an expired link', async () => {
    await build({ oobCode: 'stale' }, true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.stage()).toBe('choose');
    expect(component.error()).toContain('expired');
  });

  it('rejects a link that is not a password reset (recoverEmail / verifyEmail)', async () => {
    await build({ oobCode: 'other-code', mode: 'verifyEmail' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.stage()).toBe('choose');
    expect(component.error()).toContain('not a password reset');
    expect(auth.verifyResetCode).not.toHaveBeenCalled();
  });

  it('blocks a weak new password', async () => {
    await build({ oobCode: 'good-code' });
    fixture.detectChanges();
    await fixture.whenStable();
    component.newPw.set('weak');
    component.confirmPw.set('weak');
    await component.setNewPassword();
    expect(auth.applyPasswordReset).not.toHaveBeenCalled();
    expect(component.pwProblems().length).toBeGreaterThan(0);
  });

  it('completes the reset with a valid password', async () => {
    await build({ oobCode: 'good-code' });
    fixture.detectChanges();
    await fixture.whenStable();
    component.newPw.set('Gr8Pasta!');
    component.confirmPw.set('Gr8Pasta!');
    await component.setNewPassword();
    expect(auth.applyPasswordReset).toHaveBeenCalledWith('good-code', 'Gr8Pasta!');
    expect(component.done()).toBe(true);
    expect(component.newPw()).toBe('');
  });

  it('explains a link that expired between opening and submitting', async () => {
    await build({ oobCode: 'good-code' });
    fixture.detectChanges();
    await fixture.whenStable();
    auth.applyPasswordReset.mockRejectedValueOnce({ code: 'auth/expired-oob-code' });
    component.newPw.set('Gr8Pasta!');
    component.confirmPw.set('Gr8Pasta!');
    await component.setNewPassword();
    expect(component.done()).toBe(false);
    expect(component.error()).toContain('expired');
  });
});

import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AuthService } from '../services/auth.service';
import { PinService } from '../services/pin.service';
import { PinLockComponent } from './pin-lock.component';

class AuthStub {
  user = signal({ uid: 'u1' });
  displayName = signal('Ada');
  logout = vi.fn().mockResolvedValue(undefined);
}

describe('PinLockComponent', () => {
  let fixture: ComponentFixture<PinLockComponent>;
  let component: PinLockComponent;
  let auth: AuthStub;
  let pins: PinService;
  let navigateByUrl: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    localStorage.clear();
    auth = new AuthStub();
    navigateByUrl = vi.fn().mockResolvedValue(true);

    await TestBed.configureTestingModule({
      imports: [PinLockComponent],
      providers: [
        { provide: AuthService, useValue: auth },
        { provide: Router, useValue: { navigateByUrl } },
      ],
    }).compileComponents();

    pins = TestBed.inject(PinService);
    await pins.setup('u1', '1234');
    pins.lockForBackground();
    fixture = TestBed.createComponent(PinLockComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('unlocks with the correct PIN', async () => {
    component.pin.set('1234');
    await component.unlock();
    expect(pins.locked()).toBe(false);
  }, 20000);

  it('keeps the app locked after a wrong PIN', async () => {
    component.pin.set('0000');
    await component.unlock();
    expect(pins.locked()).toBe(true);
    expect(pins.failedAttempts()).toBe(1);
    expect(component.error()).toContain('attempts left');
  }, 20000);

  it('signs out and returns to password login when the PIN is forgotten', async () => {
    await component.usePassword();
    expect(auth.logout).toHaveBeenCalled();
    expect(pins.locked()).toBe(false);
    expect(navigateByUrl).toHaveBeenCalledWith('/login', { replaceUrl: true });
  });
});

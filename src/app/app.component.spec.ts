import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AppComponent } from './app.component';
import { AuthService } from './services/auth.service';
import { PinService } from './services/pin.service';

class AuthStub {
  user = signal(null);
  whenReady = async () => undefined;
}

class PinStub {
  locked = signal(false);
  initialize = async () => undefined;
  refresh = async () => undefined;
  noteActivity = () => undefined;
  shouldLockForInactivity = () => false;
  lockForBackground = () => undefined;
}

describe('AppComponent', () => {
  it('should create the app', async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: new AuthStub() },
        { provide: PinService, useValue: new PinStub() },
      ],
    }).compileComponents();
    
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });
});

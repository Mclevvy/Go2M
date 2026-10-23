import { AfterViewInit, Component, ElementRef, OnDestroy, inject, input, signal } from '@angular/core';
import type { AnimationItem } from 'lottie-web';

@Component({
  selector: 'app-lottie',
  template: `
    <div class="lottie-box" role="img" [attr.aria-label]="label()"></div>
    @if (failed()) {
      <img class="lottie-fallback" src="assets/logo-mark.png" alt="Loading" />
    }
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
        height: 100%;
      }
      .lottie-box {
        width: 100%;
        height: 100%;
      }
      .lottie-fallback {
        width: 72%;
        height: 72%;
        object-fit: contain;
      }
    `,
  ],
})
export class LottieComponent implements AfterViewInit, OnDestroy {
  readonly src = input.required<string>();
  readonly loop = input(true);
  readonly label = input('Loading animation');
  readonly failed = signal(false);

  private host = inject(ElementRef<HTMLElement>);
  private anim: AnimationItem | null = null;

  async ngAfterViewInit() {
    // lottie-web needs a real canvas even for SVG output, which headless
    // test DOMs (and some embedded webviews) lack — fall back to the logo.
    if (!this.canvas2dAvailable()) {
      this.failed.set(true);
      return;
    }
    try {
      const { default: lottie } = await import('lottie-web');
      if (!this.host.nativeElement.isConnected) return;
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      this.anim = lottie.loadAnimation({
        container: this.host.nativeElement.querySelector('.lottie-box') as HTMLElement,
        renderer: 'svg',
        loop: this.loop(),
        autoplay: !reduce,
        path: this.src(),
      });
      if (reduce) this.anim.goToAndStop(0, true);
      this.anim.addEventListener('data_failed', () => this.failed.set(true));
    } catch {
      this.failed.set(true);
    }
  }

  ngOnDestroy() {
    this.anim?.destroy();
    this.anim = null;
  }

  private canvas2dAvailable(): boolean {
    try {
      return !!document.createElement('canvas').getContext?.('2d');
    } catch {
      return false;
    }
  }
}

import { Component, input } from '@angular/core';
import { LottieComponent } from '../lottie/lottie.component';

@Component({
  selector: 'app-empty',
  template: `
    <div class="empty-state" role="status">
      <app-lottie class="empty-anim" src="assets/animations/empty.json" label="Nothing here yet" />
      <p class="empty-message">{{ message() }}</p>
      @if (detail()) {
        <p class="empty-detail">{{ detail() }}</p>
      }
    </div>
  `,
  styles: [
    `
      .empty-state {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        padding: 28px 24px;
        text-align: center;
      }
      .empty-anim {
        width: 84px;
        height: 84px;
        display: block;
      }
      .empty-message {
        margin: 8px 0 0;
        font-size: 14px;
        font-weight: 700;
        color: var(--ion-color-dark);
      }
      .empty-detail {
        margin: 0;
        font-size: 12.5px;
        color: var(--ion-color-medium);
        line-height: 1.5;
      }
    `,
  ],
  imports: [LottieComponent],
})
export class EmptyComponent {
  readonly message = input('Nothing here yet.');
  readonly detail = input('');
}

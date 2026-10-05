import { Component, input } from '@angular/core';
import { LottieComponent } from '../lottie/lottie.component';

@Component({
  selector: 'app-success',
  template: `
    <div class="success-state" role="status">
      <app-lottie class="success-anim" src="assets/animations/success.json" [loop]="false" label="Success" />
      <p>{{ message() }}</p>
    </div>
  `,
  styles: [
    `
      .success-state {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        padding: 16px 12px 4px;
        text-align: center;
      }
      .success-anim {
        width: 84px;
        height: 84px;
        display: block;
      }
      p {
        margin: 0;
        font-size: 13.5px;
        font-weight: 700;
        color: var(--ion-color-success);
      }
    `,
  ],
  imports: [LottieComponent],
})
export class SuccessComponent {
  readonly message = input('Done!');
}

import { Component, input } from '@angular/core';

@Component({
  selector: 'app-loader',
  templateUrl: './loader.component.html',
  styleUrls: ['./loader.component.scss'],
})
export class LoaderComponent {
  /** Caption under the logo. Empty hides it. */
  readonly message = input('');
  /** Compact row variant for small or inline loading states. */
  readonly inline = input(false);
}

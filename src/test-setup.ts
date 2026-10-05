// Polyfills for running unit tests under jsdom (the default Vitest environment).
// Ionic components such as ion-menu and ion-split-pane query `window.matchMedia`,
// which jsdom does not implement.
if (!window.matchMedia) {
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

class TestStorage implements Storage {
  private values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.has(key) ? this.values.get(key)! : null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, String(value));
  }
}

function storageUsable(storage: unknown): storage is Storage {
  return !!storage &&
    ['getItem', 'setItem', 'removeItem', 'clear', 'key'].every(
      method => typeof (storage as Record<string, unknown>)[method] === 'function',
    );
}

// Some test runners expose a partial localStorage implementation.
if (!storageUsable(window.localStorage)) {
  Object.defineProperty(window, 'localStorage', {
    value: new TestStorage(),
    configurable: true,
  });
}

// A scrollable ion-segment calls scrollTo() on its host to keep the selected
// button in view when the value changes. jsdom implements scrollIntoView but
// not scrollTo, so the Saved/Preferences segment specs threw an unhandled
// TypeError outside the test body (which still passed, but Vitest flags it as a
// risk of false positives). A no-op is enough: the assertion is about the value,
// never about the scroll position.
if (typeof Element.prototype.scrollTo !== 'function') {
  Element.prototype.scrollTo = function scrollTo(): void {};
}

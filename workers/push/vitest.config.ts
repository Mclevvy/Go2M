import { defineConfig } from 'vitest/config';

// Isolated from the Angular app test pipeline (ng test) and from the stray
// D:\vite.config.ts that vite would otherwise pick up while searching upward.
export default defineConfig({
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
});
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['./scripts/vitest-build.ts'],
    setupFiles: ['./scripts/vitest-setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});

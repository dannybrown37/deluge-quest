import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig, configDefaults } from 'vitest/config';

export default defineConfig({
  plugins: [svelte()],
  resolve: {
    conditions: ['browser'],
    alias: {
      // Astro virtual module; only resolvable inside an Astro build.
      'astro:transitions/client': new URL('./src/test/astro-transitions-client.ts', import.meta.url)
        .pathname,
    },
  },
  test: {
    environment: 'happy-dom',
    // real-Pyodide integration test: separate config (vitest.integration.config.ts),
    // run only via `npm run test:integration` / `just web-test-pyodide`
    exclude: [...configDefaults.exclude, 'src/lib/pyodide.integration.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      reportsDirectory: 'coverage',
      include: ['src/lib/**/*.ts', 'src/components/**/*.svelte'],
      // Line-coverage floor: the measured number, rounded down. Raise it, never lower it.
      thresholds: { lines: 95 },
    },
  },
});

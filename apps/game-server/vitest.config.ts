import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, '**/.stryker-tmp/**'],
    globals: true,
    environment: 'node',
    testTimeout: 15_000,
    teardownTimeout: 30_000,
    coverage: process.env.MESA_PRODUCT_COVERAGE === '1' ? {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
      exclude: ['src/**/*.d.ts', 'src/**/{__tests__,__mocks__,__fixtures__}/**', 'src/**/*.{test,spec}.*'],
      reporter: ['json', 'json-summary', 'text-summary'],
    } : {
      provider: 'v8',
      include: [
        'src/services/**/*.ts',
        'src/cron/**/*.ts',
        'src/rooms/**/*.ts',
        'src/workers/**/*.ts',
      ],
      exclude: [
        'src/**/*.d.ts',
        'src/**/index.ts',
      ],
      thresholds: {
        statements: 89,
        branches: 80,
        functions: 89,
        lines: 90,
      },
    },
  },
});

import process from 'node:process'
import nextJest from 'next/jest.js'

const createJestConfig = nextJest({
  // Provide the path to your Next.js app to load next.config.js and .env files in your test environment
  dir: './',
})

// Add any custom config to be passed to Jest
/** @type {import('jest').Config} */
const config = {
  coverageProvider: 'v8',
  coverageReporters: ['text', 'json', 'json-summary', 'lcov'],
  testEnvironment: 'jsdom',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  testPathIgnorePatterns: ['/node_modules/', '/e2e/', '/\\.agents/'],
  modulePathIgnorePatterns: ['<rootDir>/[.]stryker-tmp/', '<rootDir>/apps/web/[.]stryker-tmp/'],
  collectCoverageFrom: [
    'src/proxy.ts',
    'src/app/**/*.{ts,tsx}',
    'src/components/**/*.{ts,tsx}',
    'src/utils/**/*.{ts,tsx}',
    'src/hooks/**/*.{ts,tsx}',
    'src/lib/**/*.{ts,tsx}',
    '!src/**/*.d.ts',
    '!src/**/layout.tsx',
    '!src/**/loading.tsx',
    '!src/**/error.tsx',
    '!src/**/not-found.tsx',
  ],
  coverageThreshold: {
    global: {
      statements: 99,
      branches: 91,
      functions: 98,
      lines: 99,
    },
  },
}

// Medición adicional. El control histórico sigue ejecutándose en la misma CI.
if (process.env.MESA_PRODUCT_COVERAGE === '1') {
  config.rootDir = '../..'
  config.roots = ['<rootDir>/apps/web', '<rootDir>/packages/ui/src']
  config.setupFilesAfterEnv = ['<rootDir>/apps/web/jest.setup.ts']
  config.moduleNameMapper['^@/(.*)$'] = '<rootDir>/apps/web/src/$1'
  config.collectCoverageFrom = [
    'apps/web/{src,worker,public}/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}', 'apps/web/next.config.ts',
    'packages/ui/src/**/*.{js,jsx,ts,tsx}',
    '!**/*.d.ts', '!**/{__tests__,__mocks__,__fixtures__}/**',
    '!apps/web/src/types/admin-search.ts', '!apps/web/src/types/supabase.ts',
  ]
  config.coverageReporters = ['json', 'json-summary', 'text-summary']
  // Los máximos absolutos de deuda se comprueban en __tests__/product.mjs.
  delete config.coverageThreshold
}
// Limitar también las ejecuciones por mutante, no solo la ejecución de control.
if (process.env.MESA_MUTATION === "replay") {
  config.testMatch = ["<rootDir>/src/__tests__/replay-properties.test.ts"]
}
export default createJestConfig(config)

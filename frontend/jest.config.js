const sharedTransform = {
  '^.+\\.(ts|tsx)$': ['ts-jest', { tsconfig: { jsx: 'react-jsx' } }],
  '^.+\\.mjs$': 'babel-jest',
};

const sharedModuleNameMapper = { '^@/(.*)$': '<rootDir>/src/$1' };

module.exports = {
  projects: [
    // Error tracking tests — no MSW setup, independent
    {
      displayName: 'errorTracking',
      testEnvironment: 'jsdom',
      roots: ['<rootDir>/src/__tests__/errorTracking'],
      testMatch: ['**/*.test.[jt]s?(x)'],
      moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
      transform: sharedTransform,
      moduleNameMapper: sharedModuleNameMapper,
      testPathIgnorePatterns: ['/node_modules/'],
      globals: { 'ts-jest': { isolatedModules: true } },
    },
    // Utility tests — no MSW setup
    {
      displayName: 'utils',
      testEnvironment: 'node',
      roots: ['<rootDir>/src/__tests__/utils'],
      testMatch: ['**/*.test.[jt]s?(x)'],
      moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
      transform: sharedTransform,
      moduleNameMapper: sharedModuleNameMapper,
      testPathIgnorePatterns: ['/node_modules/'],
      globals: { 'ts-jest': { isolatedModules: true } },
    },
    // Component tests — no MSW setup
    {
      displayName: 'components',
      testEnvironment: 'jsdom',
      roots: ['<rootDir>/src/components'],
      testMatch: ['**/__tests__/**/*.test.[jt]s?(x)'],
      moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
      transform: sharedTransform,
      moduleNameMapper: {
        ...sharedModuleNameMapper,
        '^@stellar/stellar-sdk$': '<rootDir>/src/__tests__/mocks/stellar-sdk.js',
      },
      testPathIgnorePatterns: ['/node_modules/'],
      setupFilesAfterEnv: ['<rootDir>/src/__tests__/setupComponents.ts'],
      globals: { 'ts-jest': { isolatedModules: true } },
    },
    // PWA tests — jsdom, no MSW (service worker / browser API tests)
    {
      displayName: 'pwa',
      testEnvironment: 'jsdom',
      roots: ['<rootDir>/src/hooks/__tests__', '<rootDir>/src/services/__tests__'],
      testMatch: ['**/usePWA.test.[jt]s?(x)', '**/backgroundSync.test.[jt]s?(x)'],
      moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
      transform: sharedTransform,
      moduleNameMapper: sharedModuleNameMapper,
      testPathIgnorePatterns: ['/node_modules/'],
      setupFilesAfterEnv: ['<rootDir>/src/__tests__/setupComponents.ts'],
      globals: { 'ts-jest': { isolatedModules: true } },
    },
    // Hook / service / integration tests — with MSW setup
    {
      displayName: 'hooks-services',
      testEnvironment: 'node',
      roots: ['<rootDir>/src/__tests__', '<rootDir>/src/hooks', '<rootDir>/src/services'],
      testMatch: ['**/__tests__/**/*.test.[jt]s?(x)', '**/*.test.[jt]s?(x)'],
      testPathIgnorePatterns: [
        '/node_modules/',
        'src/services/__tests__/api\\.test\\.ts',
        'src/hooks/__tests__/usePWA\\.test\\.ts',
        'src/services/__tests__/backgroundSync\\.test\\.ts',
        'src/__tests__/errorTracking/',
      ],
      moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
      transform: sharedTransform,
      moduleNameMapper: {
        ...sharedModuleNameMapper,
        '^msw$': '<rootDir>/node_modules/msw/lib/core/index.js',
        '^msw/node$': '<rootDir>/node_modules/msw/lib/node/index.js',
        '^rettime$': '<rootDir>/src/__tests__/mocks/rettime.js',
        '^@open-draft/deferred-promise$': '<rootDir>/src/__tests__/mocks/deferred-promise.js',
        '^until-async$': '<rootDir>/src/__tests__/mocks/until-async.js',
      },
      setupFiles: ['<rootDir>/src/__tests__/fetchPolyfill.js'],
      setupFilesAfterEnv: ['<rootDir>/src/__tests__/setup.ts'],
      transformIgnorePatterns: ['/node_modules/(?!(rettime|msw|@mswjs|@open-draft|outvariant|strict-event-emitter|until-async|path-to-regexp|type-fest|headers-polyfill|is-node-process|@bundled-es-modules)/)'],
      globals: { 'ts-jest': { isolatedModules: true } },
    },
    // API service unit tests — fetch-spy based, no MSW
    {
      displayName: 'api-unit',
      testEnvironment: 'node',
      roots: ['<rootDir>/src/services'],
      testMatch: ['**/__tests__/api.test.[jt]s?(x)'],
      moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
      transform: sharedTransform,
      moduleNameMapper: sharedModuleNameMapper,
      testPathIgnorePatterns: ['/node_modules/'],
      globals: { 'ts-jest': { isolatedModules: true } },
    },
    // Offline / IDB tests — require jsdom for IndexedDB + fake-indexeddb shim
    {
      displayName: 'offline',
      testEnvironment: 'jsdom',
      roots: ['<rootDir>/src/__tests__/offline'],
      testMatch: ['**/*.test.[jt]s?(x)'],
      moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
      transform: sharedTransform,
      moduleNameMapper: sharedModuleNameMapper,
      testPathIgnorePatterns: ['/node_modules/'],
      setupFilesAfterEnv: [
        '<rootDir>/src/__tests__/setupComponents.ts',
        '<rootDir>/src/__tests__/offline/setup.ts',
      ],
      globals: { 'ts-jest': { isolatedModules: true } },
    },
  ],
  collectCoverage: true,
  collectCoverageFrom: [
    'src/**/*.{ts,tsx}',
    '!src/**/*.d.ts',
    '!src/**/__tests__/**',
  ],
  coverageThreshold: {
    global: {
      branches: 70,
      functions: 70,
      lines: 70,
      statements: 70,
    },
  },
};

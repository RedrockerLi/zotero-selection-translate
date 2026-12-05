import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/foundation/**/*.test.ts', 'tests/units/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    restoreMocks: true,
    testTimeout: 15000,
  },
})

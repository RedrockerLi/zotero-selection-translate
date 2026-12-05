import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/e2e/**/*.test.ts'],
    restoreMocks: true,
    testTimeout: 60000,
    hookTimeout: 60000,
  },
})
